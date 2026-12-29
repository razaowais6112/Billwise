//! End-to-end checks of the Tauri commands against a real (temporary) SQLite file.
//! Inputs are built from JSON, the same way the frontend sends them.

use crate::{data, invoices, masters, payments, reports, run_migrations, settings, DbState};
use rusqlite::Connection;
use serde_json::json;
use std::{path::PathBuf, sync::Mutex};
use tauri::{test::MockRuntime, App, Manager};

fn from<T: serde::de::DeserializeOwned>(value: serde_json::Value) -> T {
    serde_json::from_value(value).expect("valid input JSON")
}

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("billwise-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn app(dir: &PathBuf) -> App<MockRuntime> {
    let app = tauri::test::mock_builder().build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
    let database_path = dir.join("billing.db");
    let conn = Connection::open(&database_path).unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    run_migrations(&conn).unwrap();
    app.manage(DbState { conn: Mutex::new(conn), database_path, app_data_dir: dir.clone() });
    app
}

fn item(name: &str, qty: f64, price: f64, tax: f64, product_id: Option<i64>) -> serde_json::Value {
    json!({ "productId": product_id, "itemName": name, "hsnCode": "8471", "quantity": qty, "unit": "pcs", "unitPrice": price, "discountAmount": 0.0, "taxRate": tax })
}

