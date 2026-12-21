//! Bulk import of products and customers from spreadsheet rows.
//! The frontend parses the CSV and maps columns; every value arrives as text and is validated here.
//! `apply = false` returns what would happen (the preview); `apply = true` saves it in one transaction.

use crate::{lock_conn, non_empty, to_err, AppResult, DbState};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::State;

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProductImportRow {
    /// Line number in the source file, for messages.
    pub line: usize,
    pub name: Option<String>,
    pub r#type: Option<String>,
    pub hsn_code: Option<String>,
    pub unit: Option<String>,
    pub price: Option<String>,
    pub tax_rate: Option<String>,
    pub description: Option<String>,
    pub active: Option<String>,
    pub track_stock: Option<String>,
    pub stock: Option<String>,
    pub low_stock_level: Option<String>,
    pub category: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CustomerImportRow {
    pub line: usize,
    pub name: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub gstin: Option<String>,
    pub state: Option<String>,
    pub address: Option<String>,
    pub active: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportRowResult {
    pub line: usize,
    pub name: String,
    /// "create", "update", "unchanged" or "error".
    pub action: String,
    pub message: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub applied: bool,
    pub created: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub errors: usize,
    pub results: Vec<ImportRowResult>,
}

fn summarize(results: Vec<ImportRowResult>, applied: bool) -> ImportSummary {
    let count = |action: &str| results.iter().filter(|r| r.action == action).count();
    ImportSummary { applied, created: count("create"), updated: count("update"), unchanged: count("unchanged"), errors: count("error"), results }
}

/// "₹1,250.50", "1250", "18%" -> number.
pub fn parse_number(value: &str) -> Option<f64> {
    let cleaned: String = value.chars().filter(|c| c.is_ascii_digit() || *c == '.' || *c == '-').collect();
    if cleaned.is_empty() {
        return None;
    }
    cleaned.parse::<f64>().ok().filter(|n| n.is_finite())
}

/// Yes/No style cells. Empty means "not given".
fn parse_bool(value: &str) -> Result<Option<bool>, String> {
    match value.trim().to_lowercase().as_str() {
        "" => Ok(None),
        "yes" | "y" | "true" | "1" | "active" => Ok(Some(true)),
        "no" | "n" | "false" | "0" | "inactive" => Ok(Some(false)),
        other => Err(format!("Active should be Yes or No, not \"{}\"", other)),
    }
}

fn row_error(line: usize, name: &str, message: String) -> ImportRowResult {
    ImportRowResult { line, name: name.to_string(), action: "error".into(), message: Some(message) }
}

// ---------- Products ----------

#[derive(Debug, Clone, PartialEq)]
struct ProductValues {
    name: String,
    r#type: String,
    hsn_code: Option<String>,
    unit: String,
    price: f64,
    tax_rate: f64,
    description: Option<String>,
    is_active: bool,
    track_stock: bool,
    low_stock_level: Option<f64>,
    /// Target stock count. Ignored unless stock is tracked.
    stock_qty: f64,
    category: Option<String>,
}

/// Validate one row. Missing cells fall back to the existing product (when updating) or to defaults.
fn product_values(row: &ProductImportRow, existing: Option<&ProductValues>) -> Result<ProductValues, String> {
    let name = non_empty(row.name.clone()).ok_or("Name is required")?;
    let cell = |v: &Option<String>| non_empty(v.clone());

    let r#type = match cell(&row.r#type).map(|t| t.to_lowercase()) {
        Some(t) if t.starts_with("serv") => "service".to_string(),
        Some(t) if t.starts_with("prod") || t.starts_with("good") => "product".to_string(),
        Some(t) => return Err(format!("Type should be Product or Service, not \"{}\"", t)),
        None => existing.map(|e| e.r#type.clone()).unwrap_or_else(|| "product".into()),
    };
    let hsn_code = match cell(&row.hsn_code) {
        Some(code) => {
            // Excel often turns 8471 into 8471.0
            let code = code.trim_end_matches(".0").to_string();
            if !(4..=8).contains(&code.len()) || !code.chars().all(|c| c.is_ascii_digit()) {
                return Err(format!("HSN/SAC \"{}\" must be 4 to 8 digits", code));
            }
            Some(code)
        }
        None => existing.and_then(|e| e.hsn_code.clone()),
    };
    let price = match cell(&row.price) {
        Some(text) => parse_number(&text).filter(|p| *p >= 0.0).ok_or(format!("Price \"{}\" isn't a valid amount", text))?,
        None => existing.map(|e| e.price).unwrap_or(0.0),
    };
    let tax_rate = match cell(&row.tax_rate) {
        Some(text) => parse_number(&text).filter(|t| (0.0..=100.0).contains(t)).ok_or(format!("GST % \"{}\" must be between 0 and 100", text))?,
        None => existing.map(|e| e.tax_rate).unwrap_or(0.0),
    };
    let is_active = match parse_bool(row.active.as_deref().unwrap_or(""))? {
        Some(active) => active,
        None => existing.map(|e| e.is_active).unwrap_or(true),
    };
    let stock_cell = cell(&row.stock);
    let track_stock = match parse_bool(row.track_stock.as_deref().unwrap_or(""))? {
        Some(track) => track,
        // Filling in a Stock number switches tracking on.
        None => stock_cell.is_some() || existing.map(|e| e.track_stock).unwrap_or(false),
    } && r#type == "product";
    let stock_qty = match (&stock_cell, track_stock) {
        (Some(text), true) => parse_number(text).filter(|q| *q >= 0.0).ok_or(format!("Stock \"{}\" must be a number, 0 or more", text))?,
        _ => existing.map(|e| e.stock_qty).unwrap_or(0.0),
    };
    let low_stock_level = if !track_stock {
        None
    } else {
        match cell(&row.low_stock_level) {
            Some(text) => Some(parse_number(&text).filter(|q| *q >= 0.0).ok_or(format!("Low stock level \"{}\" must be a number, 0 or more", text))?),
            None => existing.and_then(|e| e.low_stock_level),
        }
    };
    Ok(ProductValues {
        track_stock,
        low_stock_level,
        stock_qty: crate::stock::q3(stock_qty),
        name,
        r#type,
        hsn_code,
        unit: cell(&row.unit).or_else(|| existing.map(|e| e.unit.clone())).unwrap_or_else(|| "pcs".into()),
        price,
        tax_rate,
        description: cell(&row.description).or_else(|| existing.and_then(|e| e.description.clone())),
        category: cell(&row.category).or_else(|| existing.and_then(|e| e.category.clone())),
        is_active,
    })
}

fn existing_products(conn: &Connection) -> AppResult<HashMap<String, (i64, ProductValues)>> {
    let mut stmt = conn
        .prepare("SELECT id, name, type, hsn_code, unit, price, tax_rate, description, is_active, track_stock, low_stock_level, stock_qty, category FROM products")
        .map_err(to_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                ProductValues {
                    name: row.get(1)?,
                    r#type: row.get(2)?,
                    hsn_code: row.get(3)?,
                    unit: row.get(4)?,
                    price: row.get(5)?,
                    tax_rate: row.get(6)?,
                    description: row.get(7)?,
                    is_active: row.get::<_, i64>(8)? == 1,
                    track_stock: row.get::<_, i64>(9)? == 1,
                    low_stock_level: row.get(10)?,
                    stock_qty: row.get(11)?,
                    category: row.get(12)?,
                },
            ))
        })
        .map_err(to_err)?;
    let mut map = HashMap::new();
    for row in rows {
        let (id, values) = row.map_err(to_err)?;
        map.entry(values.name.trim().to_lowercase()).or_insert((id, values));
    }
    Ok(map)
}

