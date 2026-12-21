import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type {
  BackupResult,
  BulkPaymentResult,
  CancelInvoiceInput,
  CreditNote,
  Customer,
  CustomerLedger,
  DashboardSummary,
  DatabaseInfo,
  ExportKind,
  GstReport,
  ImportSummary,
  InvoiceDetail,
  InvoiceInput,
  InvoiceListItem,
  Payment,
  PaymentInput,
  PendingPayment,
  Product,
  ProductInput,
  StockAction,
  StockMovement,
  RestoreResult,
  SalesReport,
  Settings
} from "../types";

type IdInput<T> = { id: number; input: T };
type Filters = Record<string, string | undefined>;

export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  updateSettings: (input: Partial<Settings>) => invoke<Settings>("update_settings", { input }),
  setInvoiceCategory: (category: string) => invoke<void>("set_invoice_category", { category }),
  saveBusinessAsset: (kind: "logo" | "signature", fileName: string, bytes: number[]) =>
    invoke<Settings>("save_business_asset", { kind, fileName, bytes }),
  removeBusinessAsset: (kind: "logo" | "signature") => invoke<Settings>("remove_business_asset", { kind }),
  assetUrl: (path?: string) => (path ? convertFileSrc(path) : ""),

  listCustomers: (query = "") => invoke<Customer[]>("list_customers", { query }),
  getCustomer: (id: number) => invoke<Customer>("get_customer", { id }),
  createCustomer: (input: Partial<Customer>) => invoke<Customer>("create_customer", { input }),
  updateCustomer: ({ id, input }: IdInput<Partial<Customer>>) => invoke<Customer>("update_customer", { id, input }),
  setCustomerActive: (id: number, active: boolean) => invoke<void>("set_customer_active", { id, active }),
  getCustomerLedger: (id: number, filters: Filters = {}) => invoke<CustomerLedger>("get_customer_ledger", { id, filters }),

  listProducts: (query = "") => invoke<Product[]>("list_products", { query }),
  getProduct: (id: number) => invoke<Product>("get_product", { id }),
  createProduct: (input: ProductInput) => invoke<Product>("create_product", { input }),
  updateProduct: ({ id, input }: IdInput<ProductInput>) => invoke<Product>("update_product", { id, input }),
  adjustStock: (input: { productId: number; action: StockAction; quantity: number; movementDate?: string; note?: string }) =>
    invoke<Product>("adjust_stock", { input }),
  listStockMovements: (productId?: number) => invoke<StockMovement[]>("list_stock_movements", { productId }),
  setProductActive: (id: number, active: boolean) => invoke<void>("set_product_active", { id, active }),

  listInvoices: (filters: Filters = {}) => invoke<InvoiceListItem[]>("list_invoices", { filters }),
  getInvoice: (id: number) => invoke<InvoiceDetail>("get_invoice", { id }),
  createInvoice: (input: InvoiceInput) => invoke<InvoiceDetail>("create_invoice", { input }),
  updateInvoice: (id: number, input: InvoiceInput) => invoke<InvoiceDetail>("update_invoice", { id, input }),
  cancelInvoice: (id: number, input: CancelInvoiceInput = {}) => invoke<InvoiceDetail>("cancel_invoice", { id, input }),
  listCreditNotes: (filters: Filters = {}) => invoke<CreditNote[]>("list_credit_notes", { filters }),

  listPayments: (filters: Filters = {}) => invoke<Payment[]>("list_payments", { filters }),
  recordPayment: (input: PaymentInput & { invoiceId: number }) => invoke<InvoiceDetail>("record_payment", { input }),
  recordBulkPayment: (input: PaymentInput & { customerId: number }) => invoke<BulkPaymentResult>("record_bulk_payment", { input }),
  updatePayment: (id: number, input: PaymentInput) => invoke<InvoiceDetail>("update_payment", { id, input }),
  deletePayment: (id: number) => invoke<InvoiceDetail>("delete_payment", { id }),

  getDashboardSummary: () => invoke<DashboardSummary>("get_dashboard_summary"),
  getSalesReport: (filters: Filters) => invoke<SalesReport>("get_sales_report", { filters }),
  getPendingPaymentsReport: () => invoke<PendingPayment[]>("get_pending_payments_report"),
  getGstReport: (filters: Filters) => invoke<GstReport>("get_gst_report", { filters }),

  getDatabaseInfo: () => invoke<DatabaseInfo>("get_database_info"),
  createBackup: (targetFolderPath: string) => invoke<BackupResult>("create_backup", { targetFolderPath }),
  restoreBackup: (sourceFilePath: string) => invoke<RestoreResult>("restore_backup", { sourceFilePath }),
  exportCsv: (kind: ExportKind, targetPath: string) => invoke<number>("export_csv", { kind, targetPath }),
  writeFile: (path: string, bytes: Uint8Array) => invoke<void>("write_file", { path, bytes: Array.from(bytes) }),
  importProducts: (rows: Array<Record<string, string | number>>, apply: boolean) => invoke<ImportSummary>("import_products", { rows, apply }),
  importCustomers: (rows: Array<Record<string, string | number>>, apply: boolean) => invoke<ImportSummary>("import_customers", { rows, apply })
};
