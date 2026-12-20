//! Invoices: GST-aware calculation, create, edit (with revision history), cancel (with credit notes).

use crate::masters::available_credit;
use crate::payments::{invoice_payments, recalculate_invoice_payment, validate_payment_mode, Payment};
use crate::settings::{get_settings_from_conn, Settings};
use crate::{lock_conn, non_empty, r2, to_err, today_local, AppResult, DbState};
use rusqlite::{params, Connection, Transaction};
use serde::{Deserialize, Serialize};
use tauri::State;

pub const OVERDUE_SQL: &str = "CASE WHEN status IN ('unpaid', 'partial') AND due_date IS NOT NULL AND due_date < date('now', 'localtime') THEN 1 ELSE 0 END";
const LIST_COLUMNS: &str = "id, invoice_number, customer_id, customer_name_snapshot, invoice_date, due_date, total_amount, paid_amount, balance_amount, status, invoice_type";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceListItem {
    pub id: i64,
    pub invoice_number: String,
    pub customer_id: Option<i64>,
    pub customer_name_snapshot: String,
    pub invoice_date: String,
    pub due_date: Option<String>,
    pub total_amount: f64,
    pub paid_amount: f64,
    pub balance_amount: f64,
    pub status: String,
    pub invoice_type: String,
    pub is_overdue: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceItem {
    pub id: i64,
    pub invoice_id: i64,
    pub product_id: Option<i64>,
    pub item_name: String,
    pub description: Option<String>,
    pub hsn_code: Option<String>,
    pub quantity: f64,
    pub unit: String,
    pub unit_price: f64,
    pub discount_amount: f64,
    pub taxable_amount: f64,
    pub tax_rate: f64,
    pub tax_amount: f64,
    pub line_total: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreditNote {
    pub id: i64,
    pub credit_note_number: String,
    pub invoice_id: i64,
    pub invoice_number: String,
    pub customer_id: Option<i64>,
    pub customer_name_snapshot: String,
    pub credit_date: String,
    pub amount: f64,
    pub settlement: String,
    pub refund_mode: Option<String>,
    pub reason: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceRevision {
    pub id: i64,
    pub revised_at: String,
    pub previous_total: f64,
    pub new_total: f64,
    pub summary: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceDetail {
    pub id: i64,
    pub invoice_number: String,
    pub invoice_type: String,
    pub customer_id: Option<i64>,
    pub customer_name_snapshot: String,
    pub customer_phone_snapshot: Option<String>,
    pub customer_address_snapshot: Option<String>,
    pub customer_gstin_snapshot: Option<String>,
    pub customer_state_snapshot: Option<String>,
    pub place_of_supply: Option<String>,
    pub is_interstate: bool,
    pub prices_include_tax: bool,
    pub invoice_date: String,
    pub due_date: Option<String>,
    pub subtotal: f64,
    pub discount_amount: f64,
    pub taxable_amount: f64,
    pub tax_amount: f64,
    pub cgst_amount: f64,
    pub sgst_amount: f64,
    pub igst_amount: f64,
    pub round_off: f64,
    pub total_amount: f64,
    pub paid_amount: f64,
    pub balance_amount: f64,
    pub status: String,
    pub is_overdue: bool,
    pub notes: Option<String>,
    pub cancelled_at: Option<String>,
    pub items: Vec<InvoiceItem>,
    pub payments: Vec<Payment>,
    pub credit_notes: Vec<CreditNote>,
    pub revisions: Vec<InvoiceRevision>,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceItemInput {
    pub product_id: Option<i64>,
    pub item_name: String,
    pub description: Option<String>,
    pub hsn_code: Option<String>,
    pub quantity: f64,
    pub unit: String,
    pub unit_price: f64,
    pub discount_amount: f64,
    pub tax_rate: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialPaymentInput {
    pub amount: f64,
    pub payment_mode: String,
    pub payment_date: String,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceInput {
    pub customer_id: Option<i64>,
    pub customer_name: String,
    pub customer_phone: Option<String>,
    pub customer_address: Option<String>,
    pub customer_gstin: Option<String>,
    pub customer_state: Option<String>,
    pub place_of_supply: Option<String>,
    pub invoice_date: String,
    pub due_date: Option<String>,
    pub notes: Option<String>,
    pub items: Vec<InvoiceItemInput>,
    /// Only used when creating an invoice.
    pub initial_payment: Option<InitialPaymentInput>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelInvoiceInput {
    /// Required when the invoice has payments: "refund" or "customer_credit".
    pub settlement: Option<String>,
    pub refund_mode: Option<String>,
    pub credit_date: Option<String>,
    pub reason: Option<String>,
}

// ---------- Calculation ----------

#[derive(Debug, Clone, Copy)]
pub struct TaxContext {
    /// Only GST-registered (regular) businesses may charge tax.
    pub apply_tax: bool,
    /// Unit prices already include tax (MRP-style).
    pub inclusive: bool,
    pub interstate: bool,
    pub round_off: bool,
}

#[derive(Debug, PartialEq)]
pub struct ItemTotals {
    pub taxable: f64,
    pub tax_rate: f64,
    pub tax: f64,
    pub line_total: f64,
}

#[derive(Debug, PartialEq)]
pub struct InvoiceTotals {
    pub subtotal: f64,
    pub discount: f64,
    pub taxable: f64,
    pub tax: f64,
    pub cgst: f64,
    pub sgst: f64,
    pub igst: f64,
    pub round_off: f64,
    pub total: f64,
}

pub fn calculate_item(item: &InvoiceItemInput, ctx: TaxContext) -> ItemTotals {
    let net = (item.quantity * item.unit_price - item.discount_amount).max(0.0);
    let tax_rate = if ctx.apply_tax { item.tax_rate } else { 0.0 };
    let (taxable, tax) = if ctx.inclusive && tax_rate > 0.0 {
        let taxable = r2(net / (1.0 + tax_rate / 100.0));
        (taxable, r2(net - taxable))
    } else {
        (r2(net), r2(net * tax_rate / 100.0))
    };
    ItemTotals { taxable, tax_rate, tax, line_total: r2(taxable + tax) }
}

/// Split one tax amount into (cgst, sgst, igst).
pub fn split_tax(tax: f64, interstate: bool) -> (f64, f64, f64) {
    if interstate {
        (0.0, 0.0, r2(tax))
    } else {
        let cgst = r2(tax / 2.0);
        (cgst, r2(tax - cgst), 0.0)
    }
}

pub fn calculate_totals(items: &[InvoiceItemInput], ctx: TaxContext) -> InvoiceTotals {
    let mut t = InvoiceTotals { subtotal: 0.0, discount: 0.0, taxable: 0.0, tax: 0.0, cgst: 0.0, sgst: 0.0, igst: 0.0, round_off: 0.0, total: 0.0 };
    for item in items {
        let line = calculate_item(item, ctx);
        let (cgst, sgst, igst) = split_tax(line.tax, ctx.interstate);
        t.subtotal += item.quantity * item.unit_price;
        t.discount += item.discount_amount;
        t.taxable += line.taxable;
        t.tax += line.tax;
        t.cgst += cgst;
        t.sgst += sgst;
        t.igst += igst;
    }
    t.subtotal = r2(t.subtotal);
    t.discount = r2(t.discount);
    t.taxable = r2(t.taxable);
    t.tax = r2(t.tax);
    t.cgst = r2(t.cgst);
    t.sgst = r2(t.sgst);
    t.igst = r2(t.igst);
    let exact = r2(t.taxable + t.tax);
    t.total = if ctx.round_off { exact.round() } else { exact };
    t.round_off = r2(t.total - exact);
    t
}

pub fn status_from_amounts(paid: f64, balance: f64) -> &'static str {
    if balance <= 0.005 {
        "paid"
    } else if paid > 0.0 {
        "partial"
    } else {
        "unpaid"
    }
}

pub fn invoice_type_for(registration: &str) -> &'static str {
    match registration {
        "regular" => "tax_invoice",
        "composition" => "bill_of_supply",
        _ => "invoice",
    }
}

pub fn validate_invoice(input: &InvoiceInput) -> AppResult<()> {
    if input.customer_name.trim().is_empty() {
        return Err("Customer name is required".to_string());
    }
    if input.items.is_empty() {
        return Err("At least one invoice item is required".to_string());
    }
    if chrono::NaiveDate::parse_from_str(&input.invoice_date, "%Y-%m-%d").is_err() {
        return Err("Invoice date is invalid".to_string());
    }
    if let Some(due) = non_empty(input.due_date.clone()) {
        if chrono::NaiveDate::parse_from_str(&due, "%Y-%m-%d").is_err() || due < input.invoice_date {
            return Err("Due date must be on or after the invoice date".to_string());
        }
    }
    for item in &input.items {
        let gross = item.quantity * item.unit_price;
        if item.item_name.trim().is_empty()
            || item.quantity <= 0.0
            || item.unit_price < 0.0
            || item.discount_amount < 0.0
            || item.discount_amount > gross + 0.001
            || !(0.0..=100.0).contains(&item.tax_rate)
        {
            return Err(format!("Item \"{}\" has invalid quantity, price, discount or tax", item.item_name.trim()));
        }
    }
    Ok(())
}

/// Everything about an invoice that depends on settings and the customer's state.
struct Prepared {
    invoice_type: &'static str,
    ctx: TaxContext,
    place_of_supply: Option<String>,
    customer_state: Option<String>,
    customer_gstin: Option<String>,
    totals: InvoiceTotals,
}

fn prepare(settings: &Settings, input: &InvoiceInput) -> AppResult<Prepared> {
    let registration = settings.gst_registration.as_str();
    let customer_gstin = non_empty(input.customer_gstin.clone()).map(|g| g.to_uppercase());
    if let Some(g) = &customer_gstin {
        if g.len() != 15 {
            return Err("Customer GSTIN must be 15 characters".to_string());
        }
    }
    let customer_state = non_empty(input.customer_state.clone()).or_else(|| customer_gstin.as_ref().map(|g| g[..2].to_string()));
    let place_of_supply = non_empty(input.place_of_supply.clone())
        .or_else(|| customer_state.clone())
        .or_else(|| settings.business_state.clone());
    if registration == "regular" && settings.business_state.is_none() {
        return Err("Set your business state in Settings before creating GST invoices".to_string());
    }
    let interstate = registration == "regular"
        && matches!((&settings.business_state, &place_of_supply), (Some(home), Some(pos)) if home != pos);
    let ctx = TaxContext {
        apply_tax: registration == "regular",
        inclusive: settings.prices_include_tax,
        interstate,
        round_off: settings.round_off_enabled,
    };
    Ok(Prepared {
        invoice_type: invoice_type_for(registration),
        ctx,
        place_of_supply,
        customer_state,
        customer_gstin,
        totals: calculate_totals(&input.items, ctx),
    })
}

fn insert_items(tx: &Transaction, invoice_id: i64, items: &[InvoiceItemInput], ctx: TaxContext) -> AppResult<()> {
    for item in items {
        let line = calculate_item(item, ctx);
        tx.execute(
            "INSERT INTO invoice_items (invoice_id, product_id, item_name, description, hsn_code, quantity, unit, unit_price, discount_amount, taxable_amount, tax_rate, tax_amount, line_total)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                invoice_id,
                item.product_id,
                item.item_name.trim(),
                non_empty(item.description.clone()),
                non_empty(item.hsn_code.clone()),
                item.quantity,
                item.unit,
                item.unit_price,
                item.discount_amount,
                line.taxable,
                line.tax_rate,
                line.tax,
                line.line_total
            ],
        )
        .map_err(to_err)?;
    }
    Ok(())
}

// ---------- Commands ----------

#[tauri::command(rename_all = "camelCase")]
pub fn create_invoice(state: State<DbState>, input: InvoiceInput) -> AppResult<InvoiceDetail> {
    validate_invoice(&input)?;
    let mut conn = lock_conn(&state)?;
    let settings = get_settings_from_conn(&conn)?;
    let p = prepare(&settings, &input)?;
    let initial_paid = input.initial_payment.as_ref().map(|payment| r2(payment.amount)).unwrap_or(0.0);
    if initial_paid > p.totals.total {
        return Err("Advance payment cannot exceed invoice total".to_string());
    }
    if let Some(payment) = &input.initial_payment {
        if payment.amount > 0.0 {
            validate_payment_mode(&payment.payment_mode)?;
            if payment.payment_mode == "customer_credit" {
                let customer_id = input.customer_id.ok_or("Customer credit can only be used for a saved customer")?;
                if payment.amount > available_credit(&conn, customer_id)? + 0.001 {
                    return Err("Payment is more than the customer's available credit".to_string());
                }
            }
        }
    }

    let tx = conn.transaction().map_err(to_err)?;
    let invoice_number = format!("{}-{:06}", settings.invoice_prefix, settings.next_invoice_number);
    let balance = r2(p.totals.total - initial_paid);
    let status = status_from_amounts(initial_paid, balance);
    let t = &p.totals;
    tx.execute(
        "INSERT INTO invoices (invoice_number, invoice_type, customer_id, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot, customer_gstin_snapshot,
            customer_state_snapshot, place_of_supply, is_interstate, prices_include_tax, invoice_date, due_date, subtotal, discount_amount, taxable_amount, tax_amount,
            cgst_amount, sgst_amount, igst_amount, round_off, total_amount, paid_amount, balance_amount, status, notes)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26)",
        params![
            invoice_number,
            p.invoice_type,
            input.customer_id,
            input.customer_name.trim(),
            non_empty(input.customer_phone.clone()),
            non_empty(input.customer_address.clone()),
            p.customer_gstin,
            p.customer_state,
            p.place_of_supply,
            p.ctx.interstate as i64,
            p.ctx.inclusive as i64,
            input.invoice_date,
            non_empty(input.due_date.clone()),
            t.subtotal,
            t.discount,
            t.taxable,
            t.tax,
            t.cgst,
            t.sgst,
            t.igst,
            t.round_off,
            t.total,
            initial_paid,
            balance,
            status,
            non_empty(input.notes.clone())
        ],
    )
    .map_err(|err| {
        if err.to_string().contains("UNIQUE constraint failed: invoices.invoice_number") {
            format!("Invoice number {} already exists. Set a higher 'next invoice number' in Settings.", invoice_number)
        } else {
            err.to_string()
        }
    })?;
    let invoice_id = tx.last_insert_rowid();
    insert_items(&tx, invoice_id, &input.items, p.ctx)?;
    crate::stock::apply_new_invoice(&tx, invoice_id, &input.invoice_date, input.items.iter().map(|i| (i.product_id, i.quantity)))?;
    if let Some(payment) = &input.initial_payment {
        if payment.amount > 0.0 {
            let notes = non_empty(payment.notes.clone()).or_else(|| Some("Advance payment".to_string()));
            tx.execute(
                "INSERT INTO payments (invoice_id, amount, payment_mode, payment_date, notes) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![invoice_id, r2(payment.amount), payment.payment_mode, payment.payment_date, notes],
            )
            .map_err(to_err)?;
        }
    }
    tx.execute("UPDATE settings SET next_invoice_number = next_invoice_number + 1, updated_at=CURRENT_TIMESTAMP WHERE id=1", []).map_err(to_err)?;
    tx.commit().map_err(to_err)?;
    get_invoice_by_id(&conn, invoice_id)
}

#[tauri::command(rename_all = "camelCase")]
pub fn update_invoice(state: State<DbState>, id: i64, input: InvoiceInput) -> AppResult<InvoiceDetail> {
    validate_invoice(&input)?;
    let mut conn = lock_conn(&state)?;
    let settings = get_settings_from_conn(&conn)?;
    let current = get_invoice_by_id(&conn, id)?;
    if current.status == "cancelled" {
        return Err("A cancelled invoice cannot be edited".to_string());
    }
    let p = prepare(&settings, &input)?;
    if p.totals.total + 0.001 < current.paid_amount {
        return Err(format!(
            "The new total ({:.2}) is less than the amount already paid ({:.2}). Delete or edit a payment first.",
            p.totals.total, current.paid_amount
        ));
    }
    let summary = revision_summary(&current, &input, p.totals.total);
    let snapshot = serde_json::to_string(&current).map_err(to_err)?;

    let tx = conn.transaction().map_err(to_err)?;
    let t = &p.totals;
    tx.execute(
        "UPDATE invoices SET invoice_type=?1, customer_id=?2, customer_name_snapshot=?3, customer_phone_snapshot=?4, customer_address_snapshot=?5, customer_gstin_snapshot=?6,
            customer_state_snapshot=?7, place_of_supply=?8, is_interstate=?9, prices_include_tax=?10, invoice_date=?11, due_date=?12, subtotal=?13, discount_amount=?14,
            taxable_amount=?15, tax_amount=?16, cgst_amount=?17, sgst_amount=?18, igst_amount=?19, round_off=?20, total_amount=?21, notes=?22, updated_at=CURRENT_TIMESTAMP
         WHERE id=?23",
        params![
            p.invoice_type,
            input.customer_id,
            input.customer_name.trim(),
            non_empty(input.customer_phone.clone()),
            non_empty(input.customer_address.clone()),
            p.customer_gstin,
            p.customer_state,
            p.place_of_supply,
            p.ctx.interstate as i64,
            p.ctx.inclusive as i64,
            input.invoice_date,
            non_empty(input.due_date.clone()),
            t.subtotal,
            t.discount,
            t.taxable,
            t.tax,
            t.cgst,
            t.sgst,
            t.igst,
            t.round_off,
            t.total,
            non_empty(input.notes.clone()),
            id
        ],
    )
    .map_err(to_err)?;
    tx.execute("DELETE FROM invoice_items WHERE invoice_id=?1", [id]).map_err(to_err)?;
    insert_items(&tx, id, &input.items, p.ctx)?;
    crate::stock::apply_invoice_edit(
        &tx,
        id,
        current.items.iter().map(|i| (i.product_id, i.quantity)),
        input.items.iter().map(|i| (i.product_id, i.quantity)),
    )?;
    recalculate_invoice_payment(&tx, id)?;
    tx.execute(
        "INSERT INTO invoice_revisions (invoice_id, revised_at, previous_total, new_total, summary, snapshot) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, chrono::Local::now().format("%Y-%m-%d %H:%M").to_string(), current.total_amount, t.total, summary, snapshot],
    )
    .map_err(to_err)?;
    tx.commit().map_err(to_err)?;
    get_invoice_by_id(&conn, id)
}

fn revision_summary(current: &InvoiceDetail, input: &InvoiceInput, new_total: f64) -> String {
    let mut changes = Vec::new();
    if (current.total_amount - new_total).abs() > 0.001 {
        changes.push(format!("total {:.2} → {:.2}", current.total_amount, new_total));
    }
    if current.customer_name_snapshot != input.customer_name.trim() {
        changes.push(format!("customer {} → {}", current.customer_name_snapshot, input.customer_name.trim()));
    }
    if current.invoice_date != input.invoice_date {
        changes.push(format!("date {} → {}", current.invoice_date, input.invoice_date));
    }
    if current.due_date != non_empty(input.due_date.clone()) {
        changes.push("due date changed".to_string());
    }
    if current.items.len() != input.items.len() {
        changes.push(format!("items {} → {}", current.items.len(), input.items.len()));
    } else {
        let changed_items = current
            .items
            .iter()
            .zip(&input.items)
            .filter(|(old, new)| {
                old.item_name != new.item_name.trim()
                    || (old.quantity - new.quantity).abs() > 1e-9
                    || (old.unit_price - new.unit_price).abs() > 1e-9
                    || (old.discount_amount - new.discount_amount).abs() > 1e-9
            })
            .count();
        if changed_items > 0 {
            changes.push(format!("{} item(s) changed", changed_items));
        }
    }
    if current.notes != non_empty(input.notes.clone()) {
        changes.push("notes changed".to_string());
    }
    if changes.is_empty() {
        "Saved with no visible changes".to_string()
    } else {
        changes.join("; ")
    }
}

#[tauri::command(rename_all = "camelCase")]
pub fn cancel_invoice(state: State<DbState>, id: i64, input: Option<CancelInvoiceInput>) -> AppResult<InvoiceDetail> {
    let mut conn = lock_conn(&state)?;
    let invoice = get_invoice_by_id(&conn, id)?;
    if invoice.status == "cancelled" {
        return Err("This invoice is already cancelled".to_string());
    }
    let input = input.unwrap_or(CancelInvoiceInput { settlement: None, refund_mode: None, credit_date: None, reason: None });
    let today = today_local();
    let tx = conn.transaction().map_err(to_err)?;
    if invoice.paid_amount > 0.0 {
        let settlement = input.settlement.as_deref().ok_or("This invoice has payments. Choose whether to refund them or keep them as customer credit.")?;
        let refund_mode = match settlement {
            "refund" => {
                let mode = input.refund_mode.clone().unwrap_or_else(|| "cash".to_string());
                validate_payment_mode(&mode)?;
                if mode == "customer_credit" {
                    return Err("Choose how the money was refunded".to_string());
                }
                Some(mode)
            }
            "customer_credit" => {
                if invoice.customer_id.is_none() {
                    return Err("Credit can only be kept for a saved customer. Refund the walk-in customer instead.".to_string());
                }
                None
            }
            _ => return Err("Settlement must be refund or customer_credit".to_string()),
        };
        let settings = get_settings_from_conn(&tx)?;
        let number = format!("{}-{:06}", settings.credit_note_prefix, settings.next_credit_note_number);
        let credit_date = non_empty(input.credit_date.clone()).unwrap_or_else(|| today.clone());
        tx.execute(
            "INSERT INTO credit_notes (credit_note_number, invoice_id, customer_id, customer_name_snapshot, credit_date, amount, settlement, refund_mode, reason)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![number, id, invoice.customer_id, invoice.customer_name_snapshot, credit_date, invoice.paid_amount, settlement, refund_mode, non_empty(input.reason.clone())],
        )
        .map_err(|err| {
            if err.to_string().contains("UNIQUE") {
                format!("Credit note number {} already exists. Set a higher next credit note number in Settings.", number)
            } else {
                err.to_string()
            }
        })?;
        tx.execute("UPDATE settings SET next_credit_note_number = next_credit_note_number + 1 WHERE id=1", []).map_err(to_err)?;
    }
    crate::stock::apply_invoice_cancel(&tx, id)?;
    tx.execute(
        "UPDATE invoices SET status='cancelled', cancelled_at=?1, notes=CASE WHEN ?2 IS NULL THEN notes ELSE TRIM(COALESCE(notes, '') || char(10) || 'Cancelled: ' || ?2) END, updated_at=CURRENT_TIMESTAMP WHERE id=?3",
        params![today, non_empty(input.reason), id],
    )
    .map_err(to_err)?;
    tx.commit().map_err(to_err)?;
    get_invoice_by_id(&conn, id)
}

#[tauri::command(rename_all = "camelCase")]
pub fn list_invoices(state: State<DbState>, filters: Option<serde_json::Value>) -> AppResult<Vec<InvoiceListItem>> {
    let conn = lock_conn(&state)?;
    let get = |key: &str| filters.as_ref().and_then(|v| v.get(key)).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let like = format!("%{}%", get("query").trim());
    let status = get("status");
    let from = get("from");
    let to = get("to");
    let customer_id = get("customerId");
    let sql = format!(
        "SELECT {}, {} FROM invoices
         WHERE (invoice_number LIKE ?1 OR customer_name_snapshot LIKE ?1 OR COALESCE(customer_gstin_snapshot, '') LIKE ?1)
           AND (?2 = '' OR (?2 = 'overdue' AND {} = 1) OR status = ?2)
           AND (?3 = '' OR invoice_date >= ?3)
           AND (?4 = '' OR invoice_date <= ?4)
           AND (?5 = '' OR customer_id = CAST(?5 AS INTEGER))
         ORDER BY invoice_date DESC, id DESC LIMIT 2000",
        LIST_COLUMNS, OVERDUE_SQL, OVERDUE_SQL
    );
    let mut stmt = conn.prepare(&sql).map_err(to_err)?;
    let rows = stmt.query_map(params![like, status, from, to, customer_id], map_invoice_list_item).map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

pub fn list_invoices_with_sql(conn: &Connection, where_order: &str) -> AppResult<Vec<InvoiceListItem>> {
    let sql = format!("SELECT {}, {} FROM invoices {}", LIST_COLUMNS, OVERDUE_SQL, where_order);
    let mut stmt = conn.prepare(&sql).map_err(to_err)?;
    let rows = stmt.query_map([], map_invoice_list_item).map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

fn map_invoice_list_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<InvoiceListItem> {
    Ok(InvoiceListItem {
        id: row.get(0)?,
        invoice_number: row.get(1)?,
        customer_id: row.get(2)?,
        customer_name_snapshot: row.get(3)?,
        invoice_date: row.get(4)?,
        due_date: row.get(5)?,
        total_amount: row.get(6)?,
        paid_amount: row.get(7)?,
        balance_amount: row.get(8)?,
        status: row.get(9)?,
        invoice_type: row.get(10)?,
        is_overdue: row.get::<_, i64>(11)? == 1,
    })
}

#[tauri::command(rename_all = "camelCase")]
pub fn get_invoice(state: State<DbState>, id: i64) -> AppResult<InvoiceDetail> {
    let conn = lock_conn(&state)?;
    get_invoice_by_id(&conn, id)
}

pub fn get_invoice_by_id(conn: &Connection, id: i64) -> AppResult<InvoiceDetail> {
    let sql = format!(
        "SELECT id, invoice_number, invoice_type, customer_id, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot, customer_gstin_snapshot,
            customer_state_snapshot, place_of_supply, is_interstate, prices_include_tax, invoice_date, due_date, subtotal, discount_amount, taxable_amount, tax_amount,
            cgst_amount, sgst_amount, igst_amount, round_off, total_amount, paid_amount, balance_amount, status, {}, notes, cancelled_at
         FROM invoices WHERE id=?1",
        OVERDUE_SQL
    );
    let mut invoice = conn
        .query_row(&sql, [id], |row| {
            Ok(InvoiceDetail {
                id: row.get(0)?,
                invoice_number: row.get(1)?,
                invoice_type: row.get(2)?,
                customer_id: row.get(3)?,
                customer_name_snapshot: row.get(4)?,
                customer_phone_snapshot: row.get(5)?,
                customer_address_snapshot: row.get(6)?,
                customer_gstin_snapshot: row.get(7)?,
                customer_state_snapshot: row.get(8)?,
                place_of_supply: row.get(9)?,
                is_interstate: row.get::<_, i64>(10)? == 1,
                prices_include_tax: row.get::<_, i64>(11)? == 1,
                invoice_date: row.get(12)?,
                due_date: row.get(13)?,
                subtotal: row.get(14)?,
                discount_amount: row.get(15)?,
                taxable_amount: row.get(16)?,
                tax_amount: row.get(17)?,
                cgst_amount: row.get(18)?,
                sgst_amount: row.get(19)?,
                igst_amount: row.get(20)?,
                round_off: row.get(21)?,
                total_amount: row.get(22)?,
                paid_amount: row.get(23)?,
                balance_amount: row.get(24)?,
                status: row.get(25)?,
                is_overdue: row.get::<_, i64>(26)? == 1,
                notes: row.get(27)?,
                cancelled_at: row.get(28)?,
                items: vec![],
                payments: vec![],
                credit_notes: vec![],
                revisions: vec![],
            })
        })
        .map_err(|err| if err == rusqlite::Error::QueryReturnedNoRows { "Invoice not found".to_string() } else { err.to_string() })?;
    invoice.items = invoice_items(conn, id)?;
    invoice.payments = invoice_payments(conn, id)?;
    invoice.credit_notes = query_credit_notes(conn, "WHERE cn.invoice_id = ?1", params![id])?;
    invoice.revisions = invoice_revisions(conn, id)?;
    Ok(invoice)
}

fn invoice_items(conn: &Connection, invoice_id: i64) -> AppResult<Vec<InvoiceItem>> {
    let mut stmt = conn
        .prepare("SELECT id, invoice_id, product_id, item_name, description, hsn_code, quantity, unit, unit_price, discount_amount, taxable_amount, tax_rate, tax_amount, line_total FROM invoice_items WHERE invoice_id=?1 ORDER BY id")
        .map_err(to_err)?;
    let rows = stmt
        .query_map([invoice_id], |row| {
            Ok(InvoiceItem {
                id: row.get(0)?,
                invoice_id: row.get(1)?,
                product_id: row.get(2)?,
                item_name: row.get(3)?,
                description: row.get(4)?,
                hsn_code: row.get(5)?,
                quantity: row.get(6)?,
                unit: row.get(7)?,
                unit_price: row.get(8)?,
                discount_amount: row.get(9)?,
                taxable_amount: row.get(10)?,
                tax_rate: row.get(11)?,
                tax_amount: row.get(12)?,
                line_total: row.get(13)?,
            })
        })
        .map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

fn invoice_revisions(conn: &Connection, invoice_id: i64) -> AppResult<Vec<InvoiceRevision>> {
    let mut stmt = conn
        .prepare("SELECT id, revised_at, previous_total, new_total, summary FROM invoice_revisions WHERE invoice_id=?1 ORDER BY id DESC")
        .map_err(to_err)?;
    let rows = stmt
        .query_map([invoice_id], |row| {
            Ok(InvoiceRevision { id: row.get(0)?, revised_at: row.get(1)?, previous_total: row.get(2)?, new_total: row.get(3)?, summary: row.get(4)? })
        })
        .map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

pub fn query_credit_notes(conn: &Connection, where_order: &str, args: impl rusqlite::Params) -> AppResult<Vec<CreditNote>> {
    let sql = format!(
        "SELECT cn.id, cn.credit_note_number, cn.invoice_id, i.invoice_number, cn.customer_id, cn.customer_name_snapshot, cn.credit_date, cn.amount, cn.settlement, cn.refund_mode, cn.reason
         FROM credit_notes cn JOIN invoices i ON i.id = cn.invoice_id {}",
        where_order
    );
    let mut stmt = conn.prepare(&sql).map_err(to_err)?;
    let rows = stmt
        .query_map(args, |row| {
            Ok(CreditNote {
                id: row.get(0)?,
                credit_note_number: row.get(1)?,
                invoice_id: row.get(2)?,
                invoice_number: row.get(3)?,
                customer_id: row.get(4)?,
                customer_name_snapshot: row.get(5)?,
                credit_date: row.get(6)?,
                amount: row.get(7)?,
                settlement: row.get(8)?,
                refund_mode: row.get(9)?,
                reason: row.get(10)?,
            })
        })
        .map_err(to_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_err)
}

#[tauri::command(rename_all = "camelCase")]
pub fn list_credit_notes(state: State<DbState>, filters: Option<serde_json::Value>) -> AppResult<Vec<CreditNote>> {
    let conn = lock_conn(&state)?;
    let get = |key: &str| filters.as_ref().and_then(|v| v.get(key)).and_then(|v| v.as_str()).unwrap_or("").to_string();
    query_credit_notes(
        &conn,
        "WHERE (?1 = '' OR cn.credit_date >= ?1) AND (?2 = '' OR cn.credit_date <= ?2) ORDER BY cn.credit_date DESC, cn.id DESC LIMIT 2000",
        params![get("from"), get("to")],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(quantity: f64, unit_price: f64, discount_amount: f64, tax_rate: f64) -> InvoiceItemInput {
        InvoiceItemInput {
            product_id: None,
            item_name: "Test item".to_string(),
            description: None,
            hsn_code: None,
            quantity,
            unit: "pcs".to_string(),
            unit_price,
            discount_amount,
            tax_rate,
        }
    }

    fn ctx(apply_tax: bool, inclusive: bool, interstate: bool, round_off: bool) -> TaxContext {
        TaxContext { apply_tax, inclusive, interstate, round_off }
    }

    #[test]
    fn calculates_exclusive_intrastate_totals() {
        let t = calculate_totals(&[item(2.0, 100.0, 20.0, 10.0), item(1.0, 50.0, 0.0, 0.0)], ctx(true, false, false, false));
        assert_eq!(t.subtotal, 250.0);
        assert_eq!(t.discount, 20.0);
        assert_eq!(t.taxable, 230.0);
        assert_eq!(t.tax, 18.0);
        assert_eq!((t.cgst, t.sgst, t.igst), (9.0, 9.0, 0.0));
        assert_eq!(t.total, 248.0);
        assert_eq!(t.round_off, 0.0);
    }

    #[test]
    fn interstate_uses_igst() {
        let t = calculate_totals(&[item(1.0, 1000.0, 0.0, 18.0)], ctx(true, false, true, false));
        assert_eq!((t.cgst, t.sgst, t.igst), (0.0, 0.0, 180.0));
        assert_eq!(t.total, 1180.0);
    }

    #[test]
    fn inclusive_prices_back_out_tax() {
        let t = calculate_totals(&[item(1.0, 118.0, 0.0, 18.0)], ctx(true, true, false, false));
        assert_eq!(t.taxable, 100.0);
        assert_eq!(t.tax, 18.0);
        assert_eq!(t.total, 118.0);
    }

    #[test]
    fn unregistered_business_charges_no_tax() {
        let t = calculate_totals(&[item(1.0, 100.0, 0.0, 18.0)], ctx(false, false, false, false));
        assert_eq!(t.tax, 0.0);
        assert_eq!(t.total, 100.0);
        assert_eq!(calculate_item(&item(1.0, 100.0, 0.0, 18.0), ctx(false, false, false, false)).tax_rate, 0.0);
    }

    #[test]
    fn rounds_off_to_whole_rupee() {
        let t = calculate_totals(&[item(1.0, 99.6, 0.0, 0.0)], ctx(false, false, false, true));
        assert_eq!(t.total, 100.0);
        assert_eq!(t.round_off, 0.4);
        let t = calculate_totals(&[item(1.0, 99.4, 0.0, 0.0)], ctx(false, false, false, true));
        assert_eq!(t.total, 99.0);
        assert_eq!(t.round_off, -0.4);
    }

    #[test]
    fn odd_tax_splits_without_losing_paise() {
        let (cgst, sgst, igst) = split_tax(0.05, false);
        assert_eq!(cgst + sgst, 0.05);
        assert_eq!(igst, 0.0);
    }

    #[test]
    fn calculates_invoice_status() {
        assert_eq!(status_from_amounts(0.0, 100.0), "unpaid");
        assert_eq!(status_from_amounts(25.0, 75.0), "partial");
        assert_eq!(status_from_amounts(100.0, 0.0), "paid");
    }

    #[test]
    fn rejects_invalid_invoice_items() {
        let mut input = InvoiceInput {
            customer_id: None,
            customer_name: "Customer".to_string(),
            customer_phone: None,
            customer_address: None,
            customer_gstin: None,
            customer_state: None,
            place_of_supply: None,
            invoice_date: "2026-05-23".to_string(),
            due_date: None,
            notes: None,
            items: vec![item(0.0, 100.0, 0.0, 0.0)],
            initial_payment: None,
        };
        assert!(validate_invoice(&input).is_err());
        input.items = vec![item(1.0, 100.0, 150.0, 0.0)];
        assert!(validate_invoice(&input).is_err(), "discount larger than line value");
        input.items = vec![item(1.0, 100.0, 0.0, 0.0)];
        input.due_date = Some("2026-05-01".to_string());
        assert!(validate_invoice(&input).is_err(), "due date before invoice date");
        input.due_date = Some("2026-06-01".to_string());
        assert!(validate_invoice(&input).is_ok());
    }

    #[test]
    fn invoice_type_follows_registration() {
        assert_eq!(invoice_type_for("regular"), "tax_invoice");
        assert_eq!(invoice_type_for("composition"), "bill_of_supply");
        assert_eq!(invoice_type_for("unregistered"), "invoice");
    }
}
