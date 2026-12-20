import { RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "../components/common/PageHeader";
import { displayDate, money, PAYMENT_MODE_LABELS, paymentModeLabel } from "../lib/formatters";
import { api } from "../lib/tauri";
import type { CreditNote, Payment } from "../types";

export function PaymentsPage() {
  const [payments, setPayments] = useState<Payment[]>([]);
  const [creditNotes, setCreditNotes] = useState<CreditNote[]>([]);
  const [mode, setMode] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [query, setQuery] = useState("");

  async function load() {
    const [paymentRows, noteRows] = await Promise.all([api.listPayments({ mode, from, to, query }), api.listCreditNotes({ from, to })]);
    setPayments(paymentRows);
    setCreditNotes(noteRows);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, from, to]);

  const received = payments.filter((p) => p.paymentMode !== "customer_credit").reduce((sum, p) => sum + p.amount, 0);
  const refunded = creditNotes.filter((note) => note.settlement === "refund").reduce((sum, note) => sum + note.amount, 0);

  return (
    <>
      <PageHeader title="Payments" description="Money received, refunds and credit notes. Edit a payment from its invoice." actions={<button className="btn" onClick={load}><RefreshCw size={16} /> Refresh</button>} />
      <div className="mb-5 grid gap-4 md:grid-cols-3">
        <Stat label="Received (shown)" value={money(received)} />
        <Stat label="Refunded" value={money(refunded)} />
        <Stat label="Net collected" value={money(received - refunded)} />
      </div>
      <section className="panel overflow-hidden">
        <form className="grid gap-2 border-b border-line p-3 md:grid-cols-[1fr_180px_150px_150px_auto]" onSubmit={(e) => { e.preventDefault(); void load(); }}>
          <input className="field" placeholder="Search invoice, customer or receipt no" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select className="field" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="">All modes</option>
            {Object.entries(PAYMENT_MODE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <input className="field" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" title="From date" />
          <input className="field" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" title="To date" />
          <button className="btn" type="submit">Search</button>
        </form>
        <table className="table w-full">
          <thead><tr><th>Date</th><th>Invoice</th><th>Customer</th><th>Mode</th><th>Notes</th><th className="text-right">Amount</th><th /></tr></thead>
          <tbody>
            {payments.map((payment) => (
              <tr key={payment.id}>
                <td>{displayDate(payment.paymentDate)}</td>
                <td><Link className="font-semibold text-brand" to={`/invoices/${payment.invoiceId}`}>{payment.invoiceNumber}</Link>{payment.invoiceCancelled ? <span className="ml-1 text-xs text-danger">(cancelled)</span> : null}</td>
                <td>{payment.customerId ? <Link className="hover:underline" to={`/customers/${payment.customerId}`}>{payment.customerName}</Link> : payment.customerName}</td>
                <td>{paymentModeLabel(payment.paymentMode)}</td>
                <td className="text-muted">{[payment.receiptRef, payment.notes].filter((v, i, all) => v && all.indexOf(v) === i).join(" · ")}</td>
                <td className="text-right">{money(payment.amount)}</td>
                <td className="text-right">
                  {!payment.invoiceCancelled ? (
                    <button
                      className="btn"
                      onClick={async () => {
                        if (!window.confirm(`Delete the ${money(payment.amount)} payment on ${payment.invoiceNumber ?? "this invoice"}? The invoice balance will go back up. This cannot be undone.`)) return;
                        await api.deletePayment(payment.id);
                        await load();
                      }}
                    >
                      <Trash2 size={16} /> Delete
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
            {!payments.length ? <tr><td colSpan={7} className="text-center text-muted">No payments match these filters.</td></tr> : null}
          </tbody>
        </table>
      </section>

      <section className="panel mt-5 overflow-hidden">
        <div className="border-b border-line p-4 font-semibold">Credit notes</div>
        <table className="table w-full">
          <thead><tr><th>Credit note</th><th>Date</th><th>Invoice</th><th>Customer</th><th>Settled as</th><th className="text-right">Amount</th></tr></thead>
          <tbody>
            {creditNotes.map((note) => (
              <tr key={note.id}>
                <td className="font-semibold">{note.creditNoteNumber}</td>
                <td>{displayDate(note.creditDate)}</td>
                <td><Link className="text-brand" to={`/invoices/${note.invoiceId}`}>{note.invoiceNumber}</Link></td>
                <td>{note.customerNameSnapshot}</td>
                <td>{note.settlement === "refund" ? `Refund · ${paymentModeLabel(note.refundMode)}` : "Customer credit"}</td>
                <td className="text-right">{money(note.amount)}</td>
              </tr>
            ))}
            {!creditNotes.length ? <tr><td colSpan={6} className="text-center text-muted">No credit notes. They're created when a paid invoice is cancelled.</td></tr> : null}
          </tbody>
        </table>
      </section>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="panel p-4"><p className="text-sm text-muted">{label}</p><p className="mt-2 text-2xl font-bold">{value}</p></div>;
}
