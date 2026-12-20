import { Download, MessageCircle, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PageHeader } from "../components/common/PageHeader";
import { openExternal, saveCsvFromRows, whatsappUrl } from "../lib/files";
import { displayDate, errorMessage, money, paymentModeLabel, today } from "../lib/formatters";
import { stateLabel } from "../lib/states";
import { api } from "../lib/tauri";
import type { GstInvoiceRate, GstReport, PendingPayment, SalesReport, Settings } from "../types";

type Tab = "sales" | "pending" | "gst";

export function ReportsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = (searchParams.get("tab") as Tab) || "sales";
  const [from, setFrom] = useState(today().slice(0, 8) + "01");
  const [to, setTo] = useState(today());

  return (
    <>
      <PageHeader title="Reports" description="Sales and collections, money owed to you, and GST returns data." />
      <div className="mb-5 flex flex-wrap items-center gap-2">
        {(["sales", "pending", "gst"] as Tab[]).map((value) => (
          <button key={value} className={`btn ${tab === value ? "btn-primary" : ""}`} onClick={() => setSearchParams({ tab: value })}>
            {value === "sales" ? "Sales" : value === "pending" ? "Pending payments" : "GST (GSTR-1)"}
          </button>
        ))}
        {tab !== "pending" ? (
          <div className="ml-auto flex items-center gap-2">
            <input className="field w-40" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
            <span className="text-muted">to</span>
            <input className="field w-40" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
          </div>
        ) : null}
      </div>
      {tab === "sales" ? <SalesTab from={from} to={to} /> : null}
      {tab === "pending" ? <PendingTab /> : null}
      {tab === "gst" ? <GstTab from={from} to={to} /> : null}
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="panel p-4">
      <p className="text-sm text-muted">{label}</p>
      <p className="mt-2 text-2xl font-bold">{value}</p>
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

function SalesTab({ from, to }: { from: string; to: string }) {
  const [report, setReport] = useState<SalesReport>();
  useEffect(() => {
    if (from && to) void api.getSalesReport({ from, to }).then(setReport);
  }, [from, to]);

  return (
    <>
      <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Sales" value={money(report?.totalSales)} hint={`${report?.invoiceCount ?? 0} invoices`} />
        <Stat label="Tax collected" value={money(report?.totalTax)} />
        <Stat label="Still pending" value={money(report?.pendingAmount)} hint="on these invoices" />
        <Stat label="Money received" value={money(report?.collected)} hint="payments dated in period" />
        <Stat label="Refunded" value={money(report?.refunded)} />
        <Stat label="Net collected" value={money((report?.collected ?? 0) - (report?.refunded ?? 0))} />
      </div>
      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <section className="panel overflow-hidden">
          <div className="border-b border-line p-4 font-semibold">Customer-wise sales</div>
          <table className="table w-full">
            <thead><tr><th>Customer</th><th>Invoices</th><th className="text-right">Sales</th></tr></thead>
            <tbody>
              {report?.customerWiseSales.map((row) => <tr key={row.customerName}><td>{row.customerName}</td><td>{row.invoiceCount}</td><td className="text-right">{money(row.totalSales)}</td></tr>)}
              {!report?.customerWiseSales.length ? <tr><td colSpan={3} className="text-center text-muted">No sales in this period.</td></tr> : null}
            </tbody>
          </table>
        </section>
        <section className="panel overflow-hidden">
          <div className="border-b border-line p-4 font-semibold">Collections by payment mode</div>
          <table className="table w-full">
            <thead><tr><th>Mode</th><th className="text-right">Amount</th></tr></thead>
            <tbody>
              {report?.collectionsByMode.map((row) => <tr key={row.paymentMode}><td>{paymentModeLabel(row.paymentMode)}</td><td className="text-right">{money(row.amount)}</td></tr>)}
              {!report?.collectionsByMode.length ? <tr><td colSpan={2} className="text-center text-muted">No payments in this period.</td></tr> : null}
            </tbody>
          </table>
        </section>
      </div>
    </>
  );
}

function PendingTab() {
  const [rows, setRows] = useState<PendingPayment[]>([]);
  const [settings, setSettings] = useState<Settings>();

  async function load() {
    const [pending, settingsRow] = await Promise.all([api.getPendingPaymentsReport(), api.getSettings()]);
    setRows(pending);
    setSettings(settingsRow);
  }

  useEffect(() => {
    void load();
  }, []);

  function remind(row: PendingPayment) {
    const text = [
      `Hello ${row.customerName},`,
      `A friendly reminder that ${money(row.balanceAmount)} is due on invoice ${row.invoiceNumber} dated ${displayDate(row.invoiceDate)}${row.dueDate ? ` (due ${displayDate(row.dueDate)})` : ""}.`,
      settings?.upiId ? `Pay by UPI: ${settings.upiId}` : "",
      `Thank you, ${settings?.businessName || ""}`.trim()
    ].filter(Boolean).join("\n");
    void openExternal(whatsappUrl(row.customerPhone, text, settings?.currency));
  }

  const total = rows.reduce((sum, row) => sum + row.balanceAmount, 0);
  const overdue = rows.filter((row) => row.daysOverdue > 0).reduce((sum, row) => sum + row.balanceAmount, 0);

  return (
    <>
      <div className="mb-5 grid gap-4 md:grid-cols-3">
        <Stat label="Total pending" value={money(total)} hint={`${rows.length} invoices`} />
        <Stat label="Overdue" value={money(overdue)} />
        <div className="flex items-end justify-end"><button className="btn" onClick={load}><RefreshCw size={16} /> Refresh</button></div>
      </div>
      <section className="panel overflow-hidden">
        <table className="table w-full">
          <thead><tr><th>Invoice</th><th>Customer</th><th>Phone</th><th>Date</th><th>Due</th><th>Overdue</th><th className="text-right">Balance</th><th /></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.invoiceId}>
                <td><Link className="font-semibold text-brand" to={`/invoices/${row.invoiceId}`}>{row.invoiceNumber}</Link></td>
                <td>{row.customerId ? <Link className="hover:underline" to={`/customers/${row.customerId}`}>{row.customerName}</Link> : row.customerName}</td>
                <td>{row.customerPhone}</td>
                <td>{displayDate(row.invoiceDate)}</td>
                <td>{displayDate(row.dueDate)}</td>
                <td className={row.daysOverdue > 0 ? "font-semibold text-danger" : "text-muted"}>{row.daysOverdue > 0 ? `${row.daysOverdue} days` : "–"}</td>
                <td className="text-right font-semibold">{money(row.balanceAmount)}</td>
                <td className="text-right">
                  <button className="btn" disabled={!row.customerPhone} title={row.customerPhone ? "Send a WhatsApp reminder" : "No phone number"} onClick={() => remind(row)}><MessageCircle size={14} /> Remind</button>
                </td>
              </tr>
            ))}
            {!rows.length ? <tr><td colSpan={8} className="text-center text-muted">Nothing pending.</td></tr> : null}
          </tbody>
        </table>
      </section>
    </>
  );
}

