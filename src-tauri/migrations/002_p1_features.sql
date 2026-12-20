-- P1: GST, invoice editing, credit notes, due dates, bulk payments, backups.

ALTER TABLE settings ADD COLUMN gst_registration TEXT NOT NULL DEFAULT 'unregistered';
ALTER TABLE settings ADD COLUMN business_state TEXT;
ALTER TABLE settings ADD COLUMN prices_include_tax INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN round_off_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN default_due_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN bank_details TEXT;
ALTER TABLE settings ADD COLUMN upi_id TEXT;
ALTER TABLE settings ADD COLUMN invoice_terms TEXT;
ALTER TABLE settings ADD COLUMN signature_path TEXT;
ALTER TABLE settings ADD COLUMN print_size TEXT NOT NULL DEFAULT 'a4';
ALTER TABLE settings ADD COLUMN credit_note_prefix TEXT NOT NULL DEFAULT 'CN';
ALTER TABLE settings ADD COLUMN next_credit_note_number INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN auto_backup_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN auto_backup_folder TEXT;
ALTER TABLE settings ADD COLUMN auto_backup_keep INTEGER NOT NULL DEFAULT 10;
ALTER TABLE settings ADD COLUMN last_backup_at TEXT;

-- Businesses that already entered a GSTIN are GST-registered; everyone else starts unregistered.
UPDATE settings
SET gst_registration = CASE WHEN COALESCE(TRIM(business_gstin), '') <> '' THEN 'regular' ELSE 'unregistered' END,
    business_state = CASE WHEN LENGTH(TRIM(COALESCE(business_gstin, ''))) >= 2 THEN SUBSTR(TRIM(business_gstin), 1, 2) ELSE NULL END;

ALTER TABLE customers ADD COLUMN state TEXT;
UPDATE customers SET state = SUBSTR(TRIM(gstin), 1, 2) WHERE LENGTH(TRIM(COALESCE(gstin, ''))) >= 2;

ALTER TABLE products ADD COLUMN hsn_code TEXT;

ALTER TABLE invoices ADD COLUMN due_date TEXT;
ALTER TABLE invoices ADD COLUMN invoice_type TEXT NOT NULL DEFAULT 'invoice';
ALTER TABLE invoices ADD COLUMN place_of_supply TEXT;
ALTER TABLE invoices ADD COLUMN customer_state_snapshot TEXT;
ALTER TABLE invoices ADD COLUMN is_interstate INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN prices_include_tax INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN taxable_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN cgst_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN sgst_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN igst_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN round_off REAL NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN cancelled_at TEXT;
UPDATE invoices
SET taxable_amount = MAX(subtotal - discount_amount, 0),
    invoice_type = CASE WHEN tax_amount > 0 THEN 'tax_invoice' ELSE 'invoice' END,
    cancelled_at = CASE WHEN status = 'cancelled' THEN SUBSTR(updated_at, 1, 10) ELSE NULL END;
CREATE INDEX IF NOT EXISTS idx_invoices_due_date ON invoices(due_date);

ALTER TABLE invoice_items ADD COLUMN hsn_code TEXT;
ALTER TABLE invoice_items ADD COLUMN taxable_amount REAL NOT NULL DEFAULT 0;
UPDATE invoice_items SET taxable_amount = MAX(quantity * unit_price - discount_amount, 0);

ALTER TABLE payments ADD COLUMN receipt_ref TEXT;
ALTER TABLE payments ADD COLUMN updated_at TEXT;

CREATE TABLE IF NOT EXISTS credit_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    credit_note_number TEXT NOT NULL UNIQUE,
    invoice_id INTEGER NOT NULL,
    customer_id INTEGER,
    customer_name_snapshot TEXT NOT NULL,
    credit_date TEXT NOT NULL,
    amount REAL NOT NULL,
    settlement TEXT NOT NULL,          -- 'refund' or 'customer_credit'
    refund_mode TEXT,
    reason TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(invoice_id) REFERENCES invoices(id),
    FOREIGN KEY(customer_id) REFERENCES customers(id)
);
CREATE INDEX IF NOT EXISTS idx_credit_notes_invoice_id ON credit_notes(invoice_id);
CREATE INDEX IF NOT EXISTS idx_credit_notes_customer_id ON credit_notes(customer_id);

CREATE TABLE IF NOT EXISTS invoice_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL,
    revised_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    previous_total REAL NOT NULL,
    new_total REAL NOT NULL,
    summary TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    FOREIGN KEY(invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_invoice_revisions_invoice_id ON invoice_revisions(invoice_id);