#[tauri::command(rename_all = "camelCase")]
pub fn import_products(state: State<DbState>, rows: Vec<ProductImportRow>, apply: bool) -> AppResult<ImportSummary> {
    let mut conn = lock_conn(&state)?;
    let existing = existing_products(&conn)?;
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut plan: Vec<(ImportRowResult, Option<(Option<i64>, ProductValues)>)> = Vec::new();

    for row in &rows {
        let display = row.name.clone().unwrap_or_default().trim().to_string();
        let key = display.to_lowercase();
        if let Some(first) = seen.get(&key).filter(|_| !key.is_empty()) {
            plan.push((row_error(row.line, &display, format!("Same name as line {}", first)), None));
            continue;
        }
        seen.insert(key.clone(), row.line);
        let current = existing.get(&key);
        match product_values(row, current.map(|(_, v)| v)) {
            Err(message) => plan.push((row_error(row.line, &display, message), None)),
            Ok(values) => {
                let (action, id) = match current {
                    Some((id, old)) if *old == values => ("unchanged", Some(*id)),
                    Some((id, _)) => ("update", Some(*id)),
                    None => ("create", None),
                };
                let mut notes = Vec::new();
                if let Some((_, old)) = current {
                    if (old.price - values.price).abs() > 1e-9 {
                        notes.push(format!("price {:.2} → {:.2}", old.price, values.price));
                    }
                    if values.track_stock && (old.stock_qty - values.stock_qty).abs() > 1e-9 {
                        notes.push(format!("stock {} → {}", crate::stock::fmt_qty(old.stock_qty), crate::stock::fmt_qty(values.stock_qty)));
                    }
                } else if values.track_stock {
                    notes.push(format!("opening stock {}", crate::stock::fmt_qty(values.stock_qty)));
                }
                let message = if notes.is_empty() { None } else { Some(notes.join(", ")) };
                plan.push((ImportRowResult { line: row.line, name: values.name.clone(), action: action.into(), message }, Some((id, values))));
            }
        }
    }

    if apply {
        let tx = conn.transaction().map_err(to_err)?;
        let today = crate::today_local();
        for (result, values) in &plan {
            let Some((id, v)) = values else { continue };
            match (result.action.as_str(), id) {
                ("create", _) => {
                    tx.execute(
                        "INSERT INTO products (name, type, hsn_code, unit, price, tax_rate, description, is_active, track_stock, low_stock_level, category)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                        params![v.name, v.r#type, v.hsn_code, v.unit, v.price, v.tax_rate, v.description, v.is_active as i64, v.track_stock as i64, v.low_stock_level, v.category],
                    )
                    .map_err(to_err)?;
                    if v.track_stock && v.stock_qty != 0.0 {
                        crate::stock::record_movement(&tx, tx.last_insert_rowid(), &today, "opening", v.stock_qty, None, Some("CSV import".into()))?;
                    }
                }
                ("update", Some(id)) => {
                    tx.execute(
                        "UPDATE products SET name=?1, type=?2, hsn_code=?3, unit=?4, price=?5, tax_rate=?6, description=?7, is_active=?8, track_stock=?9, low_stock_level=?10,
                            category=?11, updated_at=CURRENT_TIMESTAMP WHERE id=?12",
                        params![v.name, v.r#type, v.hsn_code, v.unit, v.price, v.tax_rate, v.description, v.is_active as i64, v.track_stock as i64, v.low_stock_level, v.category, id],
                    )
                    .map_err(to_err)?;
                    let current: f64 = tx.query_row("SELECT stock_qty FROM products WHERE id=?1", [id], |row| row.get(0)).map_err(to_err)?;
                    if v.track_stock && (current - v.stock_qty).abs() > 1e-9 {
                        let note = format!("CSV import (counted {})", crate::stock::fmt_qty(v.stock_qty));
                        crate::stock::record_movement(&tx, *id, &today, "adjustment", v.stock_qty - current, None, Some(note))?;
                    }
                }
                _ => {}
            }
        }
        tx.commit().map_err(to_err)?;
    }
    Ok(summarize(plan.into_iter().map(|(result, _)| result).collect(), apply))
}

// ---------- Customers ----------

#[derive(Debug, Clone, PartialEq)]
struct CustomerValues {
    name: String,
    phone: Option<String>,
    email: Option<String>,
    gstin: Option<String>,
    state: Option<String>,
    address: Option<String>,
    is_active: bool,
}

/// Accepts "27", "27-Maharashtra" or "Maharashtra".
fn state_code(value: &str, states: &[(&str, &str)]) -> Result<String, String> {
    let text = value.trim();
    let digits: String = text.chars().take_while(|c| c.is_ascii_digit()).collect();
    if !digits.is_empty() {
        let code = format!("{:0>2}", digits);
        if states.iter().any(|(c, _)| *c == code) {
            return Ok(code);
        }
    }
    let lower = text.trim_start_matches(|c: char| c.is_ascii_digit() || c == '-' || c == ' ').to_lowercase();
    states
        .iter()
        .find(|(_, name)| name.to_lowercase() == lower)
        .map(|(code, _)| code.to_string())
        .ok_or(format!("Unknown state \"{}\"", text))
}

pub const STATES: &[(&str, &str)] = &[
    ("01", "Jammu and Kashmir"), ("02", "Himachal Pradesh"), ("03", "Punjab"), ("04", "Chandigarh"), ("05", "Uttarakhand"),
    ("06", "Haryana"), ("07", "Delhi"), ("08", "Rajasthan"), ("09", "Uttar Pradesh"), ("10", "Bihar"), ("11", "Sikkim"),
    ("12", "Arunachal Pradesh"), ("13", "Nagaland"), ("14", "Manipur"), ("15", "Mizoram"), ("16", "Tripura"), ("17", "Meghalaya"),
    ("18", "Assam"), ("19", "West Bengal"), ("20", "Jharkhand"), ("21", "Odisha"), ("22", "Chhattisgarh"), ("23", "Madhya Pradesh"),
    ("24", "Gujarat"), ("26", "Dadra and Nagar Haveli and Daman and Diu"), ("27", "Maharashtra"), ("29", "Karnataka"), ("30", "Goa"),
    ("31", "Lakshadweep"), ("32", "Kerala"), ("33", "Tamil Nadu"), ("34", "Puducherry"), ("35", "Andaman and Nicobar Islands"),
    ("36", "Telangana"), ("37", "Andhra Pradesh"), ("38", "Ladakh"), ("97", "Other Territory"),
];

fn digits_only(value: &str) -> String {
    value.chars().filter(|c| c.is_ascii_digit()).collect()
}

fn customer_values(row: &CustomerImportRow, existing: Option<&CustomerValues>) -> Result<CustomerValues, String> {
    let name = non_empty(row.name.clone()).ok_or("Name is required")?;
    let cell = |v: &Option<String>| non_empty(v.clone());
    let gstin = match cell(&row.gstin).map(|g| g.to_uppercase()) {
        Some(g) if g.len() != 15 || !g.chars().all(|c| c.is_ascii_alphanumeric()) => return Err(format!("GSTIN \"{}\" must be 15 letters/digits", g)),
        Some(g) => Some(g),
        None => existing.and_then(|e| e.gstin.clone()),
    };
    let state = match cell(&row.state) {
        Some(text) => Some(state_code(&text, STATES)?),
        None => existing.and_then(|e| e.state.clone()).or_else(|| gstin.as_ref().map(|g| g[..2].to_string())),
    };
    let email = cell(&row.email).or_else(|| existing.and_then(|e| e.email.clone()));
    if let Some(e) = &email {
        if !e.contains('@') {
            return Err(format!("Email \"{}\" doesn't look right", e));
        }
    }
    let is_active = match parse_bool(row.active.as_deref().unwrap_or(""))? {
        Some(active) => active,
        None => existing.map(|e| e.is_active).unwrap_or(true),
    };
    Ok(CustomerValues {
        name,
        // Excel may show phone numbers as 9.87654E+09; keep what was typed but strip a trailing ".0".
        phone: cell(&row.phone).map(|p| p.trim_end_matches(".0").to_string()).or_else(|| existing.and_then(|e| e.phone.clone())),
        email,
        gstin,
        state,
        address: cell(&row.address).or_else(|| existing.and_then(|e| e.address.clone())),
        is_active,
    })
}

struct CustomerIndex {
    all: Vec<(i64, CustomerValues)>,
}

impl CustomerIndex {
    fn load(conn: &Connection) -> AppResult<Self> {
        let mut stmt = conn.prepare("SELECT id, name, phone, email, gstin, state, address, is_active FROM customers ORDER BY id").map_err(to_err)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    CustomerValues {
                        name: row.get(1)?,
                        phone: row.get(2)?,
                        email: row.get(3)?,
                        gstin: row.get(4)?,
                        state: row.get(5)?,
                        address: row.get(6)?,
                        is_active: row.get::<_, i64>(7)? == 1,
                    },
                ))
            })
            .map_err(to_err)?;
        Ok(Self { all: rows.collect::<Result<Vec<_>, _>>().map_err(to_err)? })
    }

    /// Match by GSTIN, then phone, then exact name (case-insensitive).
    fn find(&self, row: &CustomerImportRow) -> Option<&(i64, CustomerValues)> {
        if let Some(gstin) = non_empty(row.gstin.clone()).map(|g| g.to_uppercase()) {
            if let Some(found) = self.all.iter().find(|(_, c)| c.gstin.as_deref() == Some(gstin.as_str())) {
                return Some(found);
            }
        }
        let phone = digits_only(row.phone.as_deref().unwrap_or(""));
        if phone.len() >= 10 {
            let tail = &phone[phone.len() - 10..];
            if let Some(found) = self.all.iter().find(|(_, c)| digits_only(c.phone.as_deref().unwrap_or("")).ends_with(tail)) {
                return Some(found);
            }
        }
        let name = row.name.as_deref().unwrap_or("").trim().to_lowercase();
        self.all.iter().find(|(_, c)| !name.is_empty() && c.name.trim().to_lowercase() == name)
    }
}

