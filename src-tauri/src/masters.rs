//! Customers and products/services.

use crate::{lock_conn, non_empty, r2, to_err, AppResult, DbState};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Customer {
    pub id: i64,
    pub name: String,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub address: Option<String>,
    pub gstin: Option<String>,
    pub state: Option<String>,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
    /// Sum of unpaid balances on this customer's open invoices.
    pub outstanding_balance: f64,
    /// Credit from cancelled invoices that can be used to pay future invoices.
    pub available_credit: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerInput {
    name: Option<String>,
    phone: Option<String>,
    email: Option<String>,
    address: Option<String>,
    gstin: Option<String>,
    state: Option<String>,
}

const OUTSTANDING_SQL: &str = "COALESCE((SELECT SUM(i.balance_amount) FROM invoices i WHERE i.customer_id = c.id AND i.status IN ('unpaid', 'partial')), 0)";
const CREDIT_SQL: &str = "COALESCE((SELECT SUM(cn.amount) FROM credit_notes cn WHERE cn.customer_id = c.id AND cn.settlement = 'customer_credit'), 0)
    - COALESCE((SELECT SUM(p.amount) FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.customer_id = c.id AND p.payment_mode = 'customer_credit'), 0)";

fn customer_select() -> String {
    format!(
        "SELECT c.id, c.name, c.phone, c.email, c.address, c.gstin, c.state, c.is_active, c.created_at, c.updated_at, {}, {} FROM customers c",
        OUTSTANDING_SQL, CREDIT_SQL
    )
}

pub fn available_credit(conn: &Connection, customer_id: i64) -> AppResult<f64> {
    let sql = format!("SELECT {} FROM customers c WHERE c.id = ?1", CREDIT_SQL);
    conn.query_row(&sql, [customer_id], |row| row.get::<_, f64>(0)).map(r2).map_err(to_err)
}

#[tauri::command(rename_all = "camelCase")]
pub fn list_customers(state: State<DbState>, query: Option<String>) -> AppResult<Vec<Customer>> {
    let conn = lock_conn(&state)?;
    let like = format!("%{}%", query.unwrap_or_default().trim());
    let sql = format!(
        "{} WHERE c.name LIKE ?1 OR c.phone LIKE ?1 OR c.gstin LIKE ?1 OR c.email LIKE ?1 ORDER BY c.is_active DESC, c.name LIMIT 1000",
        customer_select()
    );
    let mut stmt = conn.prepare(&sql).map_err(to_err)?;
    let rows = stmt.query_map([like], map_customer).map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

#[tauri::command(rename_all = "camelCase")]
pub fn get_customer(state: State<DbState>, id: i64) -> AppResult<Customer> {
    let conn = lock_conn(&state)?;
    customer_by_id(&conn, id)
}

fn normalize_gstin(value: Option<String>) -> AppResult<Option<String>> {
    let gstin = non_empty(value).map(|v| v.to_uppercase());
    if let Some(g) = &gstin {
        if g.len() != 15 || !g.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Err("GSTIN must be 15 letters/digits".to_string());
        }
    }
    Ok(gstin)
}

/// The first two digits of a GSTIN are the state code; use them when no state was picked.
fn state_from(state: Option<String>, gstin: &Option<String>) -> Option<String> {
    non_empty(state).or_else(|| gstin.as_ref().map(|g| g[..2].to_string()))
}

#[tauri::command(rename_all = "camelCase")]
pub fn create_customer(state: State<DbState>, input: CustomerInput) -> AppResult<Customer> {
    let name = non_empty(input.name).ok_or("Customer name is required")?;
    let gstin = normalize_gstin(input.gstin)?;
    let customer_state = state_from(input.state, &gstin);
    let conn = lock_conn(&state)?;
    conn.execute(
        "INSERT INTO customers (name, phone, email, address, gstin, state) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![name, non_empty(input.phone), non_empty(input.email), non_empty(input.address), gstin, customer_state],
    )
    .map_err(to_err)?;
    customer_by_id(&conn, conn.last_insert_rowid())
}

#[tauri::command(rename_all = "camelCase")]
pub fn update_customer(state: State<DbState>, id: i64, input: CustomerInput) -> AppResult<Customer> {
    let conn = lock_conn(&state)?;
    let current = customer_by_id(&conn, id)?;
    let name = match input.name {
        Some(name) => non_empty(Some(name)).ok_or("Customer name is required")?,
        None => current.name,
    };
    // A field sent as an empty string clears it; a missing field keeps the current value.
    let gstin = match input.gstin {
        Some(value) => normalize_gstin(Some(value))?,
        None => current.gstin,
    };
    let customer_state = match input.state {
        Some(value) => state_from(Some(value), &gstin),
        None => current.state.or_else(|| state_from(None, &gstin)),
    };
    conn.execute(
        "UPDATE customers SET name=?1, phone=?2, email=?3, address=?4, gstin=?5, state=?6, updated_at=CURRENT_TIMESTAMP WHERE id=?7",
        params![
            name,
            input.phone.map(|v| non_empty(Some(v))).unwrap_or(current.phone),
            input.email.map(|v| non_empty(Some(v))).unwrap_or(current.email),
            input.address.map(|v| non_empty(Some(v))).unwrap_or(current.address),
            gstin,
            customer_state,
            id
        ],
    )
    .map_err(to_err)?;
    customer_by_id(&conn, id)
}

#[tauri::command(rename_all = "camelCase")]
pub fn set_customer_active(state: State<DbState>, id: i64, active: bool) -> AppResult<()> {
    let conn = lock_conn(&state)?;
    conn.execute("UPDATE customers SET is_active=?1, updated_at=CURRENT_TIMESTAMP WHERE id=?2", params![active as i64, id]).map_err(to_err)?;
    Ok(())
}

pub fn customer_by_id(conn: &Connection, id: i64) -> AppResult<Customer> {
    conn.query_row(&format!("{} WHERE c.id=?1", customer_select()), [id], map_customer).map_err(to_err)
}

fn map_customer(row: &rusqlite::Row<'_>) -> rusqlite::Result<Customer> {
    Ok(Customer {
        id: row.get(0)?,
        name: row.get(1)?,
        phone: row.get(2)?,
        email: row.get(3)?,
        address: row.get(4)?,
        gstin: row.get(5)?,
        state: row.get(6)?,
        is_active: row.get::<_, i64>(7)? == 1,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        outstanding_balance: r2(row.get(10)?),
        available_credit: r2(row.get::<_, f64>(11)?.max(0.0)),
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Product {
    pub id: i64,
    pub name: String,
    pub description: Option<String>,
    pub r#type: String,
    pub unit: String,
    pub price: f64,
    pub tax_rate: f64,
    pub hsn_code: Option<String>,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
    pub track_stock: bool,
    pub stock_qty: f64,
    pub low_stock_level: Option<f64>,
    pub category: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductInput {
    name: Option<String>,
    description: Option<String>,
    r#type: Option<String>,
    unit: Option<String>,
    price: Option<f64>,
    tax_rate: Option<f64>,
    hsn_code: Option<String>,
    /// When present, also sets low_stock_level (None clears it).
    track_stock: Option<bool>,
    low_stock_level: Option<f64>,
    /// Only on create: starting count when stock is tracked.
    opening_stock: Option<f64>,
    /// Empty string clears it; leaving it out keeps the current one on update.
    category: Option<String>,
}

const PRODUCT_COLUMNS: &str = "id, name, description, type, unit, price, tax_rate, hsn_code, is_active, created_at, updated_at, track_stock, stock_qty, low_stock_level, category";

fn validate_stock_fields(input: &ProductInput) -> AppResult<()> {
    if input.low_stock_level.is_some_and(|v| !v.is_finite() || v < 0.0) {
        return Err("Low stock level must be 0 or more".to_string());
    }
    if input.opening_stock.is_some_and(|v| !v.is_finite() || v < 0.0) {
        return Err("Opening stock must be 0 or more".to_string());
    }
    Ok(())
}

fn normalize_hsn(value: Option<String>) -> AppResult<Option<String>> {
    let hsn = non_empty(value);
    if let Some(code) = &hsn {
        if !(4..=8).contains(&code.len()) || !code.chars().all(|c| c.is_ascii_digit()) {
            return Err("HSN/SAC code must be 4 to 8 digits".to_string());
        }
    }
    Ok(hsn)
}

fn product_type(value: Option<String>) -> String {
    if value.as_deref() == Some("service") { "service".into() } else { "product".into() }
}

#[tauri::command(rename_all = "camelCase")]
pub fn list_products(state: State<DbState>, query: Option<String>) -> AppResult<Vec<Product>> {
    let conn = lock_conn(&state)?;
    let like = format!("%{}%", query.unwrap_or_default().trim());
    let mut stmt = conn
        .prepare(&format!("SELECT {} FROM products WHERE name LIKE ?1 OR hsn_code LIKE ?1 OR category LIKE ?1 ORDER BY is_active DESC, name LIMIT 1000", PRODUCT_COLUMNS))
        .map_err(to_err)?;
    let rows = stmt.query_map([like], map_product).map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

#[tauri::command(rename_all = "camelCase")]
pub fn get_product(state: State<DbState>, id: i64) -> AppResult<Product> {
    let conn = lock_conn(&state)?;
    product_by_id(&conn, id)
}

#[tauri::command(rename_all = "camelCase")]
pub fn create_product(state: State<DbState>, input: ProductInput) -> AppResult<Product> {
    validate_stock_fields(&input)?;
    let name = non_empty(input.name).ok_or("Product/service name is required")?;
    let price = input.price.unwrap_or(0.0);
    let tax_rate = input.tax_rate.unwrap_or(0.0);
    if price < 0.0 || !(0.0..=100.0).contains(&tax_rate) {
        return Err("Price and tax rate are invalid".to_string());
    }
    let hsn = normalize_hsn(input.hsn_code)?;
    let kind = product_type(input.r#type);
    let track = input.track_stock.unwrap_or(false) && kind == "product";
    let mut conn = lock_conn(&state)?;
    if crate::import::product_id_by_name(&conn, &name)?.is_some() {
        return Err(format!("A product named \"{}\" already exists", name.trim()));
    }
    let tx = conn.transaction().map_err(to_err)?;
    tx.execute(
        "INSERT INTO products (name, description, type, unit, price, tax_rate, hsn_code, track_stock, low_stock_level, category) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![name, non_empty(input.description), kind, non_empty(input.unit).unwrap_or("pcs".into()), price, tax_rate, hsn, track as i64, if track { input.low_stock_level } else { None }, non_empty(input.category)],
    )
    .map_err(to_err)?;
    let id = tx.last_insert_rowid();
    if track {
        let opening = input.opening_stock.unwrap_or(0.0);
        if opening > 0.0 {
            crate::stock::record_movement(&tx, id, &crate::today_local(), "opening", opening, None, Some("Opening stock".into()))?;
        }
    }
    tx.commit().map_err(to_err)?;
    product_by_id(&conn, id)
}

#[tauri::command(rename_all = "camelCase")]
pub fn update_product(state: State<DbState>, id: i64, input: ProductInput) -> AppResult<Product> {
    let conn = lock_conn(&state)?;
    let current = product_by_id(&conn, id)?;
    let price = input.price.unwrap_or(current.price);
    let tax_rate = input.tax_rate.unwrap_or(current.tax_rate);
    if price < 0.0 || !(0.0..=100.0).contains(&tax_rate) {
        return Err("Price and tax rate are invalid".to_string());
    }
    validate_stock_fields(&input)?;
    let hsn = match input.hsn_code {
        Some(value) => normalize_hsn(Some(value))?,
        None => current.hsn_code.clone(),
    };
    let kind = input.r#type.clone().map(|v| product_type(Some(v))).unwrap_or(current.r#type.clone());
    let (track, low_level) = match input.track_stock {
        Some(track) => (track && kind == "product", if track && kind == "product" { input.low_stock_level } else { None }),
        None => (current.track_stock && kind == "product", current.low_stock_level),
    };
    conn.execute(
        "UPDATE products SET track_stock=?1, low_stock_level=?2 WHERE id=?3",
        params![track as i64, low_level, id],
    )
    .map_err(to_err)?;
    conn.execute(
        "UPDATE products SET name=?1, description=?2, type=?3, unit=?4, price=?5, tax_rate=?6, hsn_code=?7, category=?8, updated_at=CURRENT_TIMESTAMP WHERE id=?9",
        params![
            non_empty(input.name).unwrap_or(current.name),
            input.description.map(|v| non_empty(Some(v))).unwrap_or(current.description),
            kind,
            non_empty(input.unit).unwrap_or(current.unit),
            price,
            tax_rate,
            hsn,
            input.category.map(|v| non_empty(Some(v))).unwrap_or(current.category),
            id
        ],
    )
    .map_err(to_err)?;
    product_by_id(&conn, id)
}

#[tauri::command(rename_all = "camelCase")]
pub fn set_product_active(state: State<DbState>, id: i64, active: bool) -> AppResult<()> {
    let conn = lock_conn(&state)?;
    conn.execute("UPDATE products SET is_active=?1, updated_at=CURRENT_TIMESTAMP WHERE id=?2", params![active as i64, id]).map_err(to_err)?;
    Ok(())
}

pub fn product_by_id(conn: &Connection, id: i64) -> AppResult<Product> {
    conn.query_row(&format!("SELECT {} FROM products WHERE id=?1", PRODUCT_COLUMNS), [id], map_product).map_err(to_err)
}

fn map_product(row: &rusqlite::Row<'_>) -> rusqlite::Result<Product> {
    Ok(Product {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        r#type: row.get(3)?,
        unit: row.get(4)?,
        price: row.get(5)?,
        tax_rate: row.get(6)?,
        hsn_code: row.get(7)?,
        is_active: row.get::<_, i64>(8)? == 1,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        track_stock: row.get::<_, i64>(11)? == 1,
        stock_qty: row.get(12)?,
        low_stock_level: row.get(13)?,
        category: row.get(14)?,
    })
}
