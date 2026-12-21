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

  const tagline = settings.businessTagline?.trim();
  const contact = [settings.businessPhone, settings.businessEmail].filter(Boolean);
  const notes = invoice.notes || settings.defaultInvoiceNotes;
  const balance = cancelled ? 0 : invoice.balanceAmount;

  return (
    <div className="invoice-document">
      <div className="invoice-topbar" aria-hidden />
      {settings.watermarkEnabled ? (
        <div className={`invoice-watermark ${useLogoWatermark ? "invoice-watermark-logo" : "invoice-watermark-text"}`} aria-hidden>
          {useLogoWatermark ? <img src={assets.logoUrl} alt="" /> : watermarkText}
        </div>
      ) : null}
      {cancelled ? <div className="invoice-cancelled-stamp" aria-hidden>Cancelled</div> : null}

      <div className="invoice-brand-row">
        <div className="invoice-brand">
          <div className="invoice-name-line">
            {assets.logoUrl ? <img className="invoice-logo" src={assets.logoUrl} alt={`${businessName} logo`} /> : null}
            <h2>{businessName}</h2>
          </div>
          {tagline ? <p className="invoice-tagline">{tagline}</p> : null}
          {settings.businessAddress ? <p className="whitespace-pre-line">{settings.businessAddress}</p> : null}
          {contact.length ? (
            <p>
              {settings.businessPhone ? <>Phone: {settings.businessPhone}</> : null}
              {contact.length > 1 ? <span className="invoice-sep">|</span> : null}
              {settings.businessEmail ? <>Email: {settings.businessEmail}</> : null}
            </p>
          ) : null}
          {settings.gstRegistration !== "unregistered" && settings.businessGstin ? <p>GSTIN: <strong>{settings.businessGstin}</strong></p> : null}
          {settings.gstRegistration !== "unregistered" && settings.businessState ? <p>State: {stateLabel(settings.businessState)}</p> : null}
        </div>
        <div className="invoice-title-block">
          <h1>{invoiceTitle(invoice.invoiceType)}</h1>
          <dl className="invoice-meta">
            <Meta label="Invoice No" value={invoice.invoiceNumber} />
            <Meta label="Invoice Date" value={displayDate(invoice.invoiceDate)} />
            {invoice.dueDate ? <Meta label="Due Date" value={displayDate(invoice.dueDate)} /> : null}
            {isTaxInvoice && invoice.placeOfSupply ? <Meta label="Place of Supply" value={stateLabel(invoice.placeOfSupply)} /> : null}
          </dl>
          {isBillOfSupply ? <p className="invoice-declaration">{COMPOSITION_DECLARATION}</p> : null}
        </div>
      </div>

      <div className="invoice-bill-to">
        <p className="invoice-eyebrow invoice-accent">Bill to:</p>
        <h3>{invoice.customerNameSnapshot}</h3>
        {invoice.customerAddressSnapshot ? <p className="whitespace-pre-line">{invoice.customerAddressSnapshot}</p> : null}
        {invoice.customerPhoneSnapshot ? <p>Phone: {invoice.customerPhoneSnapshot}</p> : null}
        {invoice.customerGstinSnapshot ? <p>GSTIN: <strong>{invoice.customerGstinSnapshot}</strong></p> : null}
        {invoice.customerStateSnapshot && isTaxInvoice ? <p>State: {stateLabel(invoice.customerStateSnapshot)}</p> : null}
      </div>

      <table className="invoice-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Item &amp; Description</th>
            {showHsn ? <th>HSN/SAC</th> : null}
            <th>Qty</th>
            <th>Rate ({settings.currency})</th>
            {showDiscount ? <th>Discount</th> : null}
            {showTax ? <th>Taxable</th> : null}
            {showTax ? <th>Tax</th> : null}
            <th>Amount ({settings.currency})</th>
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
              <td className="invoice-amount">{money(item.lineTotal)}</td>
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
        <div className="invoice-bottom-left">
          <div>
            <p className="invoice-eyebrow">Amount in words</p>
            <p className="invoice-words">{amountInWords(invoice.totalAmount, settings.currency)}</p>
          </div>
          {notes ? (
            <div>
              <p className="invoice-eyebrow">Notes</p>
              <p className="whitespace-pre-line">{notes}</p>
            </div>
          ) : null}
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
        <div className="invoice-totals">
          <Line label="Subtotal:" value={money(invoice.subtotal)} />
          {invoice.discountAmount > 0 ? <Line label="Discount:" value={`− ${money(invoice.discountAmount)}`} /> : null}
          {showTax ? <Line label="Taxable value:" value={money(invoice.taxableAmount)} /> : null}
          {showTax && hasLegacyTaxOnly(invoice) ? <Line label="Tax:" value={money(invoice.taxAmount)} /> : null}
          {invoice.cgstAmount > 0 ? <Line label="CGST:" value={money(invoice.cgstAmount)} /> : null}
          {invoice.sgstAmount > 0 ? <Line label="SGST:" value={money(invoice.sgstAmount)} /> : null}
          {invoice.igstAmount > 0 ? <Line label="IGST:" value={money(invoice.igstAmount)} /> : null}
          {invoice.roundOff !== 0 ? <Line label="Round off:" value={money(invoice.roundOff)} /> : null}
          <Line label="TOTAL:" value={money(invoice.totalAmount)} variant="total" />
          {invoice.paidAmount > 0 ? <Line label="Paid:" value={money(invoice.paidAmount)} /> : null}
          {refunded > 0 ? <Line label="Refunded:" value={money(refunded)} /> : null}
          {credited > 0 ? <Line label="Kept as credit:" value={money(credited)} /> : null}
          <Line label="Balance Due:" value={money(balance)} variant={balance > 0 ? "due" : "settled"} />
        </div>
      </div>

      <div className="invoice-closing">
        <div className="invoice-terms">
          {settings.invoiceTerms ? (
            <>
              <p className="invoice-eyebrow invoice-accent">Terms &amp; Conditions</p>
              <p className="whitespace-pre-line">{settings.invoiceTerms}</p>
            </>
          ) : null}
        </div>
        <div className="invoice-signature">
          <p>For {businessName}</p>
          {assets.signatureUrl ? <img src={assets.signatureUrl} alt="Authorised signature" /> : <div className="invoice-signature-space" />}
          <p className="invoice-signatory">Authorised Signatory</p>
        </div>
      </div>

      <div className="invoice-footer">
        Thank you for choosing {businessName}!
        {contact.length ? <> For queries, contact {contact.join(" or ")}.</> : null}
        {isTaxInvoice ? <span>This is a computer-generated tax invoice.</span> : null}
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

function Meta({ label, value }: { label: string; value: string }) {
  return <div><dt>{label}:</dt><dd>{value}</dd></div>;
}

function Line({ label, value, variant }: { label: string; value: string; variant?: "total" | "due" | "settled" }) {
  return <div className={`invoice-total-line ${variant ? `invoice-total-${variant}` : ""}`}><span>{label}</span><span>{value}</span></div>;
}
