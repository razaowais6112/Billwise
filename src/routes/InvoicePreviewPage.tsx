import { Ban, Copy, CreditCard, FileDown, History, Mail, MessageCircle, Pencil, Printer, Trash2, X } from "lucide-react";
import QRCode from "qrcode";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { NumberField } from "../components/common/NumberField";
import { PageHeader } from "../components/common/PageHeader";
import { StatusBadge } from "../components/common/StatusBadge";
import { InvoiceDocument, ThermalReceipt, type DocumentAssets } from "../components/invoice/InvoiceDocument";
import { ParcelSlipPanel } from "../components/invoice/ParcelSlip";
import { assetToDataUrl, elementToPdf, mailtoUrl, openExternal, saveBytes, showInFolder, whatsappUrl } from "../lib/files";
import { displayDate, errorMessage, money, paymentModeLabel, RECEIPT_MODES, today } from "../lib/formatters";
import { invoiceTitle } from "../lib/invoiceMath";
import { api } from "../lib/tauri";
import type { CreditSettlement, Customer, InvoiceDetail, Payment, PaymentMode, PrintSize, Settings } from "../types";

const PRINT_SIZES: Array<{ value: PrintSize; label: string }> = [
  { value: "a4", label: "A4" },
  { value: "thermal80", label: "Thermal 80 mm" },
  { value: "thermal58", label: "Thermal 58 mm" }
];

