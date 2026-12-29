export type InvoiceStatus = "paid" | "partial" | "unpaid" | "cancelled";
export type InvoiceType = "tax_invoice" | "bill_of_supply" | "invoice";
export type ProductType = "product" | "service";
export type PaymentMode = "cash" | "upi" | "card" | "bank_transfer" | "cheque" | "other" | "customer_credit";
export type WatermarkType = "business_name" | "business_logo";
export type GstRegistration = "unregistered" | "composition" | "regular";
export type PrintSize = "a4" | "thermal80" | "thermal58";
export type CreditSettlement = "refund" | "customer_credit";
export type ExportKind = "invoices" | "invoice_items" | "payments" | "credit_notes" | "customers" | "products" | "stock_movements";

export interface Settings {
  id: number;
  businessName?: string;
  businessPhone?: string;
  businessEmail?: string;
  businessAddress?: string;
  businessGstin?: string;
  businessState?: string;
  gstRegistration: GstRegistration;
  logoPath?: string;
  signaturePath?: string;
  invoicePrefix: string;
  nextInvoiceNumber: number;
  creditNotePrefix: string;
  nextCreditNoteNumber: number;
  currency: string;
  taxEnabled: boolean;
  defaultTaxRate: number;
  pricesIncludeTax: boolean;
  roundOffEnabled: boolean;
  defaultDueDays: number;
  defaultInvoiceNotes?: string;
  invoiceTerms?: string;
  bankDetails?: string;
  upiId?: string;
  printSize: PrintSize;
  watermarkEnabled: boolean;
  watermarkType: WatermarkType;
  autoBackupEnabled: boolean;
  autoBackupFolder?: string;
  autoBackupKeep: number;
  lastBackupAt?: string;
  businessTagline?: string;
  businessOwnerName?: string;
  /** Category last picked on the invoice form. */
  lastInvoiceCategory?: string;
}

export interface Customer {
  id: number;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  gstin?: string;
  state?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  outstandingBalance: number;
  availableCredit: number;
}

export interface Product {
  id: number;
  name: string;
  description?: string;
  type: ProductType;
  unit: string;
  price: number;
  taxRate: number;
  hsnCode?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  trackStock: boolean;
  stockQty: number;
  lowStockLevel?: number;
  category?: string;
}

/** Sent when creating or editing a product. */
export interface ProductInput {
  name?: string;
  description?: string;
  type?: ProductType;
  unit?: string;
  price?: number;
  taxRate?: number;
  hsnCode?: string;
  /** When sent, lowStockLevel is saved too (leaving it out clears it). */
  trackStock?: boolean;
  lowStockLevel?: number;
  /** Create only. */
  openingStock?: number;
  /** Empty string clears it. */
  category?: string;
}

export type StockMovementKind = "opening" | "purchase" | "adjustment" | "sale" | "sale_edit" | "sale_cancel";
export type StockAction = "add" | "remove" | "count";

export interface StockMovement {
  id: number;
  productId: number;
  productName: string;
  movementDate: string;
  kind: StockMovementKind;
  quantity: number;
  balanceAfter: number;
  invoiceId?: number;
  invoiceNumber?: string;
  note?: string;
  createdAt: string;
}

export interface LowStockItem {
  id: number;
  name: string;
  unit: string;
  stockQty: number;
  lowStockLevel?: number;
}

export interface Payment {
  id: number;
  invoiceId: number;
  invoiceNumber?: string;
  customerId?: number;
  customerName?: string;
  amount: number;
  paymentMode: PaymentMode;
  paymentDate: string;
  notes?: string;
  receiptRef?: string;
  invoiceCancelled: boolean;
  createdAt: string;
}

export interface InvoiceItem {
  id: number;
  invoiceId: number;
  productId?: number;
  itemName: string;
  description?: string;
  hsnCode?: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  discountAmount: number;
  taxableAmount: number;
  taxRate: number;
  taxAmount: number;
  lineTotal: number;
}

export interface CreditNote {
  id: number;
  creditNoteNumber: string;
  invoiceId: number;
  invoiceNumber: string;
  customerId?: number;
  customerNameSnapshot: string;
  creditDate: string;
  amount: number;
  settlement: CreditSettlement;
  refundMode?: PaymentMode;
  reason?: string;
}

export interface InvoiceRevision {
  id: number;
  revisedAt: string;
  previousTotal: number;
  newTotal: number;
  summary: string;
}