#[test]
fn full_billing_flow() {
    let dir = temp_dir("flow");
    let app = app(&dir);
    let s = || app.state::<DbState>();

    // An unregistered business can't charge GST.
    let cust_walkin = invoices::create_invoice(s(), from(json!({ "customerName": "Walk-in", "invoiceDate": "2026-12-01", "items": [item("Pen", 2.0, 10.0, 18.0, None)] }))).unwrap();
    assert_eq!(cust_walkin.invoice_type, "invoice");
    assert_eq!(cust_walkin.tax_amount, 0.0);
    assert_eq!(cust_walkin.total_amount, 20.0);

    // Regular registration needs GSTIN and state.
    assert!(settings::update_settings(s(), from(json!({ "gstRegistration": "regular" }))).is_err());
    let saved = settings::update_settings(s(), from(json!({ "gstRegistration": "regular", "businessGstin": "27abcde1234f1z5", "businessState": "27", "upiId": "shop@upi" }))).unwrap();
    assert_eq!(saved.business_gstin.as_deref(), Some("27ABCDE1234F1Z5"));

    // Customer in another state (GSTIN starts with 29 = Karnataka): state is taken from the GSTIN.
    let customer = masters::create_customer(s(), from(json!({ "name": "Acme", "phone": "9876543210", "gstin": "29AAAAA0000A1Z5" }))).unwrap();
    assert_eq!(customer.state.as_deref(), Some("29"));
    let product = masters::create_product(s(), from(json!({ "name": "Laptop", "price": 1000.0, "taxRate": 18.0, "hsnCode": "8471" }))).unwrap();
    assert!(masters::create_product(s(), from(json!({ "name": "Bad", "hsnCode": "12" }))).is_err());

    // Inter-state tax invoice → IGST, due date set.
    let inv = invoices::create_invoice(
        s(),
        from(json!({
            "customerId": customer.id, "customerName": "Acme", "customerGstin": "29AAAAA0000A1Z5", "customerState": "29",
            "invoiceDate": "2026-11-01", "dueDate": "2026-11-15",
            "items": [item("Laptop", 2.0, 1000.0, 18.0, Some(product.id))],
            "initialPayment": { "amount": 500.0, "paymentMode": "upi", "paymentDate": "2026-11-01" }
        })),
    )
    .unwrap();
    assert_eq!(inv.invoice_type, "tax_invoice");
    assert!(inv.is_interstate);
    assert_eq!((inv.igst_amount, inv.cgst_amount), (360.0, 0.0));
    assert_eq!(inv.total_amount, 2360.0);
    assert_eq!(inv.balance_amount, 1860.0);
    assert_eq!(inv.status, "partial");
    assert!(inv.is_overdue, "due date 2026-11-15 is in the past");

    // Overdue filter and dashboard.
    let overdue = invoices::list_invoices(s(), Some(json!({ "status": "overdue" }))).unwrap();
    assert_eq!(overdue.len(), 1);
    let dash = reports::get_dashboard_summary(s()).unwrap();
    assert_eq!(dash.overdue_count, 1);

    // Edit the payment, then edit the invoice (adds a revision).
    let payment_id = inv.payments[0].id;
    let after_edit = payments::update_payment(s(), payment_id, from(json!({ "amount": 600.0, "paymentMode": "cash", "paymentDate": "2026-11-02", "notes": "corrected" }))).unwrap();
    assert_eq!(after_edit.paid_amount, 600.0);
    assert!(invoices::update_invoice(
        s(),
        inv.id,
        from(json!({ "customerId": customer.id, "customerName": "Acme", "customerState": "29", "invoiceDate": "2026-11-01", "items": [item("Mouse", 1.0, 100.0, 18.0, None)] }))
    )
    .is_err(), "new total below amount paid must be refused");
    let edited = invoices::update_invoice(
        s(),
        inv.id,
        from(json!({ "customerId": customer.id, "customerName": "Acme", "customerGstin": "29AAAAA0000A1Z5", "customerState": "29", "invoiceDate": "2026-11-01", "dueDate": "2026-11-15",
                     "items": [item("Laptop", 3.0, 1000.0, 18.0, Some(product.id))] })),
    )
    .unwrap();
    assert_eq!(edited.total_amount, 3540.0);
    assert_eq!(edited.balance_amount, 2940.0);
    assert_eq!(edited.revisions.len(), 1);
    assert!(edited.revisions[0].summary.contains("total"));

    // Second invoice, same state → CGST + SGST, with round off.
    let local = invoices::create_invoice(
        s(),
        from(json!({ "customerId": customer.id, "customerName": "Acme", "customerState": "27", "invoiceDate": "2026-12-02", "items": [item("Cable", 1.0, 99.5, 5.0, None)] })),
    )
    .unwrap();
    assert!(!local.is_interstate);
    assert_eq!((local.cgst_amount, local.sgst_amount), (2.49, 2.49));
    assert_eq!(local.total_amount, 104.0);
    assert_eq!(local.tax_amount, 4.98, "4.975 rounds up");
    assert_eq!(local.round_off, -0.48);

    // One payment across both invoices, oldest first.
    let bulk = payments::record_bulk_payment(s(), from(json!({ "customerId": customer.id, "amount": 3000.0, "paymentMode": "bank_transfer", "paymentDate": "2026-12-03" }))).unwrap();
    assert_eq!(bulk.allocations.len(), 2);
    assert_eq!(bulk.allocations[0].amount, 2940.0);
    assert_eq!(bulk.allocations[1].amount, 60.0);
    assert!(payments::record_bulk_payment(s(), from(json!({ "customerId": customer.id, "amount": 999.0, "paymentMode": "cash", "paymentDate": "2026-12-03" }))).is_err());

    // Cancel the partly paid local invoice, keeping the money as customer credit.
    assert!(invoices::cancel_invoice(s(), local.id, None).is_err(), "paid invoice needs a settlement choice");
    let cancelled = invoices::cancel_invoice(s(), local.id, Some(from(json!({ "settlement": "customer_credit", "reason": "Returned" })))).unwrap();
    assert_eq!(cancelled.status, "cancelled");
    assert_eq!(cancelled.credit_notes.len(), 1);
    assert_eq!(cancelled.credit_notes[0].amount, 60.0);
    assert!(payments::delete_payment(s(), cancelled.payments[0].id).is_err(), "payments on cancelled invoices are locked");
    let acme = masters::get_customer(s(), customer.id).unwrap();
    assert_eq!(acme.available_credit, 60.0);
    assert_eq!(acme.outstanding_balance, 0.0);

    // Use that credit on a new invoice.
    let next = invoices::create_invoice(
        s(),
        from(json!({ "customerId": customer.id, "customerName": "Acme", "customerState": "27", "invoiceDate": "2026-12-04", "items": [item("Bag", 1.0, 200.0, 0.0, None)],
                     "initialPayment": { "amount": 60.0, "paymentMode": "customer_credit", "paymentDate": "2026-12-04" } })),
    )
    .unwrap();
    assert_eq!(next.balance_amount, 140.0);
    assert_eq!(masters::get_customer(s(), customer.id).unwrap().available_credit, 0.0);
    assert!(payments::record_payment(s(), from(json!({ "invoiceId": next.id, "amount": 10.0, "paymentMode": "customer_credit", "paymentDate": "2026-12-04" }))).is_err());

    // Ledger ends at what the customer still owes.
    let ledger = reports::get_customer_ledger(s(), customer.id, None).unwrap();
    assert_eq!(ledger.closing_balance, 140.0);

    // GST report: one inter-state B2B invoice (the cancelled one is excluded).
    let gst = reports::get_gst_report(s(), Some(json!({ "from": "2026-11-01", "to": "2026-12-31" }))).unwrap();
    assert_eq!(gst.igst, 540.0);
    reports::get_sales_report(s(), Some(json!({ "from": "2026-11-01", "to": "2026-12-31" }))).unwrap();
    reports::get_pending_payments_report(s()).unwrap();
    invoices::list_credit_notes(s(), None).unwrap();
    payments::list_payments(s(), Some(json!({ "query": "RCPT" }))).unwrap();

    // CSV export of every table.
    for kind in ["invoices", "invoice_items", "payments", "credit_notes", "customers", "products"] {
        let path = dir.join(format!("{}.csv", kind));
        let rows = data::export_csv(s(), kind.to_string(), path.to_string_lossy().to_string()).unwrap();
        assert!(rows > 0, "{} export is empty", kind);
    }

    // Backup, change data, restore → the change is gone.
    let backup = data::create_backup(s(), dir.to_string_lossy().to_string()).unwrap();
    masters::create_customer(s(), from(json!({ "name": "After backup" }))).unwrap();
    let backup_path = serde_json::to_value(&backup).unwrap()["backupPath"].as_str().unwrap().to_string();
    data::restore_backup(s(), backup_path).unwrap();
    let names: Vec<String> = masters::list_customers(s(), None).unwrap().into_iter().map(|c| c.name).collect();
    assert!(!names.contains(&"After backup".to_string()));
    assert!(settings::get_settings(s()).unwrap().last_backup_at.is_some());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn migrates_an_old_version_database() {
    let dir = temp_dir("old-db");
    let path = dir.join("old.db");
    {
        // Database as the previous app version left it: only migration 001 applied.
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, migration_name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);").unwrap();
        conn.execute_batch(include_str!("../migrations/001_initial_schema.sql")).unwrap();
        conn.execute("INSERT INTO schema_migrations (migration_name) VALUES ('001_initial_schema.sql')", []).unwrap();
        conn.execute("INSERT INTO settings (id, business_gstin, tax_enabled) VALUES (1, '27ABCDE1234F1Z5', 1)", []).unwrap();
        conn.execute("INSERT INTO invoices (invoice_number, customer_name_snapshot, invoice_date, subtotal, tax_amount, total_amount, balance_amount, status) VALUES ('INV-1', 'Old', '2026-01-01', 100, 18, 118, 118, 'unpaid')", []).unwrap();
    }
    let conn = Connection::open(&path).unwrap();
    run_migrations(&conn).unwrap();
    let s = settings::get_settings_from_conn(&conn).unwrap();
    assert_eq!(s.gst_registration, "regular");
    assert_eq!(s.business_state.as_deref(), Some("27"));
    let invoice = invoices::get_invoice_by_id(&conn, 1).unwrap();
    assert_eq!(invoice.invoice_type, "tax_invoice");
    assert_eq!(invoice.taxable_amount, 100.0);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn imports_products_and_customers() {
    use crate::import;
    let dir = temp_dir("import");
    let app = app(&dir);
    let s = || app.state::<DbState>();
    let products = || -> Vec<import::ProductImportRow> {
        from(json!([
            { "line": 2, "name": "Pen", "type": "Product", "hsnCode": "9608", "unit": "pcs", "price": "₹10", "taxRate": "18%" },
            { "line": 3, "name": "Repair", "type": "Service", "hsnCode": "998719", "price": "500", "taxRate": "18" },
            { "line": 4, "name": "Broken", "price": "abc" },
            { "line": 5, "name": "pen", "price": "12" }
        ]))
    };

    // Preview saves nothing.
    let preview = import::import_products(s(), products(), false).unwrap();
    assert_eq!((preview.created, preview.errors, preview.applied), (2, 2, false));
    assert!(preview.results[3].message.as_deref().unwrap().contains("line 2"), "duplicate name in the file");
    assert!(masters::list_products(s(), None).unwrap().is_empty());

    let applied = import::import_products(s(), products(), true).unwrap();
    assert_eq!(applied.created, 2);
    assert_eq!(masters::list_products(s(), None).unwrap().len(), 2);

    // Re-importing the same rows changes nothing; a new price updates the existing product.
    let again = import::import_products(s(), products(), true).unwrap();
    assert_eq!((again.created, again.unchanged), (0, 2));
    let price_change: Vec<import::ProductImportRow> = from(json!([{ "line": 2, "name": "PEN", "price": "15" }]));
    let updated = import::import_products(s(), price_change, true).unwrap();
    assert_eq!(updated.updated, 1);
    let pen = masters::list_products(s(), Some("Pen".into())).unwrap().remove(0);
    assert_eq!((pen.price, pen.tax_rate, pen.hsn_code.as_deref()), (15.0, 18.0, Some("9608")));

    // Creating a product whose name already exists is refused.
    assert!(masters::create_product(s(), from(json!({ "name": " pen " }))).is_err());

    let customers = || -> Vec<import::CustomerImportRow> {
        from(json!([
            { "line": 2, "name": "Acme Traders", "phone": "98765 43210", "gstin": "29aaaaa0000a1z5", "state": "" },
            { "line": 3, "name": "Ravi", "phone": "9123456789", "state": "27-Maharashtra" },
            { "line": 4, "name": "Bad State", "state": "Atlantis" }
        ]))
    };
    let result = import::import_customers(s(), customers(), true).unwrap();
    assert_eq!((result.created, result.errors), (2, 1));
    let acme = masters::list_customers(s(), Some("Acme".into())).unwrap().remove(0);
    assert_eq!(acme.state.as_deref(), Some("29"), "state taken from GSTIN");
    // Matched by phone (+91 prefix) even though the name changed.
    let renamed: Vec<import::CustomerImportRow> = from(json!([{ "line": 2, "name": "Ravi Kumar", "phone": "+91 91234 56789", "email": "ravi@example.com" }]));
    let renamed = import::import_customers(s(), renamed, true).unwrap();
    assert_eq!(renamed.updated, 1);
    assert_eq!(masters::list_customers(s(), None).unwrap().len(), 2);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn stock_follows_invoices() {
    use crate::{import, stock};
    let dir = temp_dir("stock");
    let app = app(&dir);
    let s = || app.state::<DbState>();
    let qty = |id: i64| masters::get_product(s(), id).unwrap().stock_qty;

    // Opening stock on create; services can't track stock.
    let pen = masters::create_product(s(), from(json!({ "name": "Pen", "price": 10.0, "trackStock": true, "openingStock": 50.0, "lowStockLevel": 10.0 }))).unwrap();
    assert!(pen.track_stock);
    assert_eq!(pen.stock_qty, 50.0);
    let service = masters::create_product(s(), from(json!({ "name": "Repair", "type": "service", "trackStock": true, "openingStock": 5.0 }))).unwrap();
    assert!(!service.track_stock);
    assert_eq!(service.stock_qty, 0.0);
    let untracked = masters::create_product(s(), from(json!({ "name": "Gift wrap", "price": 5.0 }))).unwrap();

    // Selling takes stock out; untracked products and free-typed lines don't count.
    let inv = invoices::create_invoice(
        s(),
        from(json!({ "customerName": "Walk-in", "invoiceDate": "2026-12-10", "items": [
            item("Pen", 30.0, 10.0, 0.0, Some(pen.id)), item("Pen", 5.0, 10.0, 0.0, Some(pen.id)),
            item("Gift wrap", 1.0, 5.0, 0.0, Some(untracked.id)), item("Pen", 2.0, 10.0, 0.0, None)
        ] })),
    )
    .unwrap();
    assert_eq!(qty(pen.id), 15.0);
    assert_eq!(qty(untracked.id), 0.0);

    // Overselling is allowed and goes negative.
    let oversell = invoices::create_invoice(s(), from(json!({ "customerName": "B", "invoiceDate": "2026-12-11", "items": [item("Pen", 20.0, 10.0, 0.0, Some(pen.id))] }))).unwrap();
    assert_eq!(qty(pen.id), -5.0);
    let dash = reports::get_dashboard_summary(s()).unwrap();
    assert_eq!(dash.low_stock.len(), 1);

    // Editing adjusts by the difference; cancelling puts it all back.
    invoices::update_invoice(s(), inv.id, from(json!({ "customerName": "Walk-in", "invoiceDate": "2026-12-10", "items": [item("Pen", 10.0, 10.0, 0.0, Some(pen.id))] }))).unwrap();
    assert_eq!(qty(pen.id), 20.0);
    invoices::cancel_invoice(s(), oversell.id, None).unwrap();
    assert_eq!(qty(pen.id), 40.0);

    // Manual stock changes.
    let received: stock::StockAdjustInput = from(json!({ "productId": pen.id, "action": "add", "quantity": 100.0, "note": "Supplier bill 42" }));
    assert_eq!(stock::adjust_stock(s(), received).unwrap().stock_qty, 140.0);
    let damaged: stock::StockAdjustInput = from(json!({ "productId": pen.id, "action": "remove", "quantity": 3.0 }));
    assert_eq!(stock::adjust_stock(s(), damaged).unwrap().stock_qty, 137.0);
    let counted: stock::StockAdjustInput = from(json!({ "productId": pen.id, "action": "count", "quantity": 135.5 }));
    assert_eq!(stock::adjust_stock(s(), counted).unwrap().stock_qty, 135.5);
    let not_tracked: stock::StockAdjustInput = from(json!({ "productId": untracked.id, "action": "add", "quantity": 1.0 }));
    assert!(stock::adjust_stock(s(), not_tracked).is_err());
    assert!(reports::get_dashboard_summary(s()).unwrap().low_stock.is_empty());

    // History explains the count, newest first.
    let history = stock::list_stock_movements(s(), Some(pen.id)).unwrap();
    let kinds: Vec<&str> = history.iter().map(|m| m.kind.as_str()).collect();
    assert_eq!(kinds, vec!["adjustment", "adjustment", "purchase", "sale_cancel", "sale_edit", "sale", "sale", "opening"]);
    assert_eq!(history[0].balance_after, 135.5);
    assert_eq!(history[0].note.as_deref(), Some("Counted 135.5"));
    assert_eq!(history.iter().map(|m| m.quantity).sum::<f64>(), 135.5);
    assert!(history[4].invoice_number.is_some());

    // Turning tracking off keeps the count but stops changes.
    masters::update_product(s(), pen.id, from(json!({ "trackStock": false }))).unwrap();
    invoices::create_invoice(s(), from(json!({ "customerName": "C", "invoiceDate": "2026-12-12", "items": [item("Pen", 1.0, 10.0, 0.0, Some(pen.id))] }))).unwrap();
    assert_eq!(qty(pen.id), 135.5);
    masters::update_product(s(), pen.id, from(json!({ "trackStock": true, "lowStockLevel": 200.0 }))).unwrap();
    assert_eq!(reports::get_dashboard_summary(s()).unwrap().low_stock.len(), 1);

    // CSV import: a recount through the file, then export shows the stock columns.
    let rows: Vec<import::ProductImportRow> = from(json!([{ "line": 2, "name": "pen", "stock": "120" }, { "line": 3, "name": "Ink", "stock": "8", "lowStockLevel": "2" }]));
    let preview = import::import_products(s(), rows, false).unwrap();
    assert_eq!(preview.results[0].message.as_deref(), Some("stock 135.5 → 120"));
    assert_eq!(preview.results[1].message.as_deref(), Some("opening stock 8"));
    let rows: Vec<import::ProductImportRow> = from(json!([{ "line": 2, "name": "pen", "stock": "120" }, { "line": 3, "name": "Ink", "stock": "8", "lowStockLevel": "2" }]));
    import::import_products(s(), rows, true).unwrap();
    assert_eq!(qty(pen.id), 120.0);
    let ink = masters::list_products(s(), Some("Ink".into())).unwrap().remove(0);
    assert_eq!((ink.track_stock, ink.stock_qty, ink.low_stock_level), (true, 8.0, Some(2.0)));
    let csv = dir.join("products.csv");
    data::export_csv(s(), "products".into(), csv.to_string_lossy().into()).unwrap();
    let text = std::fs::read_to_string(&csv).unwrap();
    assert!(text.contains("Track Stock,Stock,Low Stock Level"));
    data::export_csv(s(), "stock_movements".into(), dir.join("moves.csv").to_string_lossy().into()).unwrap();
}

#[test]
fn product_categories_and_tagline() {
    let dir = temp_dir("categories");
    let app = app(&dir);
    let s = || app.state::<DbState>();

    let arm = masters::create_product(s(), from(json!({ "name": "Arm with Motor", "price": 5300.0, "category": " Mini 4 Pro " }))).unwrap();
    assert_eq!(arm.category.as_deref(), Some("Mini 4 Pro"));
    let plain = masters::create_product(s(), from(json!({ "name": "Service Charge", "type": "service" }))).unwrap();
    assert_eq!(plain.category, None);

    // Leaving category out keeps it; an empty string clears it.
    let kept = masters::update_product(s(), arm.id, from(json!({ "price": 5400.0 }))).unwrap();
    assert_eq!(kept.category.as_deref(), Some("Mini 4 Pro"));
    let moved = masters::update_product(s(), arm.id, from(json!({ "category": "Mini 4" }))).unwrap();
    assert_eq!(moved.category.as_deref(), Some("Mini 4"));
    let cleared = masters::update_product(s(), arm.id, from(json!({ "category": "" }))).unwrap();
    assert_eq!(cleared.category, None);

    // Search finds products by category.
    masters::update_product(s(), arm.id, from(json!({ "category": "Mini 4" }))).unwrap();
    let found = masters::list_products(s(), Some("mini 4".into())).unwrap();
    assert_eq!(found.iter().map(|p| p.id).collect::<Vec<_>>(), vec![arm.id]);

    // The invoice form's category is remembered, and cleared with an empty value.
    settings::set_invoice_category(s(), Some("Mini 4".into())).unwrap();
    assert_eq!(settings::get_settings(s()).unwrap().last_invoice_category.as_deref(), Some("Mini 4"));
    settings::set_invoice_category(s(), Some("  ".into())).unwrap();
    assert_eq!(settings::get_settings(s()).unwrap().last_invoice_category, None);

    let saved = settings::update_settings(s(), from(json!({ "businessTagline": " Reliability defined " }))).unwrap();
    assert_eq!(saved.business_tagline.as_deref(), Some("Reliability defined"));
    // Saving other settings keeps the remembered category untouched.
    settings::set_invoice_category(s(), Some("Mini 4".into())).unwrap();
    let after = settings::update_settings(s(), from(json!({ "businessName": "Shop" }))).unwrap();
    assert_eq!(after.last_invoice_category.as_deref(), Some("Mini 4"));
    assert_eq!(after.business_tagline.as_deref(), Some("Reliability defined"));
}

#[test]
fn business_owner_name() {
    let dir = temp_dir("owner-name");
    let app = app(&dir);
    let s = || app.state::<DbState>();

    assert_eq!(settings::get_settings(s()).unwrap().business_owner_name, None);
    let saved = settings::update_settings(s(), from(json!({ "businessOwnerName": "  Asha Verma " }))).unwrap();
    assert_eq!(saved.business_owner_name.as_deref(), Some("Asha Verma"));
    // Saving other settings keeps it.
    let kept = settings::update_settings(s(), from(json!({ "businessName": "Shop" }))).unwrap();
    assert_eq!(kept.business_owner_name.as_deref(), Some("Asha Verma"));
    let cleared = settings::update_settings(s(), from(json!({ "businessOwnerName": "" }))).unwrap();
    assert_eq!(cleared.business_owner_name, None);
}
