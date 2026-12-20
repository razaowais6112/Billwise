let activeCurrency = "INR";

export function setCurrency(code: string | undefined) {
  const next = (code ?? "").trim().toUpperCase();
  try {
    new Intl.NumberFormat("en-IN", { style: "currency", currency: next });
    activeCurrency = next;
  } catch {
    activeCurrency = "INR";
  }
}

export function money(value: number | undefined, currency = activeCurrency) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    maximumFractionDigits: 2
  }).format(value ?? 0);
}

/** Today's date (YYYY-MM-DD) in the computer's local timezone. */
export function today() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export function statusLabel(value: string) {
  return value.replace("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  return String(error);
}

export const PAYMENT_MODE_LABELS: Record<string, string> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
  other: "Other",
  customer_credit: "Customer credit"
};

/** Modes for money actually received (customer credit is offered separately when available). */
export const RECEIPT_MODES = ["cash", "upi", "card", "bank_transfer", "cheque", "other"] as const;

export function paymentModeLabel(mode?: string) {
  return mode ? PAYMENT_MODE_LABELS[mode] ?? mode : "";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-20" -> "20 Dec 2026" for printed documents. */
export function displayDate(isoDate?: string) {
  if (!isoDate) return "";
  const [y, m, d] = isoDate.slice(0, 10).split("-");
  const month = MONTHS[Number(m) - 1];
  return month ? `${Number(d)} ${month} ${y}` : isoDate;
}

export function daysSince(dateTime?: string) {
  if (!dateTime) return Infinity;
  const then = new Date(dateTime.replace(" ", "T"));
  return Math.floor((Date.now() - then.getTime()) / 86_400_000);
}