#[tauri::command(rename_all = "camelCase")]
pub fn import_customers(state: State<DbState>, rows: Vec<CustomerImportRow>, apply: bool) -> AppResult<ImportSummary> {
    let mut conn = lock_conn(&state)?;
    let index = CustomerIndex::load(&conn)?;
    let mut matched: HashMap<i64, usize> = HashMap::new();
    let mut plan: Vec<(ImportRowResult, Option<(Option<i64>, CustomerValues)>)> = Vec::new();

    for row in &rows {
        let display = row.name.clone().unwrap_or_default().trim().to_string();
        let current = index.find(row);
        if let Some((id, _)) = current {
            if let Some(first) = matched.get(id) {
                plan.push((row_error(row.line, &display, format!("Matches the same customer as line {}", first)), None));
                continue;
            }
            matched.insert(*id, row.line);
        }
        match customer_values(row, current.map(|(_, v)| v)) {
            Err(message) => plan.push((row_error(row.line, &display, message), None)),
            Ok(values) => {
                let (action, id, message) = match current {
                    Some((id, old)) if *old == values => ("unchanged", Some(*id), None),
                    Some((id, old)) => ("update", Some(*id), Some(format!("matches existing \"{}\"", old.name))),
                    None => ("create", None, None),
                };
                plan.push((ImportRowResult { line: row.line, name: values.name.clone(), action: action.into(), message }, Some((id, values))));
            }
        }
    }

    if apply {
        let tx = conn.transaction().map_err(to_err)?;
        for (result, values) in &plan {
            let Some((id, v)) = values else { continue };
            match (result.action.as_str(), id) {
                ("create", _) => {
                    tx.execute(
                        "INSERT INTO customers (name, phone, email, gstin, state, address, is_active) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![v.name, v.phone, v.email, v.gstin, v.state, v.address, v.is_active as i64],
                    )
                    .map_err(to_err)?;
                }
                ("update", Some(id)) => {
                    tx.execute(
                        "UPDATE customers SET name=?1, phone=?2, email=?3, gstin=?4, state=?5, address=?6, is_active=?7, updated_at=CURRENT_TIMESTAMP WHERE id=?8",
                        params![v.name, v.phone, v.email, v.gstin, v.state, v.address, v.is_active as i64, id],
                    )
                    .map_err(to_err)?;
                }
                _ => {}
            }
        }
        tx.commit().map_err(to_err)?;
    }
    Ok(summarize(plan.into_iter().map(|(result, _)| result).collect(), apply))
}

