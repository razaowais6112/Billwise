//! Basic stock tracking.
//!
//! `products.stock_qty` holds the current count for products with `track_stock = 1`.
//! Every change goes through `record_movement`, which also writes a `stock_movements` row,
//! so the history always explains the count.
//!
//! Invoices change stock automatically:
//! - saving an invoice removes the sold quantities (`sale`)
//! - editing it adjusts by the difference between old and new quantities (`sale_edit`)
//! - cancelling it puts back exactly what that invoice took out (`sale_cancel`)
//!
//! Selling more than is in stock is allowed (the count goes negative); the invoice screen warns instead.

use crate::{lock_conn, masters::Product, non_empty, to_err, today_local, AppResult, DbState};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tauri::State;

/// Round quantities to 3 decimals (enough for kg / litres) to avoid floating point drift.
pub fn q3(value: f64) -> f64 {
    let rounded = (value * 1000.0).round() / 1000.0;
    if rounded == 0.0 { 0.0 } else { rounded }
}

pub const MOVEMENT_KINDS: &[&str] = &["opening", "purchase", "adjustment", "sale", "sale_edit", "sale_cancel"];

/// Change a product's stock and record why. Returns the new count.
pub fn record_movement(conn: &Connection, product_id: i64, date: &str, kind: &str, quantity: f64, invoice_id: Option<i64>, note: Option<String>) -> AppResult<f64> {
    debug_assert!(MOVEMENT_KINDS.contains(&kind));
    let quantity = q3(quantity);
    let current: f64 = conn.query_row("SELECT stock_qty FROM products WHERE id=?1", [product_id], |row| row.get(0)).map_err(to_err)?;
    let balance = q3(current + quantity);
    conn.execute("UPDATE products SET stock_qty=?1, updated_at=CURRENT_TIMESTAMP WHERE id=?2", params![balance, product_id]).map_err(to_err)?;
    conn.execute(
        "INSERT INTO stock_movements (product_id, movement_date, kind, quantity, balance_after, invoice_id, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![product_id, date, kind, quantity, balance, invoice_id, note],
    )
    .map_err(to_err)?;
    Ok(balance)
}

/// Total quantity per product, only for products whose stock is tracked.
pub fn tracked_quantities(conn: &Connection, lines: impl IntoIterator<Item = (Option<i64>, f64)>) -> AppResult<BTreeMap<i64, f64>> {
    let mut totals: BTreeMap<i64, f64> = BTreeMap::new();
    for (product_id, quantity) in lines {
        if let Some(id) = product_id {
            *totals.entry(id).or_default() += quantity;
        }
    }
    let mut tracked = BTreeMap::new();
    for (id, quantity) in totals {
        let is_tracked: bool = conn
            .query_row("SELECT track_stock FROM products WHERE id=?1", [id], |row| row.get::<_, i64>(0))
            .map(|v| v == 1)
            .unwrap_or(false);
        if is_tracked {
            tracked.insert(id, q3(quantity));
        }
    }
    Ok(tracked)
}

/// A new invoice takes its quantities out of stock.
pub fn apply_new_invoice(conn: &Connection, invoice_id: i64, date: &str, lines: impl IntoIterator<Item = (Option<i64>, f64)>) -> AppResult<()> {
    for (product_id, quantity) in tracked_quantities(conn, lines)? {
        if quantity != 0.0 {
            record_movement(conn, product_id, date, "sale", -quantity, Some(invoice_id), None)?;
        }
    }
    Ok(())
}

/// An edited invoice adjusts stock by the difference between the old and new quantities.
pub fn apply_invoice_edit(
    conn: &Connection,
    invoice_id: i64,
    old_lines: impl IntoIterator<Item = (Option<i64>, f64)>,
    new_lines: impl IntoIterator<Item = (Option<i64>, f64)>,
) -> AppResult<()> {
    let old = tracked_quantities(conn, old_lines)?;
    let new = tracked_quantities(conn, new_lines)?;
    let mut ids: Vec<i64> = old.keys().chain(new.keys()).copied().collect();
    ids.sort_unstable();
    ids.dedup();
    let today = today_local();
    for id in ids {
        let delta = q3(old.get(&id).copied().unwrap_or(0.0) - new.get(&id).copied().unwrap_or(0.0));
        if delta != 0.0 {
            record_movement(conn, id, &today, "sale_edit", delta, Some(invoice_id), Some("Invoice edited".into()))?;
        }
    }
    Ok(())
}

