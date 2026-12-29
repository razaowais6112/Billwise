import { FileDown, Printer } from "lucide-react";
import { forwardRef, useLayoutEffect, useRef, useState } from "react";
import { addressWithoutPin, findPin } from "../../lib/parcelSlip";
import type { Customer, InvoiceDetail, Settings } from "../../types";

/** Text sizes tried, largest first, until the label's content fits. */
const SLIP_SCALES = [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7];
/** The business name a new database starts with. It is not a real sender name. */
const DEFAULT_BUSINESS_NAME = "Billwise";

interface SlipContent {
  senderOwnerName: string;
  senderName: string;
  senderAddress: string;
  senderPhone: string;
  customerName: string;
  address: string;
  pin: string;
  phone: string;
  invoiceNumber: string;
}

export function ParcelSlipPanel({
  invoice,
  customer,
  settings,
  busy,
  onPrint,
  onSavePdf
}: {
  invoice: InvoiceDetail;
  customer?: Customer;
  settings: Settings;
  busy: boolean;
  onPrint: () => void;
  onSavePdf: (element: HTMLElement) => void;
}) {
  const slipRef = useRef<HTMLDivElement>(null);
  // Only what the user typed is kept, so the customer can still load after the invoice.
  const [edits, setEdits] = useState<{ address?: string; pin?: string; phone?: string }>({});
  const [tooLong, setTooLong] = useState(false);

  const address = edits.address ?? (invoice.customerAddressSnapshot || customer?.address || "");
  const phone = edits.phone ?? (invoice.customerPhoneSnapshot || customer?.phone || "");
  const pin = edits.pin ?? findPin(address);
  const compactPin = pin.replace(/\s/g, "");
  const validPin = /^\d{6}$/.test(compactPin);
  const businessName = settings.businessName?.trim() ?? "";

  const content: SlipContent = {
    senderOwnerName: settings.businessOwnerName?.trim() ?? "",
    senderName: businessName === DEFAULT_BUSINESS_NAME ? "" : businessName,
    senderAddress: settings.businessAddress?.trim() ?? "",
    senderPhone: settings.businessPhone?.trim() ?? "",
    customerName: invoice.customerNameSnapshot,
    address: addressWithoutPin(address, compactPin),
    pin: validPin ? compactPin : pin.trim(),
    phone: phone.trim(),
    invoiceNumber: invoice.invoiceNumber
  };

  // Shrink the text until it fits. Each run starts at full size, so shorter text grows back.
  useLayoutEffect(() => {
    let active = true;
    const fit = () => {
      const slip = slipRef.current;
      // The framed box has a fixed height, so it is the element that overflows.
      const box = slip?.firstElementChild;
      if (!active || !slip || !box) return;
      const fits = SLIP_SCALES.some((scale) => {
        slip.style.setProperty("--slip-scale", String(scale));
        return box.scrollHeight <= box.clientHeight;
      });
      setTooLong(!fits);
    };
    fit();
    // Fonts that arrive late (Indian scripts, for example) change the text height.
    void document.fonts.ready.then(fit);
    document.fonts.addEventListener("loadingdone", fit);
    return () => {
      active = false;
      document.fonts.removeEventListener("loadingdone", fit);
    };
  }, [content.senderOwnerName, content.senderName, content.senderAddress, content.senderPhone, content.customerName, content.address, content.pin, content.phone, content.invoiceNumber]);

  const noAddress = !address.trim();
  const blocked = noAddress || tooLong;
  const warnings = [
    !pin.trim() ? "No PIN code found. Type it above." : !validPin ? "PIN code should be 6 digits." : "",
    !content.phone ? "No customer phone number." : "",
    !content.senderName || !content.senderAddress || !content.senderPhone ? "Add your business name, address and phone in Settings." : ""
  ].filter(Boolean);

  return (
    <section className="parcel-slip-panel panel mb-4 p-4">
      <div className="parcel-slip-layout flex flex-wrap items-start gap-5">
        <div className="no-print min-w-64 flex-1 space-y-3">
          <h2 className="font-semibold">Parcel slip (100 x 150 mm)</h2>
          <label className="block"><span className="label">ship-to address</span><textarea className="field mt-1" rows={4} value={address} onChange={(e) => setEdits({ ...edits, address: e.target.value })} /></label>
          <div className="grid grid-cols-2 gap-2">
            <label><span className="label">PIN code</span><input className="field mt-1" inputMode="numeric" value={pin} onChange={(e) => setEdits({ ...edits, pin: e.target.value })} /></label>
            <label><span className="label">phone</span><input className="field mt-1" value={phone} onChange={(e) => setEdits({ ...edits, phone: e.target.value })} /></label>
          </div>
          {noAddress ? <p className="text-sm text-danger">Add the customer's address to make a slip.</p> : null}
          {tooLong ? <p className="text-sm text-danger">This text is too long for the label. Shorten the address.</p> : null}
          {warnings.map((warning) => <p key={warning} className="text-sm text-warning">{warning}</p>)}
          <p className="text-sm text-muted">Changes here apply to this slip only. Choose your label printer and 100 x 150 mm (4 x 6 in) paper when printing.</p>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-primary" disabled={busy || blocked} onClick={onPrint}><Printer size={16} /> Print slip</button>
            <button className="btn" disabled={busy || blocked} onClick={() => slipRef.current && onSavePdf(slipRef.current)}><FileDown size={16} /> Save slip PDF</button>
          </div>
        </div>
        <div className="parcel-slip-frame max-w-full overflow-x-auto border border-line">
          <ParcelSlip ref={slipRef} content={content} />
        </div>
      </div>
    </section>
  );
}

/** The label itself: this element is what gets printed and captured. No amounts or weight. */
const ParcelSlip = forwardRef<HTMLDivElement, { content: SlipContent }>(function ParcelSlip({ content }, ref) {
  const { senderOwnerName, senderName, senderAddress, senderPhone, customerName, address, pin, phone, invoiceNumber } = content;
  return (
    <div ref={ref} className="parcel-slip">
      <div className="parcel-slip-box">
        {senderOwnerName || senderName || senderAddress || senderPhone ? (
          <div className="parcel-slip-from">
            <p>FROM</p>
            {senderOwnerName ? <p>{senderOwnerName}</p> : null}
            {senderName ? <p className="parcel-slip-sender">{senderName}</p> : null}
            {senderAddress ? <p className="parcel-slip-sender-address">{senderAddress}</p> : null}
            {senderPhone ? <p>Phone: {senderPhone}</p> : null}
          </div>
        ) : null}
        <div className="parcel-slip-to">
          <p className="parcel-slip-to-title">SHIP TO</p>
          <p className="parcel-slip-name">{customerName}</p>
          {address ? <p className="parcel-slip-address">{address}</p> : null}
          {pin ? <p className="parcel-slip-pin">PIN: {pin}</p> : null}
          {phone ? <p className="parcel-slip-phone">Phone: {phone}</p> : null}
        </div>
        <div className="parcel-slip-invoice">
          <p>Invoice No: {invoiceNumber}</p>
        </div>
      </div>
    </div>
  );
});
