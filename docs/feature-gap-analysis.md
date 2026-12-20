# Billwise — Feature Gap Analysis (user's view)

_Date: 2026-12-20 · Based on a walk through every screen's code (`src/routes/*`) and the Rust backend (`src-tauri/src/main.rs`)._

The question: **if a small Indian shop/service business installs Billwise today, what stops them from running their billing on it full-time?**

The core loop works: set up the business, add customers and products, create an invoice, print it, record payments, see the dashboard and reports, and back up. The gaps are in the places a real user hits during the first week: fixing mistakes, GST compliance, getting the invoice to the customer, and knowing who owes what.

---

## P0: Bugs and broken flows (fix before adding features)

> **Status (2026-12-20): all 10 fixed in the working tree.** Item 7 is resolved by blocking cancellation while payments exist (delete/refund the payments first) and by rejecting payments on cancelled invoices in the backend.

| # | Where | Problem | What the user experiences |
|---|---|---|---|
| 1 | All pages except Dashboard/Settings | Backend errors from `invoke()` are never caught | Clicking **Save Invoice**, **Save Customer** or **Restore** fails silently, with no message. For example, lowering *next invoice number* in Settings makes every new invoice hit the `UNIQUE` constraint, and nothing appears on screen. |
| 2 | `lib/formatters.ts` `money()` | Currency is hard-coded to `INR`. `settings.currency` is never used | Changing currency in Settings does nothing. |
| 3 | Settings: *Enable tax by default* / *default tax rate* | Saved but never read. New invoice rows always start at 0% tax | User sets 18% GST and every invoice still shows 0 tax unless typed per row. |
| 4 | Create Invoice | No customer GSTIN field. Selecting a customer doesn't copy their GSTIN | B2B invoices print without the buyer's GSTIN, so the buyer can't claim input credit. |
| 5 | `today()` | Uses UTC (`toISOString`) | Between 00:00 and 05:30 IST, invoices and payments are dated **yesterday**. |
| 6 | Cancel invoice / delete payment / deactivate | No confirmation dialog | One misclick cancels an invoice or deletes a payment permanently. |
| 7 | Cancel invoice | Payments on a cancelled invoice stay, and still show in Payments | Collected money is attached to a voided bill, with no refund/credit path. |
| 8 | Deactivate customer/product | No way to reactivate | A mistake is permanent unless they create a duplicate record. |
| 9 | Restore backup | Migrations aren't re-run on the restored DB | Restoring a backup taken before the watermark columns existed breaks Settings and the invoice preview. |
| 10 | Reports | Changing the date range doesn't reload. The user must press Refresh | Numbers look wrong for the selected dates. |

## P1: Must-have to use it as the only billing tool

> **Status (2026-12-20): implemented in the working tree.** Covered by migration `002_p1_features.sql` and the end-to-end test `src-tauri/src/flow_tests.rs`. Known limits:
> - Credit notes are created only when a paid invoice is cancelled. There are no partial returns.
> - WhatsApp/email open with the message, but the user attaches the saved PDF by hand. wa.me and mailto links can't attach files.
> - GSTR-1 export covers B2B, B2CL, B2CS and the HSN summary. It does not cover CDNR, exports or nil-rated supplies. Check it against the current offline-tool template.
> - Automatic backup runs at app start, at most once a day, not on close.

### Fixing mistakes
- **Edit invoice** (items, customer, date, notes) while unpaid, with an audit trail. Today the only option is cancel and recreate, which burns an invoice number.
- **Duplicate invoice** to start a new bill from an old one.
- **Edit/delete a payment entry** (date, mode, notes). The payment form has no date picker or notes field and always uses today.
- **Credit note / refund** against a cancelled or returned invoice.

### GST compliance (the app already captures GSTIN, so users will expect these)
- **GST registration setting first**: *Not registered / Composition / Regular*. Every GST feature below switches on or off from it.
  - Not registered: plain "Invoice", with no GSTIN, tax %, HSN or GST reports, and tax entry blocked. Most very small shops will use this mode.
  - Composition: GSTIN shown, no tax on bills, title "Bill of Supply" plus the line "Composition taxable person, not eligible to collect tax on supplies".
  - Regular: "Tax Invoice" with everything below.
  - Fixes the current bug where any line with a tax rate prints "Tax Invoice" even without a business GSTIN.
  - Customer GSTIN stays optional in every mode.
