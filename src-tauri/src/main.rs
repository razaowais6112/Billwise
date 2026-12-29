mod data;
#[cfg(test)]
mod flow_tests;
mod import;
mod invoices;
mod masters;
mod payments;
mod reports;
mod settings;
mod stock;

use rusqlite::{Connection, OptionalExtension};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{Manager, State};

pub type AppResult<T> = Result<T, String>;

pub struct DbState {
    pub conn: Mutex<Connection>,
    pub database_path: PathBuf,
    pub app_data_dir: PathBuf,
}

/// Convert any displayable error into the String error type sent to the frontend.
pub fn to_err<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

pub fn lock_conn<'a>(state: &'a State<'_, DbState>) -> AppResult<std::sync::MutexGuard<'a, Connection>> {
    state.conn.lock().map_err(|_| "Database lock failed".to_string())
}

/// Round money to 2 decimal places, half away from zero.
/// The tiny nudge stops binary floating point turning 4.975 into 4.97.
pub fn r2(value: f64) -> f64 {
    value.signum() * ((value.abs() * 100.0 + 1e-7).round() / 100.0)
}

pub fn today_local() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

#[cfg(test)]
mod rounding_tests {
    #[test]
    fn rounds_half_away_from_zero() {
        assert_eq!(super::r2(4.975), 4.98);
        assert_eq!(super::r2(1.005), 1.01);
        assert_eq!(super::r2(-0.125), -0.13);
        assert_eq!(super::r2(0.0), 0.0);
    }
}

pub fn non_empty(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

const MIGRATIONS: &[(&str, &str)] = &[
    ("001_initial_schema.sql", include_str!("../migrations/001_initial_schema.sql")),
    ("002_p1_features.sql", include_str!("../migrations/002_p1_features.sql")),
    ("003_stock.sql", include_str!("../migrations/003_stock.sql")),
    ("004_categories_and_tagline.sql", include_str!("../migrations/004_categories_and_tagline.sql")),
    ("005_owner_name.sql", include_str!("../migrations/005_owner_name.sql")),
];

pub fn run_migrations(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, migration_name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);")?;
    for (name, sql) in MIGRATIONS {
        let already_applied: Option<i64> = conn
            .query_row("SELECT id FROM schema_migrations WHERE migration_name = ?1", [name], |row| row.get(0))
            .optional()?;
        if already_applied.is_some() {
            continue;
        }
        // Columns added outside numbered migrations in earlier versions.
        if *name != "001_initial_schema.sql" {
            ensure_column(conn, "settings", "watermark_enabled", "INTEGER NOT NULL DEFAULT 0")?;
            ensure_column(conn, "settings", "watermark_type", "TEXT NOT NULL DEFAULT 'business_name'")?;
        }
        conn.execute_batch("BEGIN;")?;
        let applied = conn
            .execute_batch(sql)
            .and_then(|_| conn.execute("INSERT INTO schema_migrations (migration_name) VALUES (?1)", [name]).map(|_| ()));
        match applied {
            Ok(()) => conn.execute_batch("COMMIT;")?,
            Err(error) => {
                let _ = conn.execute_batch("ROLLBACK;");
                return Err(error);
            }
        }
    }
    ensure_column(conn, "settings", "watermark_enabled", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(conn, "settings", "watermark_type", "TEXT NOT NULL DEFAULT 'business_name'")?;
    conn.execute(
        "INSERT OR IGNORE INTO settings (id, business_name, invoice_prefix, next_invoice_number, currency) VALUES (1, 'Billwise', 'INV', 1, 'INR')",
        [],
    )?;
    Ok(())
}

fn ensure_column(conn: &Connection, table: &str, column: &str, definition: &str) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({})", table))?;
    let exists = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == column);
    if !exists {
        conn.execute_batch(&format!("ALTER TABLE {} ADD COLUMN {} {}", table, column, definition))?;
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(&app_data_dir)?;
            let database_path = app_data_dir.join("billing.db");
            let conn = Connection::open(&database_path)?;
            conn.execute_batch("PRAGMA foreign_keys = ON;")?;
            run_migrations(&conn)?;
            // A failed automatic backup must never stop the app from opening.
            if let Err(error) = data::run_auto_backup_if_due(&conn) {
                eprintln!("Automatic backup failed: {}", error);
            }
            app.manage(DbState {
                conn: Mutex::new(conn),
                database_path,
                app_data_dir,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            data::get_database_info,
            data::create_backup,
            data::restore_backup,
            data::export_csv,
            data::write_file,
            import::import_products,
            stock::adjust_stock,
            stock::list_stock_movements,
            import::import_customers,
            settings::get_settings,
            settings::update_settings,
            settings::set_invoice_category,
            settings::save_business_asset,
            settings::remove_business_asset,
            masters::list_customers,
            masters::get_customer,
            masters::create_customer,
            masters::update_customer,
            masters::set_customer_active,
            masters::list_products,
            masters::get_product,
            masters::create_product,
            masters::update_product,
            masters::set_product_active,
            invoices::list_invoices,
            invoices::get_invoice,
            invoices::create_invoice,
            invoices::update_invoice,
            invoices::cancel_invoice,
            invoices::list_credit_notes,
            payments::list_payments,
            payments::record_payment,
            payments::record_bulk_payment,
            payments::update_payment,
            payments::delete_payment,
            reports::get_dashboard_summary,
            reports::get_sales_report,
            reports::get_pending_payments_report,
            reports::get_gst_report,
            reports::get_customer_ledger
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Billwise");
}