export function InvoicePreviewPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const documentRef = useRef<HTMLElement>(null);
  const printCleanupRef = useRef<() => void>();
  const [invoice, setInvoice] = useState<InvoiceDetail>();
  const [settings, setSettings] = useState<Settings>();
  const [customer, setCustomer] = useState<Customer>();
  const [assets, setAssets] = useState<DocumentAssets>({ logoUrl: "", signatureUrl: "", upiQrUrl: "" });
  const [printSize, setPrintSize] = useState<PrintSize>("a4");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [showSlip, setShowSlip] = useState(false);

  async function load() {
    if (!id) return;
    const [invoiceRow, settingsRow] = await Promise.all([api.getInvoice(Number(id)), api.getSettings()]);
    setInvoice(invoiceRow);
    setSettings(settingsRow);
    setCustomer(invoiceRow.customerId ? await api.getCustomer(invoiceRow.customerId) : undefined);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => setShowSlip(false), [id]);

  // Leaving the page must not leave print styles behind.
  useEffect(() => () => printCleanupRef.current?.(), []);

  useEffect(() => {
    if (settings) setPrintSize(settings.printSize);
  }, [settings?.printSize]);

  // Images are embedded as data: URLs so the PDF export can draw them.
  useEffect(() => {
    if (!settings) return;
    let active = true;
    void Promise.all([assetToDataUrl(api.assetUrl(settings.logoPath)), assetToDataUrl(api.assetUrl(settings.signaturePath))]).then(([logoUrl, signatureUrl]) => {
      if (active) setAssets((current) => ({ ...current, logoUrl, signatureUrl }));
    });
    return () => {
      active = false;
    };
  }, [settings?.logoPath, settings?.signaturePath]);

  const upiLink = useMemo(() => {
    if (!invoice || !settings?.upiId || settings.currency !== "INR" || invoice.status === "cancelled" || invoice.balanceAmount <= 0) return "";
    const params = new URLSearchParams({
      pa: settings.upiId,
      pn: settings.businessName || "Billwise",
      am: invoice.balanceAmount.toFixed(2),
      cu: "INR",
      tn: `Invoice ${invoice.invoiceNumber}`
    });
    return `upi://pay?${params.toString()}`;
  }, [invoice, settings]);

  useEffect(() => {
    if (!upiLink) {
      setAssets((current) => ({ ...current, upiQrUrl: "" }));
      return;
    }
    void QRCode.toDataURL(upiLink, { margin: 1, width: 240 }).then((upiQrUrl) => setAssets((current) => ({ ...current, upiQrUrl })));
  }, [upiLink]);

  if (!invoice || !settings) return <div className="panel p-4">Loading invoice...</div>;

  const cancelled = invoice.status === "cancelled";
  const phone = customer?.phone || invoice.customerPhoneSnapshot;
  const email = customer?.email;
  const businessName = settings.businessName || "Billwise";

  function shareText() {
    if (!invoice || !settings) return "";
    const lines = [
      `Hello ${invoice.customerNameSnapshot},`,
      `${invoiceTitle(invoice.invoiceType)} ${invoice.invoiceNumber} dated ${displayDate(invoice.invoiceDate)} for ${money(invoice.totalAmount)}.`,
      invoice.balanceAmount > 0 && !cancelled ? `Balance due: ${money(invoice.balanceAmount)}${invoice.dueDate ? ` (due ${displayDate(invoice.dueDate)})` : ""}.` : "Fully paid. Thank you!",
      settings.upiId && invoice.balanceAmount > 0 && !cancelled ? `Pay by UPI: ${settings.upiId}` : "",
      "The invoice PDF is attached.",
      `- ${businessName}`
    ];
    return lines.filter(Boolean).join("\n");
  }

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function savePdf() {
    if (!documentRef.current || !invoice) return null;
    const bytes = await elementToPdf(documentRef.current, printSize);
    return saveBytes(`${invoice.invoiceNumber}.pdf`, bytes, "PDF", "pdf");
  }

  function printPage(pageRule: string, bodyClass?: string) {
    // In case the last print never fired "afterprint".
    printCleanupRef.current?.();
    const style = document.createElement("style");
    style.id = "billwise-page-size";
    style.textContent = pageRule;
    document.head.appendChild(style);
    if (bodyClass) document.body.classList.add(bodyClass);
    let timer: number | undefined;
    const cleanup = () => {
      style.remove();
      if (bodyClass) document.body.classList.remove(bodyClass);
      window.removeEventListener("afterprint", cleanup);
      window.clearTimeout(timer);
    };
    printCleanupRef.current = cleanup;
    window.addEventListener("afterprint", cleanup);
    // Started before printing, so a cleanup that runs during print() also cancels it.
    timer = window.setTimeout(cleanup, 60_000);
    window.print();
  }

  function printNow() {
    printPage(
      printSize === "a4" ? "@media print { @page { size: A4; margin: 0; } }" : `@media print { @page { size: ${printSize === "thermal80" ? "80mm" : "58mm"} auto; margin: 0; } }`
    );
  }

  function printSlip() {
    printPage("@media print { @page { size: 100mm 150mm; margin: 0; } }", "printing-slip");
  }

  async function saveSlipPdf(element: HTMLElement) {
    if (!invoice) return;
    const bytes = await elementToPdf(element, "slip");
    const path = await saveBytes(`${invoice.invoiceNumber}-parcel-slip.pdf`, bytes, "PDF", "pdf");
    if (path) setNotice(`PDF saved to ${path}`);
  }

  return (
    <>
      <PageHeader
        title={invoice.invoiceNumber}
        description={`${invoiceTitle(invoice.invoiceType)} for ${invoice.customerNameSnapshot}`}
        actions={
          <>
            <select className="field h-9 w-40 py-1" value={printSize} onChange={(e) => setPrintSize(e.target.value as PrintSize)} aria-label="Paper size">
              {PRINT_SIZES.map((size) => <option key={size.value} value={size.value}>{size.label}</option>)}
            </select>
            <button className="btn" onClick={printNow}><Printer size={16} /> Print</button>
            <button className="btn" disabled={busy} onClick={() => run(async () => {
              const path = await savePdf();
              if (path) setNotice(`PDF saved to ${path}`);
            })}><FileDown size={16} /> Save PDF</button>
            {!cancelled ? <label className="btn cursor-pointer"><input type="checkbox" aria-describedby="parcel-slip-disclaimer" checked={showSlip} onChange={(e) => setShowSlip(e.target.checked)} /> Parcel slip</label> : null}
            <button className="btn" disabled={busy} title={phone ? `Send to ${phone}` : "No phone number on this invoice"} onClick={() => run(async () => {
              const path = await savePdf();
              if (!path) return;
              await showInFolder(path);
              await openExternal(whatsappUrl(phone, shareText(), settings.currency));
              setNotice(`PDF saved to ${path}. WhatsApp is opening with the message. Attach the PDF from the folder that opened.`);
            })}><MessageCircle size={16} /> WhatsApp</button>
            <button className="btn" disabled={busy} title={email ? `Send to ${email}` : "No email for this customer"} onClick={() => run(async () => {
              const path = await savePdf();
              if (!path) return;
              await showInFolder(path);
              await openExternal(mailtoUrl(email, `${invoiceTitle(invoice.invoiceType)} ${invoice.invoiceNumber} from ${businessName}`, shareText()));
              setNotice(`PDF saved to ${path}. Your email app is opening. Attach the PDF from the folder that opened.`);
            })}><Mail size={16} /> Email</button>
            {!cancelled ? <Link className="btn" to={`/invoices/${invoice.id}/edit`}><Pencil size={16} /> Edit</Link> : null}
            <Link className="btn" to={`/invoices/new?from=${invoice.id}`}><Copy size={16} /> Duplicate</Link>
            {!cancelled ? <button className="btn btn-danger" onClick={() => setShowCancel(true)}><Ban size={16} /> Cancel</button> : null}
          </>
        }
      />
      {!cancelled ? <p id="parcel-slip-disclaimer" className="no-print -mt-3 mb-4 text-sm text-muted sm:text-right">Needs a direct thermal label printer with 4 x 6 inch labels. These labels do not work in a normal inkjet or laser printer.</p> : null}
      {notice ? <div className="no-print panel mb-4 flex items-start justify-between gap-3 p-3 text-sm text-positive"><span className="break-all">{notice}</span><button onClick={() => setNotice("")} aria-label="Dismiss"><X size={16} /></button></div> : null}
      {error ? <div className="no-print panel mb-4 p-3 text-sm text-danger">{error}</div> : null}
      {showSlip && !cancelled ? (
        <ParcelSlipPanel
          key={invoice.id}
          invoice={invoice}
          customer={customer?.id === invoice.customerId ? customer : undefined}
          settings={settings}
          busy={busy}
          onPrint={printSlip}
          onSavePdf={(element) => run(() => saveSlipPdf(element))}
        />
      ) : null}
      <div className="grid gap-5 xl:grid-cols-[1fr_340px]">
        <section
          ref={documentRef}
          className={`invoice-print panel overflow-hidden bg-white ${printSize === "thermal80" ? "receipt-80" : printSize === "thermal58" ? "receipt-58" : ""}`}
        >
          {printSize === "a4" ? <InvoiceDocument invoice={invoice} settings={settings} assets={assets} /> : <ThermalReceipt invoice={invoice} settings={settings} assets={assets} />}
        </section>
        <aside className="no-print space-y-5">
          <section className="panel p-4 text-sm">
            <div className="flex items-center justify-between">
              <StatusBadge status={invoice.status} overdue={invoice.isOverdue} />
              {invoice.customerId ? <Link className="text-brand hover:underline" to={`/customers/${invoice.customerId}`}>Customer ledger →</Link> : null}
            </div>
            <div className="mt-3 space-y-1">
              <div className="flex justify-between"><span className="text-muted">Total</span><strong>{money(invoice.totalAmount)}</strong></div>
              <div className="flex justify-between"><span className="text-muted">Paid</span><span>{money(invoice.paidAmount)}</span></div>
              <div className="flex justify-between"><span className="text-muted">Balance</span><strong className="text-brand">{money(cancelled ? 0 : invoice.balanceAmount)}</strong></div>
              {invoice.dueDate ? <div className="flex justify-between"><span className="text-muted">Due</span><span className={invoice.isOverdue ? "font-semibold text-danger" : ""}>{displayDate(invoice.dueDate)}</span></div> : null}
            </div>
          </section>

          {!cancelled && invoice.balanceAmount > 0 ? <AddPaymentForm invoice={invoice} customer={customer} onSaved={(updated) => { setInvoice(updated); void load(); }} /> : null}

          <section className="panel p-4">
            <h2 className="mb-3 font-semibold">Payments</h2>
            <div className="space-y-2">
              {invoice.payments.map((payment) => (
                <PaymentRow key={payment.id} payment={payment} locked={cancelled} customer={customer} onChanged={(updated) => { setInvoice(updated); void load(); }} onError={setError} />
              ))}
              {!invoice.payments.length ? <p className="text-sm text-muted">No payments yet.</p> : null}
            </div>
          </section>

          {invoice.creditNotes.length ? (
            <section className="panel p-4">
              <h2 className="mb-3 font-semibold">Credit notes</h2>
              {invoice.creditNotes.map((note) => (
                <div key={note.id} className="rounded-md border border-line p-2 text-sm">
                  <div className="flex justify-between"><strong>{note.creditNoteNumber}</strong><strong>{money(note.amount)}</strong></div>
                  <p className="text-muted">
                    {displayDate(note.creditDate)} · {note.settlement === "refund" ? `Refunded by ${paymentModeLabel(note.refundMode)}` : "Kept as customer credit"}
                  </p>
                  {note.reason ? <p className="text-muted">{note.reason}</p> : null}
                </div>
              ))}
            </section>
          ) : null}

          {invoice.revisions.length ? (
            <section className="panel p-4">
              <h2 className="mb-3 flex items-center gap-2 font-semibold"><History size={16} /> Change history</h2>
              <div className="space-y-2 text-sm">
                {invoice.revisions.map((revision) => (
                  <div key={revision.id} className="border-l-2 border-line pl-2">
                    <p className="font-semibold">{revision.revisedAt}</p>
                    <p className="text-muted">{revision.summary}</p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </aside>
      </div>
      {showCancel ? (
        <CancelDialog
          invoice={invoice}
          onClose={() => setShowCancel(false)}
          onCancelled={(updated) => {
            setShowCancel(false);
            setInvoice(updated);
            navigate(`/invoices/${updated.id}`, { replace: true });
          }}
        />
      ) : null}
    </>
  );
}

function ModeOptions({ customer, allowCredit }: { customer?: Customer; allowCredit: boolean }) {
  return (
    <>
      {RECEIPT_MODES.map((value) => <option key={value} value={value}>{paymentModeLabel(value)}</option>)}
      {allowCredit && customer && customer.availableCredit > 0 ? <option value="customer_credit">Customer credit ({money(customer.availableCredit)} available)</option> : null}
    </>
  );
}

function AddPaymentForm({ invoice, customer, onSaved }: { invoice: InvoiceDetail; customer?: Customer; onSaved: (invoice: InvoiceDetail) => void }) {
  const [amount, setAmount] = useState(invoice.balanceAmount);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>("cash");
  const [paymentDate, setPaymentDate] = useState(today());
  const [notes, setNotes] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => setAmount(invoice.balanceAmount), [invoice.balanceAmount]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage("");
    if (amount <= 0) return setMessage("Payment amount must be greater than zero.");
    if (amount > invoice.balanceAmount + 0.001) return setMessage("Payment amount cannot be greater than invoice balance.");
    try {
      onSaved(await api.recordPayment({ invoiceId: invoice.id, amount, paymentMode, paymentDate, notes }));
      setNotes("");
      setPaymentMode("cash");
    } catch (err) {
      setMessage(errorMessage(err));
    }
  }

  return (
    <form className="panel p-4" onSubmit={submit}>
      <h2 className="mb-3 flex items-center gap-2 font-semibold"><CreditCard size={18} /> Add payment</h2>
      <div className="grid grid-cols-2 gap-2">
        <label><span className="label">amount</span><NumberField min={0} step={0.01} value={amount} onChange={setAmount} /></label>
        <label><span className="label">date</span><input className="field mt-1" type="date" value={paymentDate} max={today()} onChange={(e) => setPaymentDate(e.target.value)} /></label>
      </div>
      <label className="mt-2 block"><span className="label">mode</span><select className="field mt-1" value={paymentMode} onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}><ModeOptions customer={customer} allowCredit /></select></label>
      <label className="mt-2 block"><span className="label">notes</span><input className="field mt-1" placeholder="Cheque no, UPI ref…" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      {message ? <p className="mt-3 text-sm text-danger">{message}</p> : null}
      <button className="btn btn-primary mt-4 w-full" type="submit">Record Payment</button>
    </form>
  );
}

function PaymentRow({
  payment,
  locked,
  customer,
  onChanged,
  onError
}: {
  payment: Payment;
  locked: boolean;
  customer?: Customer;
  onChanged: (invoice: InvoiceDetail) => void;
  onError: (message: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(payment.amount);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>(payment.paymentMode);
  const [paymentDate, setPaymentDate] = useState(payment.paymentDate);
  const [notes, setNotes] = useState(payment.notes ?? "");

  async function save(event: FormEvent) {
    event.preventDefault();
    try {
      onChanged(await api.updatePayment(payment.id, { amount, paymentMode, paymentDate, notes }));
      setEditing(false);
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  async function remove() {
    if (!window.confirm(`Delete the ${money(payment.amount)} payment from ${displayDate(payment.paymentDate)}? The invoice balance goes back up. This cannot be undone.`)) return;
    try {
      onChanged(await api.deletePayment(payment.id));
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  if (editing) {
    return (
      <form className="space-y-2 rounded-md border border-brand p-2 text-sm" onSubmit={save}>
        <div className="grid grid-cols-2 gap-2">
          <NumberField className="field" min={0} step={0.01} value={amount} onChange={setAmount} />
          <input className="field" type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
        </div>
        <select className="field" value={paymentMode} onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}>
          <ModeOptions customer={customer} allowCredit />
          {paymentMode === "customer_credit" && !(customer && customer.availableCredit > 0) ? <option value="customer_credit">Customer credit</option> : null}
        </select>
        <input className="field" placeholder="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <div className="flex gap-2">
          <button className="btn btn-primary flex-1" type="submit">Save</button>
          <button className="btn flex-1" type="button" onClick={() => setEditing(false)}>Cancel</button>
        </div>
      </form>
    );
  }

  return (
    <div className="rounded-md border border-line p-2 text-sm">
      <div className="flex justify-between"><span>{displayDate(payment.paymentDate)}</span><strong>{money(payment.amount)}</strong></div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted">{paymentModeLabel(payment.paymentMode)}{payment.notes ? ` · ${payment.notes}` : ""}</p>
        {!locked ? (
          <span className="flex shrink-0 gap-1">
            <button className="text-muted hover:text-ink" onClick={() => setEditing(true)} aria-label="Edit payment" title="Edit payment"><Pencil size={14} /></button>
            <button className="text-muted hover:text-danger" onClick={remove} aria-label="Delete payment" title="Delete payment"><Trash2 size={14} /></button>
          </span>
        ) : null}
      </div>
    </div>
  );
}

function CancelDialog({ invoice, onClose, onCancelled }: { invoice: InvoiceDetail; onClose: () => void; onCancelled: (invoice: InvoiceDetail) => void }) {
  const hasPayments = invoice.paidAmount > 0;
  const [settlement, setSettlement] = useState<CreditSettlement>(invoice.customerId ? "customer_credit" : "refund");
  const [refundMode, setRefundMode] = useState<PaymentMode>("cash");
  const [creditDate, setCreditDate] = useState(today());
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage("");
    try {
      onCancelled(await api.cancelInvoice(invoice.id, hasPayments ? { settlement, refundMode, creditDate, reason } : { reason }));
    } catch (err) {
      setMessage(errorMessage(err));
    }
  }

  return (
    <div className="no-print fixed inset-0 z-40 flex items-center justify-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-labelledby="cancel-title">
      <form className="panel w-full max-w-md p-5" onSubmit={submit}>
        <h2 id="cancel-title" className="text-lg font-bold">Cancel {invoice.invoiceNumber}?</h2>
        <p className="mt-1 text-sm text-muted">It will be excluded from sales and GST reports. This cannot be undone.</p>
        {hasPayments ? (
          <div className="mt-4 space-y-3 rounded-md border border-line p-3 text-sm">
            <p><strong>{money(invoice.paidAmount)}</strong> was paid on this invoice. A credit note will record what happens to it:</p>
            <label className="flex items-start gap-2">
              <input type="radio" name="settlement" checked={settlement === "refund"} onChange={() => setSettlement("refund")} />
              <span>Refund the money to the customer</span>
            </label>
            {settlement === "refund" ? (
              <div className="ml-6 grid grid-cols-2 gap-2">
                <select className="field" value={refundMode} onChange={(e) => setRefundMode(e.target.value as PaymentMode)}>
                  {RECEIPT_MODES.map((value) => <option key={value} value={value}>{paymentModeLabel(value)}</option>)}
                </select>
                <input className="field" type="date" value={creditDate} onChange={(e) => setCreditDate(e.target.value)} />
              </div>
            ) : null}
            <label className={`flex items-start gap-2 ${invoice.customerId ? "" : "opacity-50"}`}>
              <input type="radio" name="settlement" disabled={!invoice.customerId} checked={settlement === "customer_credit"} onChange={() => setSettlement("customer_credit")} />
              <span>Keep it as credit for the customer's next invoice{invoice.customerId ? "" : " (only for saved customers)"}</span>
            </label>
          </div>
        ) : null}
        <label className="mt-4 block"><span className="label">reason (optional)</span><input className="field mt-1" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Goods returned, wrong bill…" /></label>
        {message ? <p className="mt-3 text-sm text-danger">{message}</p> : null}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Keep invoice</button>
          <button type="submit" className="btn btn-danger"><Ban size={16} /> Cancel invoice</button>
        </div>
      </form>
    </div>
  );
}
