import { ArrowLeft, FilePlus, MessageCircle, Printer, Wallet } from "lucide-react";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { NumberField } from "../components/common/NumberField";
import { PageHeader } from "../components/common/PageHeader";
import { StatusBadge } from "../components/common/StatusBadge";
import { openExternal, whatsappUrl } from "../lib/files";
import { displayDate, errorMessage, money, paymentModeLabel, RECEIPT_MODES, today } from "../lib/formatters";
import { stateLabel } from "../lib/states";
import { api } from "../lib/tauri";
import type { CustomerLedger, PaymentMode, Settings } from "../types";

export function CustomerLedgerPage() {
  const { id } = useParams();
  const [ledger, setLedger] = useState<CustomerLedger>();
  const [settings, setSettings] = useState<Settings>();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");

  async function load() {
    if (!id) return;
    try {
      const [ledgerRow, settingsRow] = await Promise.all([api.getCustomerLedger(Number(id), { from, to }), api.getSettings()]);
      setLedger(ledgerRow);
      setSettings(settingsRow);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, from, to]);

  if (!ledger || !settings) return <div className="panel p-4">{error || "Loading ledger..."}</div>;
  const { customer } = ledger;
  const outstanding = customer.outstandingBalance;

  function sendReminder() {
    const lines = [
      `Hello ${customer.name},`,
      `This is a reminder that ${money(outstanding)} is due to ${settings?.businessName || "us"}.`,
      ...ledger!.openInvoices.map((invoice) => `• ${invoice.invoiceNumber} (${displayDate(invoice.invoiceDate)}): ${money(invoice.balanceAmount)}${invoice.isOverdue ? " - overdue" : ""}`),
      settings?.upiId ? `Pay by UPI: ${settings.upiId}` : "",
      "Thank you!"
    ];
    void openExternal(whatsappUrl(customer.phone, lines.filter(Boolean).join("\n"), settings?.currency));
  }

  return (
    <>
      <PageHeader
        title={customer.name}
        description="Account statement: every invoice, payment, cancellation and refund with a running balance."
        actions={
          <>
            <Link className="btn" to="/customers"><ArrowLeft size={16} /> Customers</Link>
            {outstanding > 0 ? <button className="btn" onClick={sendReminder} disabled={!customer.phone} title={customer.phone ? "Open WhatsApp with a payment reminder" : "Add a phone number to send reminders"}><MessageCircle size={16} /> Reminder</button> : null}
            <button className="btn" onClick={() => window.print()}><Printer size={16} /> Print statement</button>
            <Link className="btn btn-primary" to="/invoices/new"><FilePlus size={16} /> New Invoice</Link>
          </>
        }
      />
      <div className="grid gap-5 xl:grid-cols-[1fr_340px]">
        <section className="invoice-print panel overflow-hidden bg-white">
          <div className="invoice-document">
            <div className="invoice-brand-row">
              <div>
                <p className="invoice-eyebrow">Statement of account</p>
                <h2 className="mt-1 text-xl font-bold">{customer.name}</h2>
                <p className="text-sm text-muted whitespace-pre-line">{customer.address}</p>
                <p className="text-sm text-muted">{[customer.phone, customer.email].filter(Boolean).join(" | ")}</p>
                {customer.gstin ? <p className="text-sm text-muted">GSTIN: {customer.gstin}{customer.state ? ` · ${stateLabel(customer.state)}` : ""}</p> : null}
              </div>
              <div className="invoice-title-block">
                <p>{settings.businessName || "Billwise"}</p>
                <h1 className="!text-xl">{from || to ? `${from ? displayDate(from) : "Start"} – ${to ? displayDate(to) : displayDate(today())}` : `As of ${displayDate(today())}`}</h1>
              </div>
            </div>
            <div className="no-print mt-4 flex items-center gap-2 text-sm">
              <span className="text-muted">Period</span>
              <input className="field w-40" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
              <input className="field w-40" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
              {from || to ? <button className="btn" onClick={() => { setFrom(""); setTo(""); }}>All time</button> : null}
            </div>
            <table className="invoice-table">
              <thead><tr><th>Date</th><th>Reference</th><th>Details</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead>
              <tbody>
                {from ? <tr><td>{displayDate(from)}</td><td /><td><strong>Opening balance</strong></td><td /><td /><td>{balanceLabel(ledger.openingBalance)}</td></tr> : null}
                {ledger.entries.map((entry, index) => (
                  <tr key={`${entry.kind}-${entry.reference}-${index}`}>
                    <td>{displayDate(entry.date)}</td>
                    <td>{entry.invoiceId ? <Link className="text-brand" to={`/invoices/${entry.invoiceId}`}>{entry.reference}</Link> : entry.reference}</td>
                    <td>{entry.description}</td>
                    <td>{entry.debit ? money(entry.debit) : ""}</td>
                    <td>{entry.credit ? money(entry.credit) : ""}</td>
                    <td>{balanceLabel(entry.balance)}</td>
                  </tr>
                ))}
                {!ledger.entries.length ? <tr><td colSpan={6} className="text-center text-muted">No transactions in this period.</td></tr> : null}
              </tbody>
            </table>
            <div className="invoice-bottom-grid">
              <div className="invoice-notes"><p className="invoice-eyebrow">Note</p><p>Debit = billed to customer. Credit = received from customer or reversed. "Cr" balance means the business holds credit for the customer.</p></div>
              <div className="invoice-total-card">
                <div className="flex justify-between"><span>Closing balance</span><strong>{balanceLabel(ledger.closingBalance)}</strong></div>
                <div className="mt-1 flex justify-between text-sm"><span>Unpaid on open invoices</span><span>{money(outstanding)}</span></div>
                {customer.availableCredit > 0 ? <div className="mt-1 flex justify-between text-sm"><span>Credit available</span><span>{money(customer.availableCredit)}</span></div> : null}
              </div>
            </div>
          </div>
        </section>
        <aside className="no-print space-y-5">
          <BulkPaymentForm customerId={customer.id} outstanding={outstanding} availableCredit={customer.availableCredit} onSaved={load} />
          <section className="panel overflow-hidden">
            <div className="border-b border-line p-4 font-semibold">Open invoices</div>
            <table className="table w-full">
              <tbody>
                {ledger.openInvoices.map((invoice) => (
                  <tr key={invoice.id}>
                    <td><Link className="font-semibold text-brand" to={`/invoices/${invoice.id}`}>{invoice.invoiceNumber}</Link><div className="text-xs text-muted">{displayDate(invoice.invoiceDate)}</div></td>
                    <td><StatusBadge status={invoice.status} overdue={invoice.isOverdue} /></td>
                    <td className="text-right font-semibold">{money(invoice.balanceAmount)}</td>
                  </tr>
                ))}
                {!ledger.openInvoices.length ? <tr><td className="text-center text-muted">Nothing due.</td></tr> : null}
              </tbody>
            </table>
          </section>
        </aside>
      </div>
    </>
  );
}

