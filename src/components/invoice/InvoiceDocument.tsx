import { amountInWords, invoiceTitle, taxSummaryByRate } from "../../lib/invoiceMath";
import { displayDate, money } from "../../lib/formatters";
import { stateLabel } from "../../lib/states";
import type { InvoiceDetail, Settings } from "../../types";

export interface DocumentAssets {
  logoUrl: string;
  signatureUrl: string;
  upiQrUrl: string;
}

const COMPOSITION_DECLARATION = "Composition taxable person, not eligible to collect tax on supplies";

function hasLegacyTaxOnly(invoice: InvoiceDetail) {
  return invoice.taxAmount > 0 && invoice.cgstAmount === 0 && invoice.sgstAmount === 0 && invoice.igstAmount === 0;
}

export function InvoiceDocument({ invoice, settings, assets }: { invoice: InvoiceDetail; settings: Settings; assets: DocumentAssets }) {
  const isTaxInvoice = invoice.invoiceType === "tax_invoice";
  const isBillOfSupply = invoice.invoiceType === "bill_of_supply";
  const showHsn = invoice.items.some((item) => item.hsnCode);
  const showDiscount = invoice.items.some((item) => item.discountAmount > 0);
  const showTax = isTaxInvoice && invoice.items.some((item) => item.taxRate > 0);
  const taxRows = showTax ? taxSummaryByRate(invoice.items, invoice.isInterstate) : [];
  const businessName = settings.businessName?.trim() || "Billwise";
  const watermarkText = businessName;
  const useLogoWatermark = settings.watermarkEnabled && settings.watermarkType === "business_logo" && Boolean(assets.logoUrl);
  const refunded = invoice.creditNotes.filter((note) => note.settlement === "refund").reduce((sum, note) => sum + note.amount, 0);
  const credited = invoice.creditNotes.filter((note) => note.settlement === "customer_credit").reduce((sum, note) => sum + note.amount, 0);
  const cancelled = invoice.status === "cancelled";

  return (
    <div className="invoice-document">
      {settings.watermarkEnabled ? (
        <div className={`invoice-watermark ${useLogoWatermark ? "invoice-watermark-logo" : "invoice-watermark-text"}`} aria-hidden>
          {useLogoWatermark ? <img src={assets.logoUrl} alt="" /> : watermarkText}
        </div>
      ) : null}
      {cancelled ? <div className="invoice-cancelled-stamp" aria-hidden>Cancelled</div> : null}

      <div className="invoice-brand-row">
        <div className="invoice-brand">
          {assets.logoUrl ? (
            <img className="invoice-logo" src={assets.logoUrl} alt={`${businessName} logo`} />
          ) : (
            <div className="invoice-logo-fallback">{businessName.slice(0, 2).toUpperCase()}</div>
          )}
          <div>
            <h2>{businessName}</h2>
            <p className="whitespace-pre-line">{settings.businessAddress}</p>
            <p>{[settings.businessPhone, settings.businessEmail].filter(Boolean).join(" | ")}</p>
            {settings.gstRegistration !== "unregistered" && settings.businessGstin ? <p>GSTIN: <strong>{settings.businessGstin}</strong></p> : null}
            {settings.gstRegistration !== "unregistered" && settings.businessState ? <p>State: {stateLabel(settings.businessState)}</p> : null}
          </div>
        </div>
        <div className="invoice-title-block">
          <p>{invoiceTitle(invoice.invoiceType)}</p>
          <h1>{invoice.invoiceNumber}</h1>
          {isBillOfSupply ? <p className="invoice-declaration">{COMPOSITION_DECLARATION}</p> : null}
        </div>
      </div>

      <div className="invoice-info-grid">
        <div>
          <p className="invoice-eyebrow">Bill to</p>
          <h3>{invoice.customerNameSnapshot}</h3>
          <p className="whitespace-pre-line">{invoice.customerAddressSnapshot}</p>
          <p>{invoice.customerPhoneSnapshot}</p>
          {invoice.customerGstinSnapshot ? <p>GSTIN: <strong>{invoice.customerGstinSnapshot}</strong></p> : null}
          {invoice.customerStateSnapshot && isTaxInvoice ? <p>State: {stateLabel(invoice.customerStateSnapshot)}</p> : null}
        </div>
        <div className="invoice-meta">
          <Meta label="Invoice date" value={displayDate(invoice.invoiceDate)} />
          {invoice.dueDate ? <Meta label="Due date" value={displayDate(invoice.dueDate)} /> : null}
          {isTaxInvoice && invoice.placeOfSupply ? <Meta label="Place of supply" value={stateLabel(invoice.placeOfSupply)} /> : null}
          <Meta label="Status" value={cancelled ? "Cancelled" : invoice.isOverdue ? `Overdue · ${invoice.status}` : invoice.status} />
          <Meta label="Balance due" value={money(cancelled ? 0 : invoice.balanceAmount)} strong />
        </div>
      </div>

      <table className="invoice-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Item</th>
            {showHsn ? <th>HSN/SAC</th> : null}
            <th>Qty</th>
            <th>Rate</th>
            {showDiscount ? <th>Discount</th> : null}
            {showTax ? <th>Taxable</th> : null}
            {showTax ? <th>Tax</th> : null}
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          {invoice.items.map((item, index) => (
            <tr key={item.id}>
              <td>{index + 1}</td>
              <td>
                <strong>{item.itemName}</strong>
                {item.description ? <span>{item.description}</span> : null}
              </td>
              {showHsn ? <td>{item.hsnCode}</td> : null}
              <td>{item.quantity} {item.unit}</td>
              <td>{money(item.unitPrice)}</td>
              {showDiscount ? <td>{money(item.discountAmount)}</td> : null}
              {showTax ? <td>{money(item.taxableAmount)}</td> : null}
              {showTax ? <td>{money(item.taxAmount)}<span>{item.taxRate}%</span></td> : null}
              <td>{money(item.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {taxRows.length && !hasLegacyTaxOnly(invoice) ? (
        <table className="invoice-tax-summary">
          <thead>
            <tr>
              <th>Tax rate</th>
              <th>Taxable value</th>
              {invoice.isInterstate ? <th>IGST</th> : <><th>CGST</th><th>SGST</th></>}
              <th>Total tax</th>
            </tr>
          </thead>
          <tbody>
            {taxRows.map((row) => (
              <tr key={row.rate}>
                <td>{row.rate}%</td>
                <td>{money(row.taxable)}</td>
                {invoice.isInterstate ? <td>{money(row.igst)}</td> : <><td>{money(row.cgst)} <span>({row.rate / 2}%)</span></td><td>{money(row.sgst)} <span>({row.rate / 2}%)</span></td></>}
                <td>{money(row.tax)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      <div className="invoice-bottom-grid">
        <div className="space-y-4">
          <div className="invoice-notes">
            <p className="invoice-eyebrow">Amount in words</p>
            <p><strong>{amountInWords(invoice.totalAmount, settings.currency)}</strong></p>
          </div>
          <div className="invoice-notes">
            <p className="invoice-eyebrow">Notes</p>
            <p className="whitespace-pre-line">{invoice.notes || settings.defaultInvoiceNotes || "Thank you for your business."}</p>
          </div>
          {settings.bankDetails || (assets.upiQrUrl && !cancelled) ? (
            <div className="invoice-payment-info">
              {settings.bankDetails ? (
                <div>
                  <p className="invoice-eyebrow">Bank details</p>
                  <p className="whitespace-pre-line">{settings.bankDetails}</p>
                </div>
              ) : null}
              {assets.upiQrUrl && !cancelled ? (
                <div className="invoice-upi">
                  <img src={assets.upiQrUrl} alt="UPI payment QR code" />
                  <p>Scan to pay {money(invoice.balanceAmount)}<br />UPI: {settings.upiId}</p>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <div>
          <div className="invoice-total-card">
            <Line label="Subtotal" value={money(invoice.subtotal)} />
            {invoice.discountAmount > 0 ? <Line label="Discount" value={`− ${money(invoice.discountAmount)}`} /> : null}
            {showTax ? <Line label="Taxable value" value={money(invoice.taxableAmount)} /> : null}
            {showTax && hasLegacyTaxOnly(invoice) ? <Line label="Tax" value={money(invoice.taxAmount)} /> : null}
            {invoice.cgstAmount > 0 ? <Line label="CGST" value={money(invoice.cgstAmount)} /> : null}
            {invoice.sgstAmount > 0 ? <Line label="SGST" value={money(invoice.sgstAmount)} /> : null}
            {invoice.igstAmount > 0 ? <Line label="IGST" value={money(invoice.igstAmount)} /> : null}
            {invoice.roundOff !== 0 ? <Line label="Round off" value={money(invoice.roundOff)} /> : null}
            <Line label="Total" value={money(invoice.totalAmount)} strong />
            {invoice.paidAmount > 0 ? <Line label="Paid" value={money(invoice.paidAmount)} /> : null}
            {refunded > 0 ? <Line label="Refunded" value={money(refunded)} /> : null}
            {credited > 0 ? <Line label="Kept as credit" value={money(credited)} /> : null}
            <Line label="Balance due" value={money(cancelled ? 0 : invoice.balanceAmount)} strong />
          </div>
          <div className="invoice-signature">
            <p>For {businessName}</p>
            {assets.signatureUrl ? <img src={assets.signatureUrl} alt="Authorised signature" /> : <div className="invoice-signature-space" />}
            <p className="invoice-eyebrow">Authorised signatory</p>
          </div>
        </div>
      </div>

      {settings.invoiceTerms ? (
        <div className="invoice-terms">
          <p className="invoice-eyebrow">Terms &amp; conditions</p>
          <p className="whitespace-pre-line">{settings.invoiceTerms}</p>
        </div>
      ) : null}

      <div className="invoice-footer">
        <span>{businessName}</span>
        <span>{isTaxInvoice ? "This is a computer-generated tax invoice." : settings.businessEmail || settings.businessPhone || "Generated with Billwise"}</span>
      </div>
    </div>
  );
}

export function ThermalReceipt({ invoice, settings, assets }: { invoice: InvoiceDetail; settings: Settings; assets: DocumentAssets }) {
  const isTaxInvoice = invoice.invoiceType === "tax_invoice";
  const businessName = settings.businessName?.trim() || "Billwise";
  const cancelled = invoice.status === "cancelled";
  return (
    <div className="receipt">
      <div className="receipt-center">
        <strong className="receipt-business">{businessName}</strong>
        {settings.businessAddress ? <div className="whitespace-pre-line">{settings.businessAddress}</div> : null}
        {settings.businessPhone ? <div>{settings.businessPhone}</div> : null}
        {settings.gstRegistration !== "unregistered" && settings.businessGstin ? <div>GSTIN: {settings.businessGstin}</div> : null}
        <div className="receipt-title">{cancelled ? "CANCELLED " : ""}{invoiceTitle(invoice.invoiceType).toUpperCase()}</div>
        {invoice.invoiceType === "bill_of_supply" ? <div className="receipt-small">{COMPOSITION_DECLARATION}</div> : null}
      </div>
      <div className="receipt-rule" />
      <div className="receipt-row"><span>No: {invoice.invoiceNumber}</span><span>{displayDate(invoice.invoiceDate)}</span></div>
      <div>To: {invoice.customerNameSnapshot}</div>
      {invoice.customerGstinSnapshot ? <div>GSTIN: {invoice.customerGstinSnapshot}</div> : null}
      <div className="receipt-rule" />
      {invoice.items.map((item) => (
        <div key={item.id} className="receipt-item">
          <div>{item.itemName}{item.hsnCode ? ` (${item.hsnCode})` : ""}</div>
          <div className="receipt-row">
            <span>{item.quantity} × {money(item.unitPrice)}{item.discountAmount > 0 ? ` − ${money(item.discountAmount)}` : ""}{isTaxInvoice && item.taxRate ? ` +${item.taxRate}%` : ""}</span>
            <span>{money(item.lineTotal)}</span>
          </div>
        </div>
      ))}
      <div className="receipt-rule" />
      {isTaxInvoice ? <div className="receipt-row"><span>Taxable</span><span>{money(invoice.taxableAmount)}</span></div> : null}
      {invoice.cgstAmount > 0 ? <div className="receipt-row"><span>CGST</span><span>{money(invoice.cgstAmount)}</span></div> : null}
      {invoice.sgstAmount > 0 ? <div className="receipt-row"><span>SGST</span><span>{money(invoice.sgstAmount)}</span></div> : null}
      {invoice.igstAmount > 0 ? <div className="receipt-row"><span>IGST</span><span>{money(invoice.igstAmount)}</span></div> : null}
      {invoice.roundOff !== 0 ? <div className="receipt-row"><span>Round off</span><span>{money(invoice.roundOff)}</span></div> : null}
      <div className="receipt-row receipt-total"><span>TOTAL</span><span>{money(invoice.totalAmount)}</span></div>
      {invoice.paidAmount > 0 ? <div className="receipt-row"><span>Paid</span><span>{money(invoice.paidAmount)}</span></div> : null}
      <div className="receipt-row"><span>Balance</span><span>{money(cancelled ? 0 : invoice.balanceAmount)}</span></div>
      <div className="receipt-small">{amountInWords(invoice.totalAmount, settings.currency)}</div>
      {assets.upiQrUrl && !cancelled ? (
        <div className="receipt-center">
          <img className="receipt-qr" src={assets.upiQrUrl} alt="UPI payment QR code" />
          <div className="receipt-small">Scan to pay via UPI</div>
        </div>
      ) : null}
      <div className="receipt-rule" />
      <div className="receipt-center">{invoice.notes || settings.defaultInvoiceNotes || "Thank you! Visit again."}</div>
    </div>
  );
}

function Meta({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return <div><span>{label}</span><strong className={strong ? "text-brand" : ""}>{value}</strong></div>;
}

function Line({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return <div className={`flex justify-between gap-6 py-0.5 ${strong ? "border-t border-line pt-2 text-base font-bold" : ""}`}><span>{label}</span><span>{value}</span></div>;
}