export interface InvoiceListItem {
  id: number;
  invoiceNumber: string;
  customerId?: number;
  customerNameSnapshot: string;
  invoiceDate: string;
  dueDate?: string;
  totalAmount: number;
  paidAmount: number;
  balanceAmount: number;
  status: InvoiceStatus;
  invoiceType: InvoiceType;
  isOverdue: boolean;
}

export interface InvoiceDetail extends InvoiceListItem {
  customerPhoneSnapshot?: string;
  customerAddressSnapshot?: string;
  customerGstinSnapshot?: string;
  customerStateSnapshot?: string;
  placeOfSupply?: string;
  isInterstate: boolean;
  pricesIncludeTax: boolean;
  subtotal: number;
  discountAmount: number;
  taxableAmount: number;
  taxAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  roundOff: number;
  notes?: string;
  cancelledAt?: string;
  items: InvoiceItem[];
  payments: Payment[];
  creditNotes: CreditNote[];
  revisions: InvoiceRevision[];
}

export interface InvoiceItemInput {
  productId?: number;
  itemName: string;
  description?: string;
  hsnCode?: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  discountAmount: number;
  taxRate: number;
}

export interface InvoiceInput {
  customerId?: number;
  customerName: string;
  customerPhone?: string;
  customerAddress?: string;
  customerGstin?: string;
  customerState?: string;
  placeOfSupply?: string;
  invoiceDate: string;
  dueDate?: string;
  notes?: string;
  items: InvoiceItemInput[];
  initialPayment?: {
    amount: number;
    paymentMode: PaymentMode;
    paymentDate: string;
    notes?: string;
  };
}

export interface CancelInvoiceInput {
  settlement?: CreditSettlement;
  refundMode?: PaymentMode;
  creditDate?: string;
  reason?: string;
}

export interface PaymentInput {
  amount: number;
  paymentMode: PaymentMode;
  paymentDate: string;
  notes?: string;
}

export interface BulkPaymentResult {
  receiptRef: string;
  allocations: Array<{ invoiceId: number; invoiceNumber: string; amount: number }>;
}

export interface DashboardSummary {
  todaysSales: number;
  todaysCollection: number;
  monthSales: number;
  pendingAmount: number;
  overdueAmount: number;
  overdueCount: number;
  totalInvoices: number;
  recentInvoices: InvoiceListItem[];
  lastBackupAt?: string;
  autoBackupEnabled: boolean;
  lowStock: LowStockItem[];
}

export interface SalesReport {
  totalSales: number;
  totalTax: number;
  totalPaid: number;
  pendingAmount: number;
  invoiceCount: number;
  collected: number;
  refunded: number;
  collectionsByMode: Array<{ paymentMode: PaymentMode; amount: number }>;
  customerWiseSales: Array<{ customerName: string; totalSales: number; invoiceCount: number }>;
}

export interface PendingPayment {
  invoiceId: number;
  invoiceNumber: string;
  customerId?: number;
  customerName: string;
  customerPhone?: string;
  invoiceDate: string;
  dueDate?: string;
  daysOverdue: number;
  balanceAmount: number;
}

export interface GstInvoiceRate {
  invoiceId: number;
  invoiceNumber: string;
  invoiceDate: string;
  customerName: string;
  customerGstin?: string;
  placeOfSupply?: string;
  isInterstate: boolean;
  invoiceValue: number;
  taxRate: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
}

export interface HsnSummary {
  hsnCode: string;
  description: string;
  unit: string;
  quantity: number;
  taxRate: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalValue: number;
}

export interface GstReport {
  gstRegistration: GstRegistration;
  businessState?: string;
  rows: GstInvoiceRate[];
  hsn: HsnSummary[];
  itemsMissingHsn: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
}

export interface LedgerEntry {
  date: string;
  kind: "invoice" | "cancellation" | "payment" | "refund";
  reference: string;
  invoiceId?: number;
  description: string;
  debit: number;
  credit: number;
  balance: number;
}

export interface CustomerLedger {
  customer: Customer;
  openingBalance: number;
  entries: LedgerEntry[];
  closingBalance: number;
  openInvoices: InvoiceListItem[];
}

export interface DatabaseInfo {
  databasePath: string;
  appDataDir: string;
  exists: boolean;
}

export interface BackupResult {
  backupPath: string;
}

export interface RestoreResult {
  restored: boolean;
  safetyBackupPath: string;
}

export interface ImportRowResult {
  line: number;
  name: string;
  action: "create" | "update" | "unchanged" | "error";
  message?: string;
}

export interface ImportSummary {
  applied: boolean;
  created: number;
  updated: number;
  unchanged: number;
  errors: number;
  results: ImportRowResult[];
}
