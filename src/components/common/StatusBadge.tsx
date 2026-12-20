import type { InvoiceStatus } from "../../types";

const styles: Record<InvoiceStatus | "overdue", string> = {
  paid: "bg-positive/10 text-positive",
  partial: "bg-warning/10 text-warning",
  unpaid: "bg-muted/10 text-muted",
  cancelled: "bg-danger/10 text-danger",
  overdue: "bg-danger/10 text-danger"
};

export function StatusBadge({ status, overdue = false }: { status: InvoiceStatus; overdue?: boolean }) {
  const key = overdue && (status === "unpaid" || status === "partial") ? "overdue" : status;
  return (
    <span className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold capitalize ${styles[key]}`}>
      {key === "overdue" ? `overdue · ${status}` : status}
    </span>
  );
}