// ---------- GST ----------

/** B2C invoices above this value to another state go in the B2C Large table (GSTR-1 limit from Aug 2024). */
const B2CL_LIMIT = 100000;

const UQC: Record<string, string> = {
  pcs: "PCS-PIECES", pc: "PCS-PIECES", piece: "PCS-PIECES", nos: "NOS-NUMBERS", no: "NOS-NUMBERS", unit: "UNT-UNITS", units: "UNT-UNITS",
  kg: "KGS-KILOGRAMS", kgs: "KGS-KILOGRAMS", g: "GMS-GRAMMES", gm: "GMS-GRAMMES", gms: "GMS-GRAMMES", l: "LTR-LITRES", ltr: "LTR-LITRES",
  ml: "MLT-MILILITRE", m: "MTR-METERS", mtr: "MTR-METERS", box: "BOX-BOX", set: "SET-SETS", pair: "PRS-PAIRS", dozen: "DOZ-DOZENS", hr: "OTH-OTHERS"
};

function gstDate(iso: string) {
  const [y, m, d] = iso.split("-");
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1];
  return `${d}-${month}-${y}`;
}

function GstTab({ from, to }: { from: string; to: string }) {
  const [report, setReport] = useState<GstReport>();
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (from && to) void api.getGstReport({ from, to }).then(setReport);
  }, [from, to]);

  const { b2b, b2cl, b2cs } = useMemo(() => {
    const rows = report?.rows ?? [];
    const b2b = rows.filter((row) => row.customerGstin);
    const b2c = rows.filter((row) => !row.customerGstin);
    const b2cl = b2c.filter((row) => row.isInterstate && row.invoiceValue > B2CL_LIMIT);
    const b2csRows = b2c.filter((row) => !(row.isInterstate && row.invoiceValue > B2CL_LIMIT));
    const grouped = new Map<string, { placeOfSupply?: string; taxRate: number; taxableValue: number; tax: number }>();
    for (const row of b2csRows) {
      const key = `${row.placeOfSupply}|${row.taxRate}`;
      const entry = grouped.get(key) ?? { placeOfSupply: row.placeOfSupply, taxRate: row.taxRate, taxableValue: 0, tax: 0 };
      entry.taxableValue += row.taxableValue;
      entry.tax += row.cgst + row.sgst + row.igst;
      grouped.set(key, entry);
    }
    return { b2b, b2cl, b2cs: [...grouped.values()] };
  }, [report]);

  if (!report) return <div className="panel p-4">Loading GST data...</div>;
  if (report.gstRegistration !== "regular") {
    return (
      <div className="panel p-4 text-sm">
        GST reports are for GST-registered (regular) businesses. Your business is set as <strong>{report.gstRegistration === "composition" ? "composition scheme" : "not registered"}</strong>.
        {report.gstRegistration === "composition" ? " Composition taxpayers file CMP-08/GSTR-4 based on total turnover, which the Sales tab shows." : ""}{" "}
        <Link className="text-brand" to="/settings">Change in Settings</Link>
      </div>
    );
  }

  const period = `${from}_to_${to}`;
  async function exportCsv(name: string, rows: Array<Array<string | number | undefined>>) {
    setMessage("");
    try {
      const path = await saveCsvFromRows(`${name}_${period}.csv`, rows);
      if (path) setMessage(`Saved ${path}`);
    } catch (err) {
      setMessage(errorMessage(err));
    }
  }

  const b2bRows = () => [
    ["GSTIN/UIN of Recipient", "Receiver Name", "Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Reverse Charge", "Applicable % of Tax Rate", "Invoice Type", "E-Commerce GSTIN", "Rate", "Taxable Value", "Cess Amount"],
    ...b2b.map((row) => [row.customerGstin, row.customerName, row.invoiceNumber, gstDate(row.invoiceDate), row.invoiceValue, stateLabel(row.placeOfSupply), "N", "", "Regular B2B", "", row.taxRate, row.taxableValue, 0])
  ];
  const b2clRows = () => [
    ["Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"],
    ...b2cl.map((row) => [row.invoiceNumber, gstDate(row.invoiceDate), row.invoiceValue, stateLabel(row.placeOfSupply), "", row.taxRate, row.taxableValue, 0, ""])
  ];
  const b2csRows = () => [
    ["Type", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"],
    ...b2cs.map((row) => ["OE", stateLabel(row.placeOfSupply), "", row.taxRate, round(row.taxableValue), 0, ""])
  ];
  const hsnRows = () => [
    ["HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount"],
    ...report.hsn.map((row) => [row.hsnCode, row.description, UQC[row.unit.trim().toLowerCase()] ?? "OTH-OTHERS", row.quantity, row.totalValue, row.taxRate, row.taxableValue, row.igst, row.cgst, row.sgst, 0])
  ];

  return (
    <>
      <div className="grid gap-4 md:grid-cols-4">
        <Stat label="Taxable value" value={money(report.taxableValue)} hint={`${new Set(report.rows.map((r) => r.invoiceId)).size} tax invoices`} />
        <Stat label="CGST" value={money(report.cgst)} />
        <Stat label="SGST" value={money(report.sgst)} />
        <Stat label="IGST" value={money(report.igst)} />
      </div>
      {report.itemsMissingHsn > 0 ? (
        <div className="panel mt-4 border-warning p-3 text-sm text-warning">{report.itemsMissingHsn} invoice line(s) in this period have no HSN/SAC code. Add codes to products (and edit those invoices) before filing.</div>
      ) : null}
      <div className="panel mt-4 flex flex-wrap items-center gap-2 p-3 text-sm">
        <span className="mr-2 text-muted">Export for the GSTR-1 offline tool:</span>
        <button className="btn" onClick={() => exportCsv("b2b", b2bRows())}><Download size={14} /> B2B ({b2b.length})</button>
        <button className="btn" onClick={() => exportCsv("b2cl", b2clRows())}><Download size={14} /> B2C Large ({b2cl.length})</button>
        <button className="btn" onClick={() => exportCsv("b2cs", b2csRows())}><Download size={14} /> B2C Small ({b2cs.length})</button>
        <button className="btn" onClick={() => exportCsv("hsn", hsnRows())}><Download size={14} /> HSN summary ({report.hsn.length})</button>
        <span className="w-full text-xs text-muted">Credit notes (CDNR), exports, nil-rated and e-commerce supplies aren't included. Check the files against the current GST offline tool template before uploading.</span>
      </div>
      {message ? <p className="mt-2 break-all text-sm text-positive">{message}</p> : null}

      <GstTable title="B2B: invoices to registered buyers" rows={b2b} showGstin />
      <GstTable title={`B2C Large: inter-state invoices to unregistered buyers above ${money(B2CL_LIMIT)}`} rows={b2cl} />
      <section className="panel mt-5 overflow-hidden">
        <div className="border-b border-line p-4 font-semibold">B2C Small: summary by place of supply and rate</div>
        <table className="table w-full">
          <thead><tr><th>Place of supply</th><th>Rate</th><th className="text-right">Taxable value</th><th className="text-right">Tax</th></tr></thead>
          <tbody>
            {b2cs.map((row) => <tr key={`${row.placeOfSupply}-${row.taxRate}`}><td>{stateLabel(row.placeOfSupply)}</td><td>{row.taxRate}%</td><td className="text-right">{money(row.taxableValue)}</td><td className="text-right">{money(row.tax)}</td></tr>)}
            {!b2cs.length ? <tr><td colSpan={4} className="text-center text-muted">None.</td></tr> : null}
          </tbody>
        </table>
      </section>
      <section className="panel mt-5 overflow-hidden">
        <div className="border-b border-line p-4 font-semibold">HSN/SAC summary</div>
        <table className="table w-full">
          <thead><tr><th>HSN/SAC</th><th>Description</th><th>Unit</th><th>Qty</th><th>Rate</th><th className="text-right">Taxable</th><th className="text-right">IGST</th><th className="text-right">CGST</th><th className="text-right">SGST</th></tr></thead>
          <tbody>
            {report.hsn.map((row) => (
              <tr key={`${row.hsnCode}-${row.unit}-${row.taxRate}`}>
                <td>{row.hsnCode || <span className="text-warning">missing</span>}</td><td>{row.description}</td><td>{row.unit}</td><td>{row.quantity}</td><td>{row.taxRate}%</td>
                <td className="text-right">{money(row.taxableValue)}</td><td className="text-right">{money(row.igst)}</td><td className="text-right">{money(row.cgst)}</td><td className="text-right">{money(row.sgst)}</td>
              </tr>
            ))}
            {!report.hsn.length ? <tr><td colSpan={9} className="text-center text-muted">No tax invoices in this period.</td></tr> : null}
          </tbody>
        </table>
      </section>
    </>
  );
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function GstTable({ title, rows, showGstin = false }: { title: string; rows: GstInvoiceRate[]; showGstin?: boolean }) {
  return (
    <section className="panel mt-5 overflow-hidden">
      <div className="border-b border-line p-4 font-semibold">{title}</div>
      <table className="table w-full">
        <thead>
          <tr>
            {showGstin ? <th>GSTIN</th> : null}<th>Customer</th><th>Invoice</th><th>Date</th><th>Place of supply</th><th className="text-right">Invoice value</th><th>Rate</th>
            <th className="text-right">Taxable</th><th className="text-right">IGST</th><th className="text-right">CGST</th><th className="text-right">SGST</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.invoiceId}-${row.taxRate}`}>
              {showGstin ? <td>{row.customerGstin}</td> : null}
              <td>{row.customerName}</td>
              <td><Link className="text-brand" to={`/invoices/${row.invoiceId}`}>{row.invoiceNumber}</Link></td>
              <td>{displayDate(row.invoiceDate)}</td>
              <td>{stateLabel(row.placeOfSupply)}</td>
              <td className="text-right">{money(row.invoiceValue)}</td>
              <td>{row.taxRate}%</td>
              <td className="text-right">{money(row.taxableValue)}</td>
              <td className="text-right">{money(row.igst)}</td>
              <td className="text-right">{money(row.cgst)}</td>
              <td className="text-right">{money(row.sgst)}</td>
            </tr>
          ))}
          {!rows.length ? <tr><td colSpan={showGstin ? 11 : 10} className="text-center text-muted">None.</td></tr> : null}
        </tbody>
      </table>
    </section>
  );
}
