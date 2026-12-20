//! Dashboard, sales, pending payments, GST (GSTR-1 style) and customer ledger reports.

use crate::invoices::{list_invoices_with_sql, query_credit_notes, split_tax, InvoiceListItem, OVERDUE_SQL};
use crate::masters::{customer_by_id, Customer};
use crate::settings::get_settings_from_conn;
use crate::{lock_conn, r2, to_err, today_local, AppResult, DbState};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::BTreeMap;
use tauri::State;

fn filter(filters: &Option<serde_json::Value>, key: &str, default: &str) -> String {
    filters
        .as_ref()
        .and_then(|v| v.get(key))
        .and_then(|v| v.as_str())
        .filter(|v| !v.is_empty())
        .unwrap_or(default)
        .to_string()
}

fn scalar(conn: &Connection, sql: &str, args: impl rusqlite::Params) -> AppResult<f64> {
    conn.query_row(sql, args, |row| row.get::<_, f64>(0)).map(r2).map_err(to_err)
}

// Money received = real payments (not internal use of customer credit) minus refunds.
const COLLECTED_SQL: &str = "SELECT COALESCE(SUM(amount), 0) FROM payments WHERE payment_mode != 'customer_credit' AND payment_date BETWEEN ?1 AND ?2";
const REFUNDED_SQL: &str = "SELECT COALESCE(SUM(amount), 0) FROM credit_notes WHERE settlement = 'refund' AND credit_date BETWEEN ?1 AND ?2";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSummary {
    pub todays_sales: f64,
    pub todays_collection: f64,
    pub month_sales: f64,
    pub pending_amount: f64,
    pub overdue_amount: f64,
    pub overdue_count: i64,
    pub total_invoices: i64,
    pub recent_invoices: Vec<InvoiceListItem>,
    pub last_backup_at: Option<String>,
    pub auto_backup_enabled: bool,
    pub low_stock: Vec<crate::stock::LowStockItem>,
}