function balanceLabel(balance: number) {
  if (Math.abs(balance) < 0.005) return money(0);
  return balance > 0 ? `${money(balance)} Dr` : `${money(-balance)} Cr`;
}

function BulkPaymentForm({ customerId, outstanding, availableCredit, onSaved }: { customerId: number; outstanding: number; availableCredit: number; onSaved: () => Promise<void> }) {
  const [amount, setAmount] = useState(0);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>("cash");
  const [paymentDate, setPaymentDate] = useState(today());
  const [notes, setNotes] = useState("");
  const [message, setMessage] = useState("");
  const [result, setResult] = useState("");
  const limit = useMemo(() => (paymentMode === "customer_credit" ? Math.min(outstanding, availableCredit) : outstanding), [paymentMode, outstanding, availableCredit]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage("");
    setResult("");
    if (amount <= 0) return setMessage("Enter the amount received.");
    if (amount > limit + 0.001) return setMessage(`Amount can't be more than ${money(limit)}.`);
    try {
      const saved = await api.recordBulkPayment({ customerId, amount, paymentMode, paymentDate, notes });
      setResult(`${saved.receiptRef}: ${saved.allocations.map((a) => `${a.invoiceNumber} ${money(a.amount)}`).join(", ")}`);
      setAmount(0);
      setNotes("");
      await onSaved();
    } catch (err) {
      setMessage(errorMessage(err));
    }
  }

  if (outstanding <= 0) return null;
  return (
    <form className="panel p-4" onSubmit={submit}>
      <h2 className="mb-1 flex items-center gap-2 font-semibold"><Wallet size={18} /> Receive payment</h2>
      <p className="mb-3 text-xs text-muted">One payment is applied to the oldest unpaid invoices first.</p>
      <div className="grid grid-cols-2 gap-2">
        <label><span className="label">amount</span><NumberField min={0} step={0.01} value={amount} onChange={setAmount} placeholder={limit.toFixed(2)} /></label>
        <label><span className="label">date</span><input className="field mt-1" type="date" max={today()} value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} /></label>
      </div>
      <label className="mt-2 block">
        <span className="label">mode</span>
        <select className="field mt-1" value={paymentMode} onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}>
          {RECEIPT_MODES.map((value) => <option key={value} value={value}>{paymentModeLabel(value)}</option>)}
          {availableCredit > 0 ? <option value="customer_credit">Customer credit ({money(availableCredit)})</option> : null}
        </select>
      </label>
      <label className="mt-2 block"><span className="label">notes</span><input className="field mt-1" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Cheque no, UPI ref…" /></label>
      <button type="button" className="mt-2 text-xs font-semibold text-brand" onClick={() => setAmount(limit)}>Fill full amount ({money(limit)})</button>
      {message ? <p className="mt-2 text-sm text-danger">{message}</p> : null}
      {result ? <p className="mt-2 text-sm text-positive">Recorded {result}</p> : null}
      <button className="btn btn-primary mt-3 w-full" type="submit">Record Payment</button>
    </form>
  );
}
