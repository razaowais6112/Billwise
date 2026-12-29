import { Image, Save, Upload, X } from "lucide-react";
import { ChangeEvent, FormEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { NumberField } from "../components/common/NumberField";
import { PageHeader } from "../components/common/PageHeader";
import { errorMessage, setCurrency } from "../lib/formatters";
import { INDIAN_STATES, stateFromGstin } from "../lib/states";
import { api } from "../lib/tauri";
import type { GstRegistration, PrintSize, Settings } from "../types";

const REGISTRATIONS: Array<{ value: GstRegistration; title: string; detail: string }> = [
  { value: "unregistered", title: "Not registered", detail: "No GSTIN. Bills are plain invoices with no GST charged." },
  { value: "composition", title: "Composition scheme", detail: "Has a GSTIN but can't collect GST. Bills print as \"Bill of Supply\"." },
  { value: "regular", title: "Regular GST", detail: "Charges GST. Tax invoices show HSN, CGST/SGST or IGST and a tax summary." }
];

export function SettingsPage() {
  const [settings, setSettings] = useState<Settings>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    void api.getSettings().then(setSettings);
  }, []);

  if (!settings) return <div className="panel p-4">Loading settings...</div>;
  const set = (patch: Partial<Settings>) => setSettings({ ...settings, ...patch });
  const registered = settings.gstRegistration !== "unregistered";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setMessage("");
    setError("");
    try {
      const saved = await api.updateSettings(settings);
      setSettings(saved);
      setCurrency(saved.currency);
      setMessage("Settings saved.");
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <>
      <PageHeader title="Settings" description="Business profile, GST registration, invoice numbering and what prints on your invoices." />
      <form className="grid max-w-6xl gap-5 xl:grid-cols-[1fr_320px]" onSubmit={submit}>
        <div className="space-y-5">
          <Section title="Business">
            <div className="grid gap-3 md:grid-cols-2">
              <Input label="business name" value={settings.businessName} onChange={(businessName) => set({ businessName })} />
              <Input label="phone" value={settings.businessPhone} onChange={(businessPhone) => set({ businessPhone })} />
              <Input label="email" value={settings.businessEmail} onChange={(businessEmail) => set({ businessEmail })} />
              <Input label="tagline (under the name on invoices)" value={settings.businessTagline} placeholder="Reliability defined • Drone repair & service" onChange={(businessTagline) => set({ businessTagline })} />
              <Input label="owner's name (optional, shown on parcel slips)" value={settings.businessOwnerName} onChange={(businessOwnerName) => set({ businessOwnerName })} />
            </div>
            <label className="mt-3 block"><span className="label">business address</span><textarea className="field mt-1 min-h-20" value={settings.businessAddress ?? ""} onChange={(e) => set({ businessAddress: e.target.value })} /></label>
          </Section>

          <Section title="GST">
            <div className="grid gap-2 md:grid-cols-3">
              {REGISTRATIONS.map((option) => (
                <label key={option.value} className={`cursor-pointer rounded-md border p-3 text-sm ${settings.gstRegistration === option.value ? "border-brand bg-brand/5" : "border-line"}`}>
                  <span className="flex items-center gap-2 font-semibold">
                    <input type="radio" name="gstRegistration" checked={settings.gstRegistration === option.value} onChange={() => set({ gstRegistration: option.value })} />
                    {option.title}
                  </span>
                  <span className="mt-1 block text-muted">{option.detail}</span>
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted">Registration is usually required above ₹40 lakh turnover for goods or ₹20 lakh for services (lower in special-category states), or when selling goods to other states. Check with your CA.</p>
            {registered ? (
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <Input
                  label="GSTIN"
                  value={settings.businessGstin}
                  maxLength={15}
                  onChange={(value) => {
                    const businessGstin = value.toUpperCase();
                    set({ businessGstin, businessState: stateFromGstin(businessGstin) || settings.businessState });
                  }}
                />
                <label>
                  <span className="label">business state</span>
                  <select className="field mt-1" value={settings.businessState ?? ""} onChange={(e) => set({ businessState: e.target.value })}>
                    <option value="">Choose state</option>
                    {INDIAN_STATES.map((state) => <option key={state.code} value={state.code}>{state.code} · {state.name}</option>)}
                  </select>
                </label>
              </div>
            ) : null}
            {settings.gstRegistration === "regular" ? (
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <label><span className="label">default GST rate for new rows</span><NumberField min={0} max={100} step={0.01} value={settings.defaultTaxRate} onChange={(defaultTaxRate) => set({ defaultTaxRate })} /></label>
                <div className="space-y-2 pt-5 text-sm">
                  <Check checked={settings.taxEnabled} onChange={(taxEnabled) => set({ taxEnabled })}>Apply the default rate to manual items</Check>
                  <Check checked={settings.pricesIncludeTax} onChange={(pricesIncludeTax) => set({ pricesIncludeTax })}>Prices already include GST (MRP-style)</Check>
                </div>
              </div>
            ) : null}
          </Section>

          <Section title="Invoices">
            <div className="grid gap-3 md:grid-cols-3">
              <Input label="invoice prefix" value={settings.invoicePrefix} onChange={(invoicePrefix) => set({ invoicePrefix })} />
              <label><span className="label">next invoice number</span><NumberField min={1} step={1} value={settings.nextInvoiceNumber} onChange={(nextInvoiceNumber) => set({ nextInvoiceNumber })} /></label>
              <Input label="currency" value={settings.currency} maxLength={3} onChange={(currency) => set({ currency: currency.toUpperCase() })} />
              <Input label="credit note prefix" value={settings.creditNotePrefix} onChange={(creditNotePrefix) => set({ creditNotePrefix })} />
              <label><span className="label">next credit note number</span><NumberField min={1} step={1} value={settings.nextCreditNoteNumber} onChange={(nextCreditNoteNumber) => set({ nextCreditNoteNumber })} /></label>
              <label><span className="label">payment due after (days)</span><NumberField min={0} max={365} step={1} value={settings.defaultDueDays} placeholder="0 = no due date" onChange={(defaultDueDays) => set({ defaultDueDays: Math.round(defaultDueDays) })} /></label>
              <label>
                <span className="label">default paper size</span>
                <select className="field mt-1" value={settings.printSize} onChange={(e) => set({ printSize: e.target.value as PrintSize })}>
                  <option value="a4">A4</option>
                  <option value="thermal80">Thermal 80 mm</option>
                  <option value="thermal58">Thermal 58 mm</option>
                </select>
              </label>
              <div className="pt-6 text-sm md:col-span-2"><Check checked={settings.roundOffEnabled} onChange={(roundOffEnabled) => set({ roundOffEnabled })}>Round totals to the nearest whole amount (shows a round-off line)</Check></div>
            </div>
            <label className="mt-3 block"><span className="label">default invoice notes</span><textarea className="field mt-1 min-h-16" value={settings.defaultInvoiceNotes ?? ""} onChange={(e) => set({ defaultInvoiceNotes: e.target.value })} /></label>
            <label className="mt-3 block"><span className="label">terms &amp; conditions (printed at the bottom)</span><textarea className="field mt-1 min-h-16" placeholder="Goods once sold will not be taken back…" value={settings.invoiceTerms ?? ""} onChange={(e) => set({ invoiceTerms: e.target.value })} /></label>
          </Section>

          <Section title="Getting paid">
            <div className="grid gap-3 md:grid-cols-2">
              <label><span className="label">bank details</span><textarea className="field mt-1 min-h-24" placeholder={"Bank: …\nA/c no: …\nIFSC: …"} value={settings.bankDetails ?? ""} onChange={(e) => set({ bankDetails: e.target.value })} /></label>
              <div>
                <Input label="UPI ID" value={settings.upiId} placeholder="yourname@okbank" onChange={(upiId) => set({ upiId })} />
                <p className="mt-2 text-xs text-muted">With a UPI ID set and currency INR, unpaid invoices print a QR code for the balance due.</p>
              </div>
            </div>
          </Section>
        </div>

        <aside className="space-y-5">
          <AssetPanel kind="logo" title="Business logo" path={settings.logoPath} onChange={setSettings} onError={setError} />
          <section className="panel p-4">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={settings.watermarkEnabled} onChange={(event) => set({ watermarkEnabled: event.target.checked })} />
              Enable invoice watermark
            </label>
            {settings.watermarkEnabled && settings.logoPath ? (
              <label className="mt-3 block">
                <span className="label">watermark source</span>
                <select className="field mt-1" value={settings.watermarkType} onChange={(event) => set({ watermarkType: event.target.value as Settings["watermarkType"] })}>
                  <option value="business_logo">Business logo</option>
                  <option value="business_name">Business name</option>
                </select>
              </label>
            ) : null}
            {settings.watermarkEnabled && !settings.logoPath ? <p className="mt-2 text-sm text-muted">Business name will be used as the watermark.</p> : null}
          </section>
          <AssetPanel kind="signature" title="Signature / stamp" path={settings.signaturePath} onChange={setSettings} onError={setError} />
        </aside>

        <div className="xl:col-span-2">
          {message ? <p className="text-sm text-positive">{message}</p> : null}
          {error ? <p className="text-sm text-danger">{error}</p> : null}
          <button className="btn btn-primary mt-4" type="submit"><Save size={16} /> Save Settings</button>
        </div>
      </form>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="panel p-4">
      <h2 className="mb-3 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return <label className="flex items-center gap-2"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {children}</label>;
}

function Input({ label, value, onChange, maxLength, placeholder }: { label: string; value?: string; onChange: (value: string) => void; maxLength?: number; placeholder?: string }) {
  return <label><span className="label">{label}</span><input className="field mt-1" value={value ?? ""} maxLength={maxLength} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} /></label>;
}

function AssetPanel({
  kind,
  title,
  path,
  onChange,
  onError
}: {
  kind: "logo" | "signature";
  title: string;
  path?: string;
  onChange: (settings: Settings) => void;
  onError: (message: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const url = useMemo(() => api.assetUrl(path), [path]);
  // Bust the webview cache when a new image replaces one with the same file name.
  const [version, setVersion] = useState(0);

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      onChange(await api.saveBusinessAsset(kind, file.name, bytes));
      setVersion((v) => v + 1);
    } catch (error) {
      onError(errorMessage(error));
    }
  }

  async function remove() {
    try {
      onChange(await api.removeBusinessAsset(kind));
    } catch (error) {
      onError(errorMessage(error));
    }
  }

  return (
    <section className="panel p-4">
      <h2 className="mb-3 flex items-center gap-2 font-semibold"><Image size={18} /> {title}</h2>
      <input ref={inputRef} className="hidden" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={upload} />
      <div className="flex h-28 items-center justify-center rounded-md border border-dashed border-line bg-surface">
        {url ? <img className="max-h-24 max-w-56 object-contain" src={`${url}?v=${version}`} alt={`${title} preview`} /> : <p className="text-sm text-muted">None selected</p>}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button className="btn" type="button" onClick={() => inputRef.current?.click()}><Upload size={16} /> {url ? "Replace" : "Upload"}</button>
        <button className="btn" type="button" onClick={remove} disabled={!path}><X size={16} /> Remove</button>
      </div>
    </section>
  );
}