#[tauri::command(rename_all = "camelCase")]
pub fn get_dashboard_summary(state: State<DbState>) -> AppResult<DashboardSummary> {
    let conn = lock_conn(&state)?;
    let today = today_local();
    let month_start = format!("{}-01", &today[..7]);
    let todays_sales = scalar(&conn, "SELECT COALESCE(SUM(total_amount), 0) FROM invoices WHERE status != 'cancelled' AND invoice_date = ?1", [&today])?;
    let month_sales = scalar(&conn, "SELECT COALESCE(SUM(total_amount), 0) FROM invoices WHERE status != 'cancelled' AND invoice_date BETWEEN ?1 AND ?2", params![month_start, today])?;
    let todays_collection = r2(scalar(&conn, COLLECTED_SQL, params![today, today])? - scalar(&conn, REFUNDED_SQL, params![today, today])?);
    let pending_amount = scalar(&conn, "SELECT COALESCE(SUM(balance_amount), 0) FROM invoices WHERE status IN ('unpaid', 'partial')", [])?;
    let overdue_amount = scalar(&conn, &format!("SELECT COALESCE(SUM(balance_amount), 0) FROM invoices WHERE {} = 1", OVERDUE_SQL), [])?;
    let overdue_count: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM invoices WHERE {} = 1", OVERDUE_SQL), [], |row| row.get(0)).map_err(to_err)?;
    let total_invoices: i64 = conn.query_row("SELECT COUNT(*) FROM invoices WHERE status != 'cancelled'", [], |row| row.get(0)).map_err(to_err)?;
    let recent_invoices = list_invoices_with_sql(&conn, "ORDER BY id DESC LIMIT 8")?;
    let settings = get_settings_from_conn(&conn)?;
    Ok(DashboardSummary {
        todays_sales,
        todays_collection,
        month_sales,
        pending_amount,
        overdue_amount,
        overdue_count,
        total_invoices,
        recent_invoices,
        last_backup_at: settings.last_backup_at,
        auto_backup_enabled: settings.auto_backup_enabled,
        low_stock: crate::stock::low_stock_items(&conn)?,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerWiseSales {
    pub customer_name: String,
    pub total_sales: f64,
    pub invoice_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeCollection {
    pub payment_mode: String,
    pub amount: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesReport {
    pub total_sales: f64,
    pub total_tax: f64,
    pub total_paid: f64,
    pub pending_amount: f64,
    pub invoice_count: i64,
    pub collected: f64,
    pub refunded: f64,
    pub collections_by_mode: Vec<ModeCollection>,
    pub customer_wise_sales: Vec<CustomerWiseSales>,
}

#[tauri::command(rename_all = "camelCase")]
pub fn get_sales_report(state: State<DbState>, filters: Option<serde_json::Value>) -> AppResult<SalesReport> {
    let conn = lock_conn(&state)?;
    let from = filter(&filters, "from", "0000-01-01");
    let to = filter(&filters, "to", "9999-12-31");
    let range = "status != 'cancelled' AND invoice_date BETWEEN ?1 AND ?2";
    let total_sales = scalar(&conn, &format!("SELECT COALESCE(SUM(total_amount), 0) FROM invoices WHERE {}", range), params![from, to])?;
    let total_tax = scalar(&conn, &format!("SELECT COALESCE(SUM(tax_amount), 0) FROM invoices WHERE {}", range), params![from, to])?;
    let total_paid = scalar(&conn, &format!("SELECT COALESCE(SUM(paid_amount), 0) FROM invoices WHERE {}", range), params![from, to])?;
    let pending_amount = scalar(&conn, &format!("SELECT COALESCE(SUM(balance_amount), 0) FROM invoices WHERE {}", range), params![from, to])?;
    let invoice_count: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM invoices WHERE {}", range), params![from, to], |row| row.get(0)).map_err(to_err)?;
    let collected = scalar(&conn, COLLECTED_SQL, params![from, to])?;
    let refunded = scalar(&conn, REFUNDED_SQL, params![from, to])?;

    let mut stmt = conn
        .prepare("SELECT payment_mode, SUM(amount) FROM payments WHERE payment_date BETWEEN ?1 AND ?2 GROUP BY payment_mode ORDER BY SUM(amount) DESC")
        .map_err(to_err)?;
    let collections_by_mode = stmt
        .query_map(params![from, to], |row| Ok(ModeCollection { payment_mode: row.get(0)?, amount: r2(row.get(1)?) }))
        .map_err(to_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(to_err)?;

    let mut stmt = conn
        .prepare(&format!("SELECT customer_name_snapshot, SUM(total_amount), COUNT(*) FROM invoices WHERE {} GROUP BY customer_name_snapshot ORDER BY SUM(total_amount) DESC", range))
        .map_err(to_err)?;
    let customer_wise_sales = stmt
        .query_map(params![from, to], |row| Ok(CustomerWiseSales { customer_name: row.get(0)?, total_sales: r2(row.get(1)?), invoice_count: row.get(2)? }))
        .map_err(to_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(to_err)?;

    Ok(SalesReport { total_sales, total_tax, total_paid, pending_amount, invoice_count, collected, refunded, collections_by_mode, customer_wise_sales })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPayment {
    pub invoice_id: i64,
    pub invoice_number: String,
    pub customer_id: Option<i64>,
    pub customer_name: String,
    pub customer_phone: Option<String>,
    pub invoice_date: String,
    pub due_date: Option<String>,
    pub days_overdue: i64,
    pub balance_amount: f64,
}

#[tauri::command(rename_all = "camelCase")]
pub fn get_pending_payments_report(state: State<DbState>) -> AppResult<Vec<PendingPayment>> {
    let conn = lock_conn(&state)?;
    let mut stmt = conn
        .prepare(
            "SELECT i.id, i.invoice_number, i.customer_id, i.customer_name_snapshot, COALESCE(c.phone, i.customer_phone_snapshot), i.invoice_date, i.due_date,
                CASE WHEN i.due_date IS NOT NULL AND i.due_date < date('now', 'localtime') THEN CAST(julianday(date('now', 'localtime')) - julianday(i.due_date) AS INTEGER) ELSE 0 END,
                i.balance_amount
             FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
             WHERE i.status IN ('unpaid', 'partial') AND i.balance_amount > 0
             ORDER BY COALESCE(i.due_date, i.invoice_date) ASC, i.id ASC",
        )
        .map_err(to_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(PendingPayment {
                invoice_id: row.get(0)?,
                invoice_number: row.get(1)?,
                customer_id: row.get(2)?,
                customer_name: row.get(3)?,
                customer_phone: row.get(4)?,
                invoice_date: row.get(5)?,
                due_date: row.get(6)?,
                days_overdue: row.get(7)?,
                balance_amount: row.get(8)?,
            })
        })
        .map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

// ---------- GST ----------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GstInvoiceRate {
    pub invoice_id: i64,
    pub invoice_number: String,
    pub invoice_date: String,
    pub customer_name: String,
    pub customer_gstin: Option<String>,
    pub place_of_supply: Option<String>,
    pub is_interstate: bool,
    pub invoice_value: f64,
    pub tax_rate: f64,
    pub taxable_value: f64,
    pub cgst: f64,
    pub sgst: f64,
    pub igst: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HsnSummary {
    pub hsn_code: String,
    pub description: String,
    pub unit: String,
    pub quantity: f64,
    pub tax_rate: f64,
    pub taxable_value: f64,
    pub cgst: f64,
    pub sgst: f64,
    pub igst: f64,
    pub total_value: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GstReport {
    pub gst_registration: String,
    pub business_state: Option<String>,
    /// One row per invoice per tax rate (the shape GSTR-1 B2B/B2C tables use).
    pub rows: Vec<GstInvoiceRate>,
    pub hsn: Vec<HsnSummary>,
    pub items_missing_hsn: i64,
    pub taxable_value: f64,
    pub cgst: f64,
    pub sgst: f64,
    pub igst: f64,
}

#[tauri::command(rename_all = "camelCase")]
pub fn get_gst_report(state: State<DbState>, filters: Option<serde_json::Value>) -> AppResult<GstReport> {
    let conn = lock_conn(&state)?;
    let from = filter(&filters, "from", "0000-01-01");
    let to = filter(&filters, "to", "9999-12-31");
    let settings = get_settings_from_conn(&conn)?;

    struct Line {
        invoice_id: i64,
        invoice_number: String,
        invoice_date: String,
        customer_name: String,
        customer_gstin: Option<String>,
        place_of_supply: Option<String>,
        is_interstate: bool,
        invoice_value: f64,
        hsn: Option<String>,
        item_name: String,
        unit: String,
        quantity: f64,
        tax_rate: f64,
        taxable: f64,
        tax: f64,
    }
    let mut stmt = conn
        .prepare(
            "SELECT i.id, i.invoice_number, i.invoice_date, i.customer_name_snapshot, i.customer_gstin_snapshot, i.place_of_supply, i.is_interstate, i.total_amount,
                    it.hsn_code, it.item_name, it.unit, it.quantity, it.tax_rate, it.taxable_amount, it.tax_amount
             FROM invoices i JOIN invoice_items it ON it.invoice_id = i.id
             WHERE i.status != 'cancelled' AND i.invoice_type = 'tax_invoice' AND i.invoice_date BETWEEN ?1 AND ?2
             ORDER BY i.invoice_date, i.id, it.id",
        )
        .map_err(to_err)?;
    let lines = stmt
        .query_map(params![from, to], |row| {
            Ok(Line {
                invoice_id: row.get(0)?,
                invoice_number: row.get(1)?,
                invoice_date: row.get(2)?,
                customer_name: row.get(3)?,
                customer_gstin: row.get(4)?,
                place_of_supply: row.get(5)?,
                is_interstate: row.get::<_, i64>(6)? == 1,
                invoice_value: row.get(7)?,
                hsn: row.get(8)?,
                item_name: row.get(9)?,
                unit: row.get(10)?,
                quantity: row.get(11)?,
                tax_rate: row.get(12)?,
                taxable: row.get(13)?,
                tax: row.get(14)?,
            })
        })
        .map_err(to_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(to_err)?;

    // Rates are keyed in hundredths so 2.5% and 18% group exactly.
    let rate_key = |rate: f64| (rate * 100.0).round() as i64;
    let mut by_invoice_rate: BTreeMap<(String, i64, i64), GstInvoiceRate> = BTreeMap::new();
    let mut by_hsn: BTreeMap<(String, String, i64), HsnSummary> = BTreeMap::new();
    let mut items_missing_hsn = 0;
    let (mut taxable_value, mut cgst_total, mut sgst_total, mut igst_total) = (0.0, 0.0, 0.0, 0.0);

    for line in &lines {
        let (cgst, sgst, igst) = split_tax(line.tax, line.is_interstate);
        taxable_value += line.taxable;
        cgst_total += cgst;
        sgst_total += sgst;
        igst_total += igst;

        let entry = by_invoice_rate
            .entry((line.invoice_date.clone(), line.invoice_id, rate_key(line.tax_rate)))
            .or_insert_with(|| GstInvoiceRate {
                invoice_id: line.invoice_id,
                invoice_number: line.invoice_number.clone(),
                invoice_date: line.invoice_date.clone(),
                customer_name: line.customer_name.clone(),
                customer_gstin: line.customer_gstin.clone(),
                place_of_supply: line.place_of_supply.clone(),
                is_interstate: line.is_interstate,
                invoice_value: line.invoice_value,
                tax_rate: line.tax_rate,
                taxable_value: 0.0,
                cgst: 0.0,
                sgst: 0.0,
                igst: 0.0,
            });
        entry.taxable_value = r2(entry.taxable_value + line.taxable);
        entry.cgst = r2(entry.cgst + cgst);
        entry.sgst = r2(entry.sgst + sgst);
        entry.igst = r2(entry.igst + igst);

        let hsn = line.hsn.clone().unwrap_or_default();
        if hsn.is_empty() {
            items_missing_hsn += 1;
        }
        let summary = by_hsn.entry((hsn.clone(), line.unit.clone(), rate_key(line.tax_rate))).or_insert_with(|| HsnSummary {
            hsn_code: hsn,
            description: line.item_name.clone(),
            unit: line.unit.clone(),
            quantity: 0.0,
            tax_rate: line.tax_rate,
            taxable_value: 0.0,
            cgst: 0.0,
            sgst: 0.0,
            igst: 0.0,
            total_value: 0.0,
        });
        summary.quantity += line.quantity;
        summary.taxable_value = r2(summary.taxable_value + line.taxable);
        summary.cgst = r2(summary.cgst + cgst);
        summary.sgst = r2(summary.sgst + sgst);
        summary.igst = r2(summary.igst + igst);
        summary.total_value = r2(summary.total_value + line.taxable + line.tax);
    }

    Ok(GstReport {
        gst_registration: settings.gst_registration,
        business_state: settings.business_state,
        rows: by_invoice_rate.into_values().collect(),
        hsn: by_hsn.into_values().collect(),
        items_missing_hsn,
        taxable_value: r2(taxable_value),
        cgst: r2(cgst_total),
        sgst: r2(sgst_total),
        igst: r2(igst_total),
    })
}

// ---------- Customer ledger ----------

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LedgerEntry {
    pub date: String,
    pub kind: String,
    pub reference: String,
    pub invoice_id: Option<i64>,
    pub description: String,
    pub debit: f64,
    pub credit: f64,
    pub balance: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerLedger {
    pub customer: Customer,
    pub opening_balance: f64,
    pub entries: Vec<LedgerEntry>,
    pub closing_balance: f64,
    pub open_invoices: Vec<InvoiceListItem>,
}

/// Running account for one customer. Balance > 0 means the customer owes the business;
/// balance < 0 means the business holds credit for the customer.
#[tauri::command(rename_all = "camelCase")]
pub fn get_customer_ledger(state: State<DbState>, id: i64, filters: Option<serde_json::Value>) -> AppResult<CustomerLedger> {
    let conn = lock_conn(&state)?;
    let customer = customer_by_id(&conn, id)?;
    let from = filter(&filters, "from", "0000-01-01");
    let to = filter(&filters, "to", "9999-12-31");

    // (date, order, entry) — order keeps invoices before their payments on the same day.
    let mut all: Vec<(String, i64, LedgerEntry)> = Vec::new();
    let entry = |date: &str, kind: &str, reference: &str, invoice_id: Option<i64>, description: String, debit: f64, credit: f64| LedgerEntry {
        date: date.to_string(),
        kind: kind.to_string(),
        reference: reference.to_string(),
        invoice_id,
        description,
        debit: r2(debit),
        credit: r2(credit),
        balance: 0.0,
    };

    let mut stmt = conn
        .prepare("SELECT id, invoice_number, invoice_date, total_amount, status, COALESCE(cancelled_at, invoice_date) FROM invoices WHERE customer_id=?1")
        .map_err(to_err)?;
    let invoices = stmt
        .query_map([id], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, f64>(3)?, row.get::<_, String>(4)?, row.get::<_, String>(5)?)))
        .map_err(to_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(to_err)?;
    for (invoice_id, number, date, total, status, cancelled_at) in invoices {
        all.push((date.clone(), 0, entry(&date, "invoice", &number, Some(invoice_id), "Invoice".into(), total, 0.0)));
        if status == "cancelled" {
            all.push((cancelled_at.clone(), 2, entry(&cancelled_at, "cancellation", &number, Some(invoice_id), "Invoice cancelled".into(), 0.0, total)));
        }
    }

    // Using customer credit only moves money between this customer's invoices, so it is not a ledger line.
    let mut stmt = conn
        .prepare(
            "SELECT p.payment_date, i.invoice_number, i.id, p.amount, p.payment_mode, COALESCE(p.receipt_ref, '') FROM payments p JOIN invoices i ON i.id = p.invoice_id
             WHERE i.customer_id=?1 AND p.payment_mode != 'customer_credit'",
        )
        .map_err(to_err)?;
    let payments = stmt
        .query_map([id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, f64>(3)?, row.get::<_, String>(4)?, row.get::<_, String>(5)?)))
        .map_err(to_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(to_err)?;
    for (date, number, invoice_id, amount, mode, receipt) in payments {
        let description = if receipt.is_empty() { format!("Payment ({})", mode.replace('_', " ")) } else { format!("Payment ({}) · {}", mode.replace('_', " "), receipt) };
        all.push((date.clone(), 1, entry(&date, "payment", &number, Some(invoice_id), description, 0.0, amount)));
    }

    for note in query_credit_notes(&conn, "WHERE cn.customer_id = ?1 AND cn.settlement = 'refund'", params![id])? {
        let description = format!("Refund ({}) against {}", note.refund_mode.clone().unwrap_or_default().replace('_', " "), note.invoice_number);
        all.push((note.credit_date.clone(), 3, entry(&note.credit_date, "refund", &note.credit_note_number, Some(note.invoice_id), description, note.amount, 0.0)));
    }

    all.sort_by(|a, b| (a.0.as_str(), a.1).cmp(&(b.0.as_str(), b.1)));
    let mut opening_balance = 0.0;
    let mut balance = 0.0;
    let mut entries = Vec::new();
    for (date, _, mut e) in all {
        balance = r2(balance + e.debit - e.credit);
        if date.as_str() < from.as_str() {
            opening_balance = balance;
            continue;
        }
        if date.as_str() > to.as_str() {
            continue;
        }
        e.balance = balance;
        entries.push(e);
    }
    let closing_balance = entries.last().map(|e| e.balance).unwrap_or(opening_balance);
    let open_invoices = list_invoices_with_sql(
        &conn,
        &format!("WHERE customer_id = {} AND status IN ('unpaid', 'partial') ORDER BY invoice_date ASC, id ASC", id),
    )?;
    Ok(CustomerLedger { customer, opening_balance, entries, closing_balance, open_invoices })
}
