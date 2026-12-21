//! Backups, restore, automatic backups, CSV export and saving generated files (PDF/CSV).

use crate::settings::get_settings_from_conn;
use crate::{lock_conn, run_migrations, to_err, AppResult, DbState};
use chrono::{Local, NaiveDateTime};
use rusqlite::{types::ValueRef, Connection, OptionalExtension};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::State;

const AUTO_BACKUP_PREFIX: &str = "billing-autobackup-";
const AUTO_BACKUP_EVERY_HOURS: i64 = 20;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseInfo {
    database_path: String,
    app_data_dir: String,
    exists: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupResult {
    backup_path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    restored: bool,
    safety_backup_path: String,
}

#[tauri::command(rename_all = "camelCase")]
pub fn get_database_info(state: State<DbState>) -> DatabaseInfo {
    DatabaseInfo {
        database_path: state.database_path.display().to_string(),
        app_data_dir: state.app_data_dir.display().to_string(),
        exists: state.database_path.exists(),
    }
}

/// Write a consistent copy of the open database to `target` and record the time.
fn backup_to(conn: &Connection, target: &Path) -> AppResult<()> {
    if target.exists() {
        return Err(format!("{} already exists", target.display()));
    }
    conn.execute("VACUUM INTO ?1", [target.to_string_lossy().to_string()]).map_err(to_err)?;
    conn.execute("UPDATE settings SET last_backup_at=?1 WHERE id=1", [Local::now().format("%Y-%m-%d %H:%M:%S").to_string()])
        .map_err(to_err)?;
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub fn create_backup(state: State<DbState>, target_folder_path: String) -> AppResult<BackupResult> {
    let target_dir = Path::new(target_folder_path.trim());
    if !target_dir.is_dir() {
        return Err("Please choose an existing backup folder".to_string());
    }
    let backup_path = target_dir.join(format!("billing-backup-{}.db", Local::now().format("%Y-%m-%d-%H%M%S")));
    let conn = lock_conn(&state)?;
    backup_to(&conn, &backup_path)?;
    Ok(BackupResult { backup_path: backup_path.display().to_string() })
}

/// Called at startup: back up to the configured folder once a day and keep the newest N automatic copies.
pub fn run_auto_backup_if_due(conn: &Connection) -> AppResult<Option<PathBuf>> {
    let settings = get_settings_from_conn(conn)?;
    if !settings.auto_backup_enabled {
        return Ok(None);
    }
    let folder = match settings.auto_backup_folder {
        Some(folder) if Path::new(&folder).is_dir() => PathBuf::from(folder),
        _ => return Err("Automatic backup folder is missing".to_string()),
    };
    let due = match settings.last_backup_at.as_deref().and_then(|v| NaiveDateTime::parse_from_str(v, "%Y-%m-%d %H:%M:%S").ok()) {
        Some(last) => (Local::now().naive_local() - last).num_hours() >= AUTO_BACKUP_EVERY_HOURS,
        None => true,
    };
    if !due {
        return Ok(None);
    }
    let path = folder.join(format!("{}{}.db", AUTO_BACKUP_PREFIX, Local::now().format("%Y-%m-%d-%H%M%S")));
    backup_to(conn, &path)?;
    prune_auto_backups(&folder, settings.auto_backup_keep.max(1) as usize)?;
    Ok(Some(path))
}

/// Delete the oldest automatic backups beyond `keep`. Manual backups are never touched.
fn prune_auto_backups(folder: &Path, keep: usize) -> AppResult<()> {
    let mut files: Vec<PathBuf> = fs::read_dir(folder)
        .map_err(to_err)?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|path| {
            path.is_file()
                && path.extension().and_then(|e| e.to_str()) == Some("db")
                && path.file_name().and_then(|n| n.to_str()).map(|n| n.starts_with(AUTO_BACKUP_PREFIX)).unwrap_or(false)
        })
        .collect();
    // File names embed the timestamp, so name order is age order.
    files.sort();
    let excess = files.len().saturating_sub(keep);
    for path in files.into_iter().take(excess) {
        fs::remove_file(path).map_err(to_err)?;
    }
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub fn restore_backup(state: State<DbState>, source_file_path: String) -> AppResult<RestoreResult> {
    let source = PathBuf::from(source_file_path.trim());
    validate_backup(&source)?;
    let safety_backup_path = state.app_data_dir.join(format!("billing-safety-backup-{}.db", Local::now().format("%Y-%m-%d-%H%M%S")));
    let mut conn = lock_conn(&state)?;
    // Backup settings describe this computer (folder paths, last run), not the data, so they survive a restore.
    let machine = get_settings_from_conn(&conn)?;
    conn.execute("VACUUM INTO ?1", [safety_backup_path.to_string_lossy().to_string()]).map_err(to_err)?;
    let old_conn = std::mem::replace(&mut *conn, Connection::open_in_memory().map_err(to_err)?);
    drop(old_conn);
    let reopen = |path: &Path| -> AppResult<Connection> {
        let restored = Connection::open(path).map_err(to_err)?;
        restored.execute_batch("PRAGMA foreign_keys = ON;").map_err(to_err)?;
        run_migrations(&restored).map_err(to_err)?;
        restored
            .execute(
                "UPDATE settings SET auto_backup_enabled=?1, auto_backup_folder=?2, auto_backup_keep=?3, last_backup_at=?4 WHERE id=1",
                rusqlite::params![machine.auto_backup_enabled as i64, machine.auto_backup_folder, machine.auto_backup_keep, machine.last_backup_at],
            )
            .map_err(to_err)?;
        Ok(restored)
    };
    let copied = fs::copy(&source, &state.database_path).map_err(to_err).and_then(|_| reopen(&state.database_path));
    match copied {
        Ok(restored) => {
            *conn = restored;
            Ok(RestoreResult { restored: true, safety_backup_path: safety_backup_path.display().to_string() })
        }
        Err(error) => {
            // Put the previous database back so the app keeps working.
            fs::copy(&safety_backup_path, &state.database_path).map_err(to_err)?;
            *conn = reopen(&state.database_path)?;
            Err(format!("Restore failed and your previous data was kept: {}", error))
        }
    }
}

fn validate_backup(path: &Path) -> AppResult<()> {
    if !path.is_file() {
        return Err("Backup file does not exist".to_string());
    }
    let conn = Connection::open(path).map_err(to_err)?;
    for table in ["settings", "customers", "products", "invoices", "invoice_items", "payments"] {
        let exists: Option<String> = conn
            .query_row("SELECT name FROM sqlite_master WHERE type='table' AND name=?1", [table], |row| row.get(0))
            .optional()
            .map_err(|_| "This file is not a Billwise backup".to_string())?;
        if exists.is_none() {
            return Err(format!("Backup is missing required table: {}", table));
        }
    }
    Ok(())
}

fn export_query(kind: &str) -> AppResult<&'static str> {
    Ok(match kind {
        "invoices" => "SELECT invoice_number AS \"Invoice No\", invoice_date AS \"Date\", due_date AS \"Due Date\", invoice_type AS \"Type\", status AS \"Status\",
                customer_name_snapshot AS \"Customer\", customer_phone_snapshot AS \"Phone\", customer_gstin_snapshot AS \"Customer GSTIN\", place_of_supply AS \"Place of Supply\",
                subtotal AS \"Subtotal\", discount_amount AS \"Discount\", taxable_amount AS \"Taxable Value\", cgst_amount AS \"CGST\", sgst_amount AS \"SGST\", igst_amount AS \"IGST\",
                round_off AS \"Round Off\", total_amount AS \"Total\", paid_amount AS \"Paid\", balance_amount AS \"Balance\", notes AS \"Notes\"
             FROM invoices ORDER BY invoice_date, id",
        "invoice_items" => "SELECT i.invoice_number AS \"Invoice No\", i.invoice_date AS \"Date\", it.item_name AS \"Item\", it.hsn_code AS \"HSN/SAC\", it.quantity AS \"Qty\",
                it.unit AS \"Unit\", it.unit_price AS \"Rate\", it.discount_amount AS \"Discount\", it.taxable_amount AS \"Taxable Value\", it.tax_rate AS \"Tax %\",
                it.tax_amount AS \"Tax\", it.line_total AS \"Line Total\"
             FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id ORDER BY i.invoice_date, i.id, it.id",
        "payments" => "SELECT p.payment_date AS \"Date\", i.invoice_number AS \"Invoice No\", i.customer_name_snapshot AS \"Customer\", p.payment_mode AS \"Mode\",
                p.amount AS \"Amount\", p.receipt_ref AS \"Receipt\", p.notes AS \"Notes\"
             FROM payments p JOIN invoices i ON i.id = p.invoice_id ORDER BY p.payment_date, p.id",
        "credit_notes" => "SELECT cn.credit_note_number AS \"Credit Note No\", cn.credit_date AS \"Date\", i.invoice_number AS \"Invoice No\", cn.customer_name_snapshot AS \"Customer\",
                cn.amount AS \"Amount\", cn.settlement AS \"Settlement\", cn.refund_mode AS \"Refund Mode\", cn.reason AS \"Reason\"
             FROM credit_notes cn JOIN invoices i ON i.id = cn.invoice_id ORDER BY cn.credit_date, cn.id",
        "customers" => "SELECT name AS \"Name\", phone AS \"Phone\", email AS \"Email\", address AS \"Address\", gstin AS \"GSTIN\", state AS \"State Code\",
                CASE WHEN is_active = 1 THEN 'Yes' ELSE 'No' END AS \"Active\"
             FROM customers ORDER BY name",
        "products" => "SELECT name AS \"Name\", type AS \"Type\", hsn_code AS \"HSN/SAC\", unit AS \"Unit\", price AS \"Price\", tax_rate AS \"Tax %\", description AS \"Description\", category AS \"Category\",
                CASE WHEN is_active = 1 THEN 'Yes' ELSE 'No' END AS \"Active\",
                CASE WHEN track_stock = 1 THEN 'Yes' ELSE 'No' END AS \"Track Stock\",
                CASE WHEN track_stock = 1 THEN stock_qty END AS \"Stock\", low_stock_level AS \"Low Stock Level\"
             FROM products ORDER BY name",
        "stock_movements" => "SELECT m.movement_date AS \"Date\", p.name AS \"Product\", m.kind AS \"Type\", m.quantity AS \"Change\", m.balance_after AS \"Stock After\",
                i.invoice_number AS \"Invoice No\", m.note AS \"Note\"
             FROM stock_movements m JOIN products p ON p.id = m.product_id LEFT JOIN invoices i ON i.id = m.invoice_id ORDER BY m.id",
        _ => return Err(format!("Unknown export: {}", kind)),
    })
}

pub fn csv_escape(value: &str) -> String {
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn value_to_string(value: ValueRef<'_>) -> String {
    match value {
        ValueRef::Null => String::new(),
        ValueRef::Integer(i) => i.to_string(),
        ValueRef::Real(f) => format!("{}", (f * 100.0).round() / 100.0),
        ValueRef::Text(t) => String::from_utf8_lossy(t).to_string(),
        ValueRef::Blob(_) => String::new(),
    }
}

#[tauri::command(rename_all = "camelCase")]
pub fn export_csv(state: State<DbState>, kind: String, target_path: String) -> AppResult<i64> {
    let conn = lock_conn(&state)?;
    let mut stmt = conn.prepare(export_query(&kind)?).map_err(to_err)?;
    let headers: Vec<String> = stmt.column_names().iter().map(|c| csv_escape(c)).collect();
    let column_count = headers.len();
    // UTF-8 BOM so Excel shows ₹ and non-English names correctly.
    let mut out = String::from("\u{feff}");
    out.push_str(&headers.join(","));
    out.push_str("\r\n");
    let mut rows = stmt.query([]).map_err(to_err)?;
    let mut count = 0;
    while let Some(row) = rows.next().map_err(to_err)? {
        let cells: Vec<String> = (0..column_count).map(|i| row.get_ref(i).map(value_to_string).map(|v| csv_escape(&v)).unwrap_or_default()).collect();
        out.push_str(&cells.join(","));
        out.push_str("\r\n");
        count += 1;
    }
    fs::write(target_path, out).map_err(to_err)?;
    Ok(count)
}

/// Save bytes produced in the UI (PDF, GST CSV) to a path the user picked in a save dialog.
#[tauri::command(rename_all = "camelCase")]
pub fn write_file(path: String, bytes: Vec<u8>) -> AppResult<()> {
    let path = PathBuf::from(path);
    match path.parent() {
        Some(parent) if parent.as_os_str().is_empty() || parent.is_dir() => {}
        _ => return Err("The chosen folder does not exist".to_string()),
    }
    fs::write(&path, bytes).map_err(to_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_csv_values() {
        assert_eq!(csv_escape("plain"), "plain");
        assert_eq!(csv_escape("a,b"), "\"a,b\"");
        assert_eq!(csv_escape("say \"hi\""), "\"say \"\"hi\"\"\"");
    }

    #[test]
    fn prunes_only_old_automatic_backups() {
        let dir = std::env::temp_dir().join(format!("billwise-prune-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        for name in [
            "billing-autobackup-2026-01-01-000000.db",
            "billing-autobackup-2026-01-02-000000.db",
            "billing-autobackup-2026-01-03-000000.db",
            "billing-backup-2025-12-31-000000.db",
        ] {
            fs::write(dir.join(name), b"x").unwrap();
        }
        prune_auto_backups(&dir, 2).unwrap();
        let mut left: Vec<String> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        left.sort();
        assert_eq!(
            left,
            vec!["billing-autobackup-2026-01-02-000000.db", "billing-autobackup-2026-01-03-000000.db", "billing-backup-2025-12-31-000000.db"]
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn migrates_a_fresh_database_twice_without_error() {
        let conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();
        run_migrations(&conn).unwrap();
        let settings = get_settings_from_conn(&conn).unwrap();
        assert_eq!(settings.gst_registration, "unregistered");
        assert!(settings.round_off_enabled);
    }
}