/// Used by "Save as product" on the invoice screen: returns the existing product with this name, if any.
pub fn product_id_by_name(conn: &Connection, name: &str) -> AppResult<Option<i64>> {
    conn.query_row("SELECT id FROM products WHERE LOWER(TRIM(name)) = LOWER(TRIM(?1)) LIMIT 1", [name], |row| row.get(0))
        .optional()
        .map_err(to_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_spreadsheet_numbers() {
        assert_eq!(parse_number("₹1,250.50"), Some(1250.5));
        assert_eq!(parse_number("18%"), Some(18.0));
        assert_eq!(parse_number("abc"), None);
    }

    #[test]
    fn validates_product_rows() {
        let row = |price: &str, tax: &str, hsn: &str| ProductImportRow {
            line: 2,
            name: Some("Pen".into()),
            price: Some(price.into()),
            tax_rate: Some(tax.into()),
            hsn_code: Some(hsn.into()),
            ..Default::default()
        };
        let ok = product_values(&row("10", "18", "9608.0"), None).unwrap();
        assert_eq!(ok.hsn_code.as_deref(), Some("9608"));
        assert_eq!(ok.unit, "pcs");
        assert!(product_values(&row("-1", "18", ""), None).is_err());
        assert!(product_values(&row("10", "180", ""), None).is_err());
        assert!(product_values(&row("10", "18", "12"), None).is_err());
    }

    #[test]
    fn empty_cells_keep_existing_values() {
        let existing = ProductValues {
            name: "Pen".into(),
            r#type: "product".into(),
            hsn_code: Some("9608".into()),
            unit: "box".into(),
            price: 50.0,
            tax_rate: 12.0,
            description: Some("Blue".into()),
            is_active: true,
            track_stock: true,
            low_stock_level: Some(5.0),
            stock_qty: 12.0,
            category: Some("Mini 4".into()),
        };
        let row = ProductImportRow { line: 2, name: Some("Pen".into()), price: Some("55".into()), ..Default::default() };
        let merged = product_values(&row, Some(&existing)).unwrap();
        assert_eq!(merged.price, 55.0);
        assert_eq!(merged.unit, "box");
        assert_eq!(merged.tax_rate, 12.0);
        assert_eq!(merged.hsn_code.as_deref(), Some("9608"));
        assert_eq!(merged.category.as_deref(), Some("Mini 4"));
        // Blank stock cells keep the current count and settings.
        assert!(merged.track_stock);
        assert_eq!(merged.stock_qty, 12.0);
        assert_eq!(merged.low_stock_level, Some(5.0));
    }

    #[test]
    fn stock_cells_switch_tracking_on() {
        let row = ProductImportRow { line: 2, name: Some("Pen".into()), stock: Some("1,200".into()), low_stock_level: Some("50".into()), ..Default::default() };
        let v = product_values(&row, None).unwrap();
        assert!(v.track_stock);
        assert_eq!(v.stock_qty, 1200.0);
        assert_eq!(v.low_stock_level, Some(50.0));
        // Services never track stock.
        let service = ProductImportRow { line: 3, name: Some("Fix".into()), r#type: Some("Service".into()), stock: Some("5".into()), ..Default::default() };
        assert!(!product_values(&service, None).unwrap().track_stock);
        let bad = ProductImportRow { line: 4, name: Some("Pen".into()), stock: Some("-3".into()), ..Default::default() };
        assert!(product_values(&bad, None).is_err());
        // An export with Track Stock = No and Stock blank stays untracked.
        let off = ProductImportRow { line: 5, name: Some("Pen".into()), track_stock: Some("No".into()), stock: Some("".into()), ..Default::default() };
        assert!(!product_values(&off, None).unwrap().track_stock);
    }

    #[test]
    fn reads_state_in_several_formats() {
        assert_eq!(state_code("27", STATES).unwrap(), "27");
        assert_eq!(state_code("7", STATES).unwrap(), "07");
        assert_eq!(state_code("27-Maharashtra", STATES).unwrap(), "27");
        assert_eq!(state_code("karnataka", STATES).unwrap(), "29");
        assert!(state_code("Atlantis", STATES).is_err());
    }
}
