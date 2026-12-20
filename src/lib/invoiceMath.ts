import type { GstRegistration, InvoiceItem, InvoiceItemInput } from "../types";

/**
 * Live totals for the invoice form. This mirrors `calculate_totals` in src-tauri/src/invoices.rs;
 * the backend recalculates on save and its numbers are the ones stored.
 */
export interface TaxContext {
  applyTax: boolean;
  inclusive: boolean;
  interstate: boolean;
  roundOff: boolean;
}

/** Round to 2 decimals, half away from zero (same as r2 in src-tauri/src/main.rs). */
export const r2 = (value: number) => (Math.sign(value) * Math.round(Math.abs(value) * 100 + 1e-7)) / 100;

export function calculateItem(item: InvoiceItemInput, ctx: TaxContext) {
  const net = Math.max(item.quantity * item.unitPrice - item.discountAmount, 0);
  const taxRate = ctx.applyTax ? item.taxRate : 0;
  let taxable: number;
  let tax: number;
  if (ctx.inclusive && taxRate > 0) {
    taxable = r2(net / (1 + taxRate / 100));
    tax = r2(net - taxable);
  } else {
    taxable = r2(net);
    tax = r2((net * taxRate) / 100);
  }
  return { taxable, taxRate, tax, lineTotal: r2(taxable + tax) };
}

export function splitTax(tax: number, interstate: boolean) {
  if (interstate) return { cgst: 0, sgst: 0, igst: r2(tax) };
  const cgst = r2(tax / 2);
  return { cgst, sgst: r2(tax - cgst), igst: 0 };
}

export function calculateTotals(items: InvoiceItemInput[], ctx: TaxContext) {
  const t = { subtotal: 0, discount: 0, taxable: 0, tax: 0, cgst: 0, sgst: 0, igst: 0, roundOff: 0, total: 0 };
  for (const item of items) {
    const line = calculateItem(item, ctx);
    const split = splitTax(line.tax, ctx.interstate);
    t.subtotal += item.quantity * item.unitPrice;
    t.discount += item.discountAmount;
    t.taxable += line.taxable;
    t.tax += line.tax;
    t.cgst += split.cgst;
    t.sgst += split.sgst;
    t.igst += split.igst;
  }
  for (const key of ["subtotal", "discount", "taxable", "tax", "cgst", "sgst", "igst"] as const) t[key] = r2(t[key]);
  const exact = r2(t.taxable + t.tax);
  t.total = ctx.roundOff ? Math.round(exact) : exact;
  t.roundOff = r2(t.total - exact);
  return t;
}

export function invoiceTitle(type: string) {
  if (type === "tax_invoice") return "Tax Invoice";
  if (type === "bill_of_supply") return "Bill of Supply";
  return "Invoice";
}

export function registrationAllowsTax(registration: GstRegistration) {
  return registration === "regular";
}

/** Rate-wise tax summary printed under GST invoices. */
export function taxSummaryByRate(items: InvoiceItem[], interstate: boolean) {
  const rows = new Map<number, { rate: number; taxable: number; cgst: number; sgst: number; igst: number; tax: number }>();
  for (const item of items) {
    const key = Math.round(item.taxRate * 100);
    const row = rows.get(key) ?? { rate: item.taxRate, taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0 };
    const split = splitTax(item.taxAmount, interstate);
    row.taxable = r2(row.taxable + item.taxableAmount);
    row.cgst = r2(row.cgst + split.cgst);
    row.sgst = r2(row.sgst + split.sgst);
    row.igst = r2(row.igst + split.igst);
    row.tax = r2(row.tax + item.taxAmount);
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => a.rate - b.rate);
}

const ONES = [
  "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
  "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function twoDigits(n: number) {
  if (n < 20) return ONES[n];
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`;
}

function threeDigits(n: number) {
  const hundred = Math.floor(n / 100);
  const rest = n % 100;
  return [hundred ? `${ONES[hundred]} Hundred` : "", rest ? twoDigits(rest) : ""].filter(Boolean).join(" ");
}

/** Whole number in the Indian system (thousand, lakh, crore). */
export function indianNumberWords(value: number): string {
  let n = Math.floor(Math.abs(value));
  if (n === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (crore) parts.push(`${indianNumberWords(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (n) parts.push(threeDigits(n));
  return parts.join(" ");
}

const CURRENCY_WORDS: Record<string, [string, string]> = {
  INR: ["Rupees", "Paise"],
  USD: ["Dollars", "Cents"],
  EUR: ["Euros", "Cents"],
  GBP: ["Pounds", "Pence"],
  AED: ["Dirhams", "Fils"]
};

export function amountInWords(amount: number, currency = "INR") {
  const [major, minor] = CURRENCY_WORDS[currency] ?? [currency, "Cents"];
  const rounded = r2(Math.abs(amount));
  const whole = Math.floor(rounded);
  const fraction = Math.round((rounded - whole) * 100);
  const words = `${major} ${indianNumberWords(whole)}`;
  return `${words}${fraction ? ` and ${twoDigits(fraction)} ${minor}` : ""} Only`;
}

export function addDays(isoDate: string, days: number) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const date = new Date(y, m - 1, d + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
