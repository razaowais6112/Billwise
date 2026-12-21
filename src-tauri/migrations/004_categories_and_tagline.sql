-- Product categories (one per product, free text, e.g. "Mini 4"), used to filter the invoice item list.
ALTER TABLE products ADD COLUMN category TEXT;
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);

-- Line shown under the business name on printed invoices.
ALTER TABLE settings ADD COLUMN business_tagline TEXT;
-- Category last picked on the invoice form, so it stays selected for the next invoice.
ALTER TABLE settings ADD COLUMN last_invoice_category TEXT;