/// A cancelled invoice puts back exactly what it took out
/// (an invoice saved before stock tracking was switched on took nothing, so it returns nothing).
pub fn apply_invoice_cancel(conn: &Connection, invoice_id: i64) -> AppResult<()> {
    let mut stmt = conn
        .prepare("SELECT product_id, SUM(quantity) FROM stock_movements WHERE invoice_id=?1 GROUP BY product_id ORDER BY product_id")
        .map_err(to_err)?;
    let taken: Vec<(i64, f64)> = stmt
        .query_map([invoice_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(to_err)?
        .collect::<Result<_, _>>()
        .map_err(to_err)?;
    let today = today_local();
    for (product_id, net) in taken {
        let back = q3(-net);
        if back != 0.0 {
            record_movement(conn, product_id, &today, "sale_cancel", back, Some(invoice_id), Some("Invoice cancelled".into()))?;
        }
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StockAdjustInput {
    pub product_id: i64,
    /// "add" (stock received), "remove" (damaged, lost, own use) or "count" (set to a counted number)
    pub action: String,
    pub quantity: f64,
    pub movement_date: Option<String>,
    pub note: Option<String>,
}

#[tauri::command(rename_all = "camelCase")]
pub fn adjust_stock(state: State<DbState>, input: StockAdjustInput) -> AppResult<Product> {
    let mut conn = lock_conn(&state)?;
    let product = crate::masters::product_by_id(&conn, input.product_id)?;
    if !product.track_stock {
        return Err(format!("Stock isn't tracked for {}. Turn on \"Track stock\" first.", product.name));
    }
    if !input.quantity.is_finite() || input.quantity < 0.0 {
        return Err("Quantity must be 0 or more".to_string());
    }
    let date = non_empty(input.movement_date).unwrap_or_else(today_local);
    let note = non_empty(input.note);
    let (kind, change) = match input.action.as_str() {
        "add" => ("purchase", input.quantity),
        "remove" => ("adjustment", -input.quantity),
        "count" => ("adjustment", input.quantity - product.stock_qty),
        other => return Err(format!("Unknown stock action: {}", other)),
    };
    if input.action != "count" && input.quantity == 0.0 {
        return Err("Enter a quantity greater than 0".to_string());
    }
    let note = match (input.action.as_str(), note) {
        ("count", Some(n)) => Some(format!("Counted {} · {}", fmt_qty(input.quantity), n)),
        ("count", None) => Some(format!("Counted {}", fmt_qty(input.quantity))),
        (_, n) => n,
    };
    let tx = conn.transaction().map_err(to_err)?;
    if q3(change) != 0.0 || input.action == "count" {
        record_movement(&tx, product.id, &date, kind, change, None, note)?;
    }
    tx.commit().map_err(to_err)?;
    crate::masters::product_by_id(&conn, product.id)
}

pub fn fmt_qty(value: f64) -> String {
    let text = format!("{:.3}", q3(value));
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StockMovement {
    pub id: i64,
    pub product_id: i64,
    pub product_name: String,
    pub movement_date: String,
    pub kind: String,
    pub quantity: f64,
    pub balance_after: f64,
    pub invoice_id: Option<i64>,
    pub invoice_number: Option<String>,
    pub note: Option<String>,
    pub created_at: String,
}

#[tauri::command(rename_all = "camelCase")]
pub fn list_stock_movements(state: State<DbState>, product_id: Option<i64>) -> AppResult<Vec<StockMovement>> {
    let conn = lock_conn(&state)?;
    stock_movements(&conn, product_id)
}

pub fn stock_movements(conn: &Connection, product_id: Option<i64>) -> AppResult<Vec<StockMovement>> {
    let mut stmt = conn
        .prepare(
            "SELECT m.id, m.product_id, p.name, m.movement_date, m.kind, m.quantity, m.balance_after, m.invoice_id, i.invoice_number, m.note, m.created_at
             FROM stock_movements m JOIN products p ON p.id = m.product_id LEFT JOIN invoices i ON i.id = m.invoice_id
             WHERE ?1 IS NULL OR m.product_id = ?1
             ORDER BY m.id DESC LIMIT 500",
        )
        .map_err(to_err)?;
    let rows = stmt
        .query_map([product_id], |row| {
            Ok(StockMovement {
                id: row.get(0)?,
                product_id: row.get(1)?,
                product_name: row.get(2)?,
                movement_date: row.get(3)?,
                kind: row.get(4)?,
                quantity: row.get(5)?,
                balance_after: row.get(6)?,
                invoice_id: row.get(7)?,
                invoice_number: row.get(8)?,
                note: row.get(9)?,
                created_at: row.get(10)?,
            })
        })
        .map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

/// Tracked, active products at or below their low-stock level (or out of stock).
pub const LOW_STOCK_SQL: &str =
    "track_stock = 1 AND is_active = 1 AND (stock_qty <= 0 OR (low_stock_level IS NOT NULL AND stock_qty <= low_stock_level))";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LowStockItem {
    pub id: i64,
    pub name: String,
    pub unit: String,
    pub stock_qty: f64,
    pub low_stock_level: Option<f64>,
}

pub fn low_stock_items(conn: &Connection) -> AppResult<Vec<LowStockItem>> {
    let mut stmt = conn
        .prepare(&format!("SELECT id, name, unit, stock_qty, low_stock_level FROM products WHERE {} ORDER BY stock_qty, name", LOW_STOCK_SQL))
        .map_err(to_err)?;
    let rows = stmt
        .query_map([], |row| Ok(LowStockItem { id: row.get(0)?, name: row.get(1)?, unit: row.get(2)?, stock_qty: row.get(3)?, low_stock_level: row.get(4)? }))
        .map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::run_migrations(&conn).unwrap();
        conn.execute("INSERT INTO products (name, type, unit, price, tax_rate, track_stock) VALUES ('Pen', 'product', 'pcs', 10, 0, 1)", []).unwrap();
        conn.execute("INSERT INTO products (name, type, unit, price, tax_rate, track_stock) VALUES ('Repair', 'service', 'job', 100, 0, 0)", []).unwrap();
        conn
    }

    fn stock(conn: &Connection, id: i64) -> f64 {
        conn.query_row("SELECT stock_qty FROM products WHERE id=?1", [id], |r| r.get(0)).unwrap()
    }

    #[test]
    fn rounds_quantities() {
        assert_eq!(q3(0.1 + 0.2), 0.3);
        assert_eq!(q3(-0.0), 0.0);
        assert_eq!(fmt_qty(2.5), "2.5");
        assert_eq!(fmt_qty(10.0), "10");
    }

    #[test]
    fn untracked_products_are_ignored() {
        let conn = db();
        let tracked = tracked_quantities(&conn, vec![(Some(1), 2.0), (Some(1), 3.0), (Some(2), 1.0), (None, 4.0)]).unwrap();
        assert_eq!(tracked.into_iter().collect::<Vec<_>>(), vec![(1, 5.0)]);
    }

    #[test]
    fn cancel_returns_only_what_was_taken() {
        let conn = db();
        record_movement(&conn, 1, "2026-01-01", "opening", 10.0, None, None).unwrap();
        conn.execute("INSERT INTO invoices (invoice_number, customer_name_snapshot, invoice_date, subtotal, tax_amount, total_amount, paid_amount, balance_amount, status) VALUES ('X-1', 'A', '2026-01-02', 0, 0, 0, 0, 0, 'unpaid')", []).unwrap();
        apply_new_invoice(&conn, 1, "2026-01-02", vec![(Some(1), 3.0)]).unwrap();
        assert_eq!(stock(&conn, 1), 7.0);
        apply_invoice_edit(&conn, 1, vec![(Some(1), 3.0)], vec![(Some(1), 5.0)]).unwrap();
        assert_eq!(stock(&conn, 1), 5.0);
        apply_invoice_cancel(&conn, 1).unwrap();
        assert_eq!(stock(&conn, 1), 10.0);
        // Cancelling twice would return nothing more.
        apply_invoice_cancel(&conn, 1).unwrap();
        assert_eq!(stock(&conn, 1), 10.0);
    }
}
