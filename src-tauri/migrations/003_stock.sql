-- Basic stock tracking.
-- products.stock_qty is the running count; stock_movements is the history that explains it.
ALTER TABLE products ADD COLUMN track_stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN stock_qty REAL NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN low_stock_level REAL;

CREATE TABLE IF NOT EXISTS stock_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    movement_date TEXT NOT NULL,
    kind TEXT NOT NULL,                -- opening, purchase, adjustment, sale, sale_edit, sale_cancel
    quantity REAL NOT NULL,            -- signed: + adds stock, - removes it
    balance_after REAL NOT NULL,
    invoice_id INTEGER,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(product_id) REFERENCES products(id),
    FOREIGN KEY(invoice_id) REFERENCES invoices(id)
);
CREATE INDEX IF NOT EXISTS idx_stock_movements_product_id ON stock_movements(product_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_invoice_id ON stock_movements(invoice_id);