- **HSN/SAC code** on products and invoice lines.
- **CGST + SGST vs IGST split** based on place of supply (business state vs customer state), and **state** fields on business and customer.
- **Amount in words** and **round-off** line on the invoice.
- **Tax summary table** (rate-wise taxable value + tax) on the invoice.
- **GST reports**: outward supplies by rate, B2B vs B2C, exportable for GSTR-1 filing.
- Tax-inclusive pricing option (MRP-style prices).

### Getting the invoice to the customer
- **Real PDF export / Save as PDF** with a file name such as `INV-000123.pdf`. Today it relies on the OS print dialog.
- **Share via WhatsApp / email** (open WhatsApp/mail client with the PDF attached or linked).
- Print size options: **A4 and thermal 58/80 mm** receipts for counter sales.
- Bank details / UPI ID and **UPI QR code** on the invoice for payment.
- Optional signature/stamp image and terms & conditions block.

### Knowing who owes what
- **Due date / payment terms** on invoices, and an **Overdue** status and filter.
- **Customer ledger/statement**: all invoices and payments for one customer, with running balance and a printable statement. `outstandingBalance` already exists in the `Customer` type but is never shown.
- Show outstanding balance in the customer list and when selecting a customer on a new invoice.
- **Record one payment against multiple invoices** (customers often pay a lump sum).
- Click-through from Pending Payments report to the invoice, and a "send reminder" action.

### Data safety
- **Native folder/file picker** for backup and restore instead of typing a path.
- **Automatic backups** (daily, on close, keep last N) and a "last backup" reminder.
- Export data to **CSV/Excel** (invoices, payments, customers, products).

## P2: Makes it pleasant for daily use

- **Search/filter**: date range on invoice list; customer search by GSTIN/email; payment filters by date and customer; pagination beyond the 500-row cap.
- **Keyboard-first invoice entry**: type-ahead product search in the item row, Enter to add a row, Ctrl+S to save. A long product list in a plain `<select>` gets slow at the counter.
- **Quick-add customer/product** from inside the Create Invoice screen. _Product quick-add ("Save as product" on a typed item) and CSV import/export for products and customers are done. Customer quick-add is still open._
- Toasts for success/failure; loading and empty states on every list.
- **Invoice templates/themes** and choice of which columns show.
- **Financial-year numbering** (e.g. `INV/2026-27/0001`, auto-reset on 1 April).
- **Quotations/estimates** that convert to invoices.
- Reports: date-wise sales trend chart, product-wise sales, payment-mode-wise collection (cash vs UPI totals for day close), top customers. Print/export each report.
- Dashboard: overdue amount, today's collection (not just sales), quick links to pending.

## P3: Later / depends on target users

- Recurring invoices (monthly service clients).
- Basic **stock tracking** for `product` type items (qty in/out, low-stock alert).
  - **Done (basic):** per-product "Track stock" with opening stock and a low-stock level; invoices reduce stock, edits adjust by the difference, cancelling puts it back; Stock in / Stock out / Set count with a dated history; dashboard and Products-page low-stock alerts; invoice rows warn when billing more than is in stock (overselling is allowed); Stock / Low Stock Level columns in CSV import and export; stock history CSV on the Backup page.
  - **Not done:** purchase bills and suppliers, input-tax credit, batch/expiry, stock valuation, warehouses.
- Purchase/expense entry for a simple profit view.
- Multiple businesses/firms in one install.
- App lock (PIN/password) and user roles if staff use the PC.
- Optional cloud sync/backup to Google Drive.
- Auto-update via Tauri updater. A release workflow already exists.

---

## Suggested order

1. **P0 bugs 1–6** (small, mostly frontend). They are what a first-time user will notice within minutes.
2. **Edit invoice + payment date/notes + confirmations** (trust).
3. **GST essentials** (HSN, CGST/SGST/IGST, amount in words, customer GSTIN/state).
4. **PDF export + WhatsApp share + UPI QR.**
5. **Customer ledger, due dates/overdue, auto-backup with file picker.**
6. P2 polish, then P3 by user demand.
