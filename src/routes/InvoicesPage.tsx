import { Plus, Printer, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { PageHeader } from "../components/common/PageHeader";
import { StatusBadge } from "../components/common/StatusBadge";
import { InvoiceForm } from "../components/invoice/InvoiceForm";
import { displayDate, errorMessage, money } from "../lib/formatters";
import { api } from "../lib/tauri";
import type { InvoiceDetail, InvoiceListItem } from "../types";

export function InvoicesPage({ mode = "list" }: { mode?: "list" | "create" | "edit" }) {
  if (mode === "create") return <CreateInvoicePage />;
  if (mode === "edit") return <EditInvoicePage />;
  return <InvoiceListPage />;
}

function InvoiceListPage() {
  const [searchParams] = useSearchParams();
  const [invoices, setInvoices] = useState<InvoiceListItem[]>([]);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState(searchParams.get("status") ?? "");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  async function load() {
    setInvoices(await api.listInvoices({ query, status, from, to }));
  }

  useEffect(() => {
    void load();
    // Filters other than the search box apply immediately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, from, to]);

  const totals = invoices
    .filter((invoice) => invoice.status !== "cancelled")
    .reduce((sum, invoice) => ({ total: sum.total + invoice.totalAmount, balance: sum.balance + invoice.balanceAmount }), { total: 0, balance: 0 });

  return (
    <>
      <PageHeader
        title="Invoices"
        description="Search, filter by date or status, and open an invoice to print, share, edit or take payment."
        actions={
          <>
            <button className="btn" onClick={load}><RefreshCw size={16} /> Refresh</button>
            <Link className="btn btn-primary" to="/invoices/new"><Plus size={16} /> New Invoice</Link>
          </>
        }
      />
      <section className="panel overflow-hidden">
        <form
          className="grid gap-2 border-b border-line p-3 md:grid-cols-[1fr_170px_150px_150px_auto]"
          onSubmit={(event) => {
            event.preventDefault();
            void load();
          }}
        >
          <input className="field" placeholder="Search invoice no, customer or GSTIN" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select className="field" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option value="overdue">Overdue</option>
            <option value="unpaid">Unpaid</option>
            <option value="partial">Partial</option>
            <option value="paid">Paid</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <input className="field" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" title="From date" />
          <input className="field" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" title="To date" />
          <button className="btn" type="submit">Search</button>
        </form>
        <table className="table w-full">
          <thead><tr><th>Invoice</th><th>Customer</th><th>Date</th><th>Due</th><th>Total</th><th>Balance</th><th>Status</th><th /></tr></thead>
          <tbody>
            {invoices.map((invoice) => (
              <tr key={invoice.id}>
                <td><Link className="font-semibold text-brand" to={`/invoices/${invoice.id}`}>{invoice.invoiceNumber}</Link></td>
                <td>{invoice.customerId ? <Link className="hover:underline" to={`/customers/${invoice.customerId}`}>{invoice.customerNameSnapshot}</Link> : invoice.customerNameSnapshot}</td>
                <td>{displayDate(invoice.invoiceDate)}</td>
                <td className={invoice.isOverdue ? "font-semibold text-danger" : ""}>{displayDate(invoice.dueDate)}</td>
                <td>{money(invoice.totalAmount)}</td>
                <td>{money(invoice.status === "cancelled" ? 0 : invoice.balanceAmount)}</td>
                <td><StatusBadge status={invoice.status} overdue={invoice.isOverdue} /></td>
                <td className="text-right"><Link className="btn" to={`/invoices/${invoice.id}`}><Printer size={16} /> View</Link></td>
              </tr>
            ))}
            {!invoices.length ? <tr><td colSpan={8} className="text-center text-muted">No invoices match these filters.</td></tr> : null}
          </tbody>
          {invoices.length ? (
            <tfoot>
              <tr className="font-semibold">
                <td colSpan={4} className="text-right text-muted">{invoices.length} invoices (excluding cancelled in totals)</td>
                <td>{money(totals.total)}</td>
                <td>{money(totals.balance)}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          ) : null}
        </table>
      </section>
    </>
  );
}

function useInvoice(id?: string | null) {
  const [invoice, setInvoice] = useState<InvoiceDetail>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!id) return;
    api.getInvoice(Number(id)).then(setInvoice).catch((err) => setError(errorMessage(err)));
  }, [id]);
  return { invoice, error };
}

function CreateInvoicePage() {
  const [searchParams] = useSearchParams();
  const fromId = searchParams.get("from");
  const { invoice, error } = useInvoice(fromId);
  if (fromId && !invoice) return <div className="panel p-4">{error || "Loading invoice to copy..."}</div>;
  return (
    <>
      <PageHeader
        title={invoice ? `Duplicate ${invoice.invoiceNumber}` : "Create Invoice"}
        description={invoice ? "A new invoice with the same customer and items. It gets a new number and today's date." : "Totals are calculated as you type; the saved invoice uses the backend's figures."}
      />
      <InvoiceForm key={fromId ?? "new"} mode={invoice ? "duplicate" : "create"} source={invoice} />
    </>
  );
}

function EditInvoicePage() {
  const { id } = useParams();
  const { invoice, error } = useInvoice(id);
  if (!invoice) return <div className="panel p-4">{error || "Loading invoice..."}</div>;
  if (invoice.status === "cancelled") return <div className="panel p-4">A cancelled invoice can't be edited. <Link className="text-brand" to={`/invoices/${invoice.id}`}>Back to invoice</Link></div>;
  return (
    <>
      <PageHeader title={`Edit ${invoice.invoiceNumber}`} description="The invoice keeps its number. The previous version is saved in its change history." />
      <InvoiceForm key={invoice.id} mode="edit" source={invoice} />
    </>
  );
}
