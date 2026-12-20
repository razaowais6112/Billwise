//! Payments: record, edit, delete, and one payment spread across several invoices.

use crate::invoices::{get_invoice_by_id, status_from_amounts, InvoiceDetail};
use crate::masters::available_credit;
use crate::{lock_conn, non_empty, r2, to_err, AppResult, DbState};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

pub const PAYMENT_MODES: &[&str] = &["cash", "upi", "card", "bank_transfer", "cheque", "other", "customer_credit"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Payment {
    pub id: i64,
    pub invoice_id: i64,
    pub invoice_number: Option<String>,
    pub customer_id: Option<i64>,
    pub customer_name: Option<String>,
    pub amount: f64,
    pub payment_mode: String,
    pub payment_date: String,
    pub notes: Option<String>,
    pub receipt_ref: Option<String>,
    pub invoice_cancelled: bool,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordPaymentInput {
    invoice_id: i64,
    amount: f64,
    payment_mode: String,
    payment_date: String,
    notes: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePaymentInput {
    amount: f64,
    payment_mode: String,
    payment_date: String,
    notes: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkPaymentInput {
    customer_id: i64,
    amount: f64,
    payment_mode: String,
    payment_date: String,
    notes: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkAllocation {
    pub invoice_id: i64,
    pub invoice_number: String,
    pub amount: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkPaymentResult {
    pub receipt_ref: String,
    pub allocations: Vec<BulkAllocation>,
}

pub fn validate_payment_mode(mode: &str) -> AppResult<()> {
    if PAYMENT_MODES.contains(&mode) {
        Ok(())
    } else {
        Err(format!("Unknown payment mode: {}", mode))
    }
}

fn validate_date(date: &str) -> AppResult<()> {
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").map(|_| ()).map_err(|_| "Payment date is invalid".to_string())
}

const PAYMENT_SELECT: &str = "SELECT p.id, p.invoice_id, i.invoice_number, i.customer_id, i.customer_name_snapshot, p.amount, p.payment_mode, p.payment_date, p.notes, p.receipt_ref, i.status = 'cancelled', p.created_at
    FROM payments p JOIN invoices i ON i.id = p.invoice_id";

fn map_payment(row: &rusqlite::Row<'_>) -> rusqlite::Result<Payment> {
    Ok(Payment {
        id: row.get(0)?,
        invoice_id: row.get(1)?,
        invoice_number: row.get(2)?,
        customer_id: row.get(3)?,
        customer_name: row.get(4)?,
        amount: row.get(5)?,
        payment_mode: row.get(6)?,
        payment_date: row.get(7)?,
        notes: row.get(8)?,
        receipt_ref: row.get(9)?,
        invoice_cancelled: row.get(10)?,
        created_at: row.get(11)?,
    })
}

pub fn invoice_payments(conn: &Connection, invoice_id: i64) -> AppResult<Vec<Payment>> {
    let mut stmt = conn.prepare(&format!("{} WHERE p.invoice_id=?1 ORDER BY p.payment_date DESC, p.id DESC", PAYMENT_SELECT)).map_err(to_err)?;
    let rows = stmt.query_map([invoice_id], map_payment).map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

pub fn recalculate_invoice_payment(conn: &Connection, invoice_id: i64) -> AppResult<()> {
    let total_amount: f64 = conn.query_row("SELECT total_amount FROM invoices WHERE id=?1", [invoice_id], |row| row.get(0)).map_err(to_err)?;
    let paid_amount: f64 = conn.query_row("SELECT COALESCE(SUM(amount), 0) FROM payments WHERE invoice_id=?1", [invoice_id], |row| row.get(0)).map_err(to_err)?;
    let paid_amount = r2(paid_amount);
    let balance = r2((total_amount - paid_amount).max(0.0));
    let status = status_from_amounts(paid_amount, balance);
    conn.execute(
        "UPDATE invoices SET paid_amount=?1, balance_amount=?2, status=?3, updated_at=CURRENT_TIMESTAMP WHERE id=?4 AND status != 'cancelled'",
        params![paid_amount, balance, status, invoice_id],
    )
    .map_err(to_err)?;
    Ok(())
}

/// Checks shared by recording and editing a payment. `other_paid` excludes the payment being edited.
fn check_payment(conn: &Connection, invoice_id: i64, amount: f64, mode: &str, date: &str, previous_credit_use: f64) -> AppResult<()> {
    if amount <= 0.0 {
        return Err("Payment amount must be greater than zero".to_string());
    }
    validate_payment_mode(mode)?;
    validate_date(date)?;
    let (status, customer_id): (String, Option<i64>) = conn
        .query_row("SELECT status, customer_id FROM invoices WHERE id=?1", [invoice_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(to_err)?;
    if status == "cancelled" {
        return Err("Payments on a cancelled invoice cannot be changed".to_string());
    }
    if mode == "customer_credit" {
        let customer_id = customer_id.ok_or("Customer credit can only be used for a saved customer")?;
        if amount > available_credit(conn, customer_id)? + previous_credit_use + 0.001 {
            return Err("Payment is more than the customer's available credit".to_string());
        }
    }
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub fn record_payment(state: State<DbState>, input: RecordPaymentInput) -> AppResult<InvoiceDetail> {
    let amount = r2(input.amount);
    let conn = lock_conn(&state)?;
    check_payment(&conn, input.invoice_id, amount, &input.payment_mode, &input.payment_date, 0.0)?;
    let balance: f64 = conn.query_row("SELECT balance_amount FROM invoices WHERE id=?1", [input.invoice_id], |row| row.get(0)).map_err(to_err)?;
    if amount > balance + 0.001 {
        return Err("Payment amount cannot be greater than invoice balance".to_string());
    }
    conn.execute(
        "INSERT INTO payments (invoice_id, amount, payment_mode, payment_date, notes) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![input.invoice_id, amount, input.payment_mode, input.payment_date, non_empty(input.notes)],
    )
    .map_err(to_err)?;
    recalculate_invoice_payment(&conn, input.invoice_id)?;
    get_invoice_by_id(&conn, input.invoice_id)
}

#[tauri::command(rename_all = "camelCase")]
pub fn update_payment(state: State<DbState>, id: i64, input: UpdatePaymentInput) -> AppResult<InvoiceDetail> {
    let amount = r2(input.amount);
    let conn = lock_conn(&state)?;
    let (invoice_id, old_amount, old_mode): (i64, f64, String) = conn
        .query_row("SELECT invoice_id, amount, payment_mode FROM payments WHERE id=?1", [id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .map_err(to_err)?;
    let previous_credit_use = if old_mode == "customer_credit" { old_amount } else { 0.0 };
    check_payment(&conn, invoice_id, amount, &input.payment_mode, &input.payment_date, previous_credit_use)?;
    let balance: f64 = conn.query_row("SELECT balance_amount FROM invoices WHERE id=?1", [invoice_id], |row| row.get(0)).map_err(to_err)?;
    if amount > balance + old_amount + 0.001 {
        return Err("Payment amount cannot be greater than invoice balance".to_string());
    }
    conn.execute(
        "UPDATE payments SET amount=?1, payment_mode=?2, payment_date=?3, notes=?4, updated_at=CURRENT_TIMESTAMP WHERE id=?5",
        params![amount, input.payment_mode, input.payment_date, non_empty(input.notes), id],
    )
    .map_err(to_err)?;
    recalculate_invoice_payment(&conn, invoice_id)?;
    get_invoice_by_id(&conn, invoice_id)
}

#[tauri::command(rename_all = "camelCase")]
pub fn delete_payment(state: State<DbState>, id: i64) -> AppResult<InvoiceDetail> {
    let conn = lock_conn(&state)?;
    let (invoice_id, status): (i64, String) = conn
        .query_row("SELECT p.invoice_id, i.status FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.id=?1", [id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(to_err)?;
    if status == "cancelled" {
        return Err("Payments on a cancelled invoice are kept for the record. Its credit note shows how they were settled.".to_string());
    }
    conn.execute("DELETE FROM payments WHERE id=?1", [id]).map_err(to_err)?;
    recalculate_invoice_payment(&conn, invoice_id)?;
    get_invoice_by_id(&conn, invoice_id)
}

/// Apply one payment to a customer's open invoices, oldest first.
pub fn allocate_oldest_first(open: &[(i64, String, f64)], amount: f64) -> Vec<BulkAllocation> {
    let mut remaining = r2(amount);
    let mut allocations = Vec::new();
    for (invoice_id, invoice_number, balance) in open {
        if remaining <= 0.0 {
            break;
        }
        let applied = r2(remaining.min(*balance));
        if applied > 0.0 {
            allocations.push(BulkAllocation { invoice_id: *invoice_id, invoice_number: invoice_number.clone(), amount: applied });
            remaining = r2(remaining - applied);
        }
    }
    allocations
}

#[tauri::command(rename_all = "camelCase")]
pub fn record_bulk_payment(state: State<DbState>, input: BulkPaymentInput) -> AppResult<BulkPaymentResult> {
    let amount = r2(input.amount);
    if amount <= 0.0 {
        return Err("Payment amount must be greater than zero".to_string());
    }
    validate_payment_mode(&input.payment_mode)?;
    validate_date(&input.payment_date)?;
    let mut conn = lock_conn(&state)?;
    if input.payment_mode == "customer_credit" && amount > available_credit(&conn, input.customer_id)? + 0.001 {
        return Err("Payment is more than the customer's available credit".to_string());
    }
    let open: Vec<(i64, String, f64)> = {
        let mut stmt = conn
            .prepare("SELECT id, invoice_number, balance_amount FROM invoices WHERE customer_id=?1 AND status IN ('unpaid', 'partial') AND balance_amount > 0 ORDER BY invoice_date ASC, id ASC")
            .map_err(to_err)?;
        let rows = stmt.query_map([input.customer_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).map_err(to_err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(to_err)?
    };
    let outstanding = r2(open.iter().map(|(_, _, balance)| balance).sum());
    if amount > outstanding + 0.001 {
        return Err(format!("Amount is more than this customer's total outstanding balance ({:.2})", outstanding));
    }
    let allocations = allocate_oldest_first(&open, amount);
    let receipt_ref = format!("RCPT-{}", chrono::Local::now().format("%Y%m%d-%H%M%S"));
    let notes = non_empty(input.notes).unwrap_or_else(|| format!("Part of {}", receipt_ref));
    let tx = conn.transaction().map_err(to_err)?;
    for allocation in &allocations {
        tx.execute(
            "INSERT INTO payments (invoice_id, amount, payment_mode, payment_date, notes, receipt_ref) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![allocation.invoice_id, allocation.amount, input.payment_mode, input.payment_date, notes, receipt_ref],
        )
        .map_err(to_err)?;
        recalculate_invoice_payment(&tx, allocation.invoice_id)?;
    }
    tx.commit().map_err(to_err)?;
    Ok(BulkPaymentResult { receipt_ref, allocations })
}

#[tauri::command(rename_all = "camelCase")]
pub fn list_payments(state: State<DbState>, filters: Option<serde_json::Value>) -> AppResult<Vec<Payment>> {
    let conn = lock_conn(&state)?;
    let get = |key: &str| filters.as_ref().and_then(|v| v.get(key)).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let like = format!("%{}%", get("query").trim());
    let sql = format!(
        "{} WHERE (?1 = '' OR p.payment_mode = ?1) AND (?2 = '' OR p.payment_date >= ?2) AND (?3 = '' OR p.payment_date <= ?3)
           AND (i.invoice_number LIKE ?4 OR i.customer_name_snapshot LIKE ?4 OR COALESCE(p.receipt_ref, '') LIKE ?4)
         ORDER BY p.payment_date DESC, p.id DESC LIMIT 2000",
        PAYMENT_SELECT
    );
    let mut stmt = conn.prepare(&sql).map_err(to_err)?;
    let rows = stmt.query_map(params![get("mode"), get("from"), get("to"), like], map_payment).map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allocates_oldest_invoice_first() {
        let open = vec![(1, "INV-1".to_string(), 100.0), (2, "INV-2".to_string(), 50.0), (3, "INV-3".to_string(), 70.0)];
        let result = allocate_oldest_first(&open, 130.0);
        assert_eq!(result.len(), 2);
        assert_eq!((result[0].invoice_id, result[0].amount), (1, 100.0));
        assert_eq!((result[1].invoice_id, result[1].amount), (2, 30.0));
    }

    #[test]
    fn rejects_unknown_payment_mode() {
        assert!(validate_payment_mode("upi").is_ok());
        assert!(validate_payment_mode("bitcoin").is_err());
    }
}
