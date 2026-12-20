import { AlertTriangle, FilePlus, PackageX, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "../components/common/PageHeader";
import { StatusBadge } from "../components/common/StatusBadge";
import { daysSince, displayDate, errorMessage, money } from "../lib/formatters";
import { qty } from "../lib/stock";
import { api } from "../lib/tauri";
import type { DashboardSummary } from "../types";

export function DashboardPage() {
  const [summary, setSummary] = useState<DashboardSummary>();
  const [error, setError] = useState("");

  async function load() {
    try {
      setError("");
      setSummary(await api.getDashboardSummary());
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const backupAge = daysSince(summary?.lastBackupAt);

  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Today's sales and collections, money owed to you, and recent invoices."
        actions={
          <>
            <button className="btn" onClick={load}><RefreshCw size={16} /> Refresh</button>
            <Link className="btn btn-primary" to="/invoices/new"><FilePlus size={16} /> New Invoice</Link>
          </>
        }
      />
      {error ? <div className="panel mb-4 p-4 text-sm text-danger">{error}</div> : null}
      {summary && backupAge > 7 ? (
        <div className="panel mb-4 flex items-center justify-between gap-3 border-warning p-3 text-sm">
          <span className="flex items-center gap-2 text-warning">
            <AlertTriangle size={16} />
            {summary.lastBackupAt ? `Last backup was ${backupAge} days ago.` : "Your data has never been backed up."} If this computer fails, your billing records are lost.
          </span>
          <Link className="btn shrink-0" to="/backup">{summary.autoBackupEnabled ? "Check backups" : "Set up backups"}</Link>
        </div>
      ) : null}
      {summary?.lowStock.length ? (
        <div className="panel mb-4 flex items-start justify-between gap-3 border-warning p-3 text-sm">
          <span className="flex items-start gap-2 text-warning">
            <PackageX size={16} className="mt-0.5 shrink-0" />
            <span>
              <strong>{summary.lowStock.length} {summary.lowStock.length === 1 ? "item is" : "items are"} low on stock: </strong>
              {summary.lowStock.slice(0, 5).map((item) => `${item.name} (${qty(item.stockQty)} ${item.unit})`).join(", ")}
              {summary.lowStock.length > 5 ? ` and ${summary.lowStock.length - 5} more` : ""}
            </span>
          </span>
          <Link className="btn shrink-0" to="/products?stock=low">View stock</Link>
        </div>
      ) : null}
      <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-6">
        {[
          { label: "Today's sales", value: money(summary?.todaysSales) },
          { label: "Collected today", value: money(summary?.todaysCollection) },
          { label: "This month", value: money(summary?.monthSales) },
          { label: "Pending", value: money(summary?.pendingAmount), to: "/reports?tab=pending" },
          { label: `Overdue (${summary?.overdueCount ?? 0})`, value: money(summary?.overdueAmount), to: "/invoices?status=overdue", danger: (summary?.overdueAmount ?? 0) > 0 },
          { label: "Invoices", value: String(summary?.totalInvoices ?? 0), to: "/invoices" }
        ].map(({ label, value, to, danger }) => {
          const body = (
            <>
              <p className="text-sm text-muted">{label}</p>
              <p className={`mt-2 text-2xl font-bold ${danger ? "text-danger" : ""}`}>{value}</p>
            </>
          );
          return to ? <Link className="panel p-4 hover:border-brand" key={label} to={to}>{body}</Link> : <div className="panel p-4" key={label}>{body}</div>;
        })}
      </div>
      <section className="panel mt-5 overflow-hidden">
        <div className="border-b border-line px-4 py-3">
          <h2 className="font-semibold">Recent invoices</h2>
        </div>
        <table className="table w-full">
          <thead><tr><th>Invoice</th><th>Customer</th><th>Date</th><th>Total</th><th>Balance</th><th>Status</th></tr></thead>
          <tbody>
            {(summary?.recentInvoices ?? []).map((invoice) => (
              <tr key={invoice.id}>
                <td><Link className="font-semibold text-brand" to={`/invoices/${invoice.id}`}>{invoice.invoiceNumber}</Link></td>
                <td>{invoice.customerNameSnapshot}</td>
                <td>{displayDate(invoice.invoiceDate)}</td>
                <td>{money(invoice.totalAmount)}</td>
                <td>{money(invoice.status === "cancelled" ? 0 : invoice.balanceAmount)}</td>
                <td><StatusBadge status={invoice.status} overdue={invoice.isOverdue} /></td>
              </tr>
            ))}
            {!summary?.recentInvoices?.length ? <tr><td colSpan={6} className="text-center text-muted">No invoices yet.</td></tr> : null}
          </tbody>
        </table>
      </section>
    </>
  );
}
