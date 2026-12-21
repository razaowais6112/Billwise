import { AlertTriangle, BookmarkPlus, Plus, Save, Trash2 } from "lucide-react";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { addDays, amountInWords, calculateTotals, invoiceTitle } from "../../lib/invoiceMath";
import { errorMessage, money, paymentModeLabel, RECEIPT_MODES, today } from "../../lib/formatters";
import { INDIAN_STATES, stateFromGstin } from "../../lib/states";
import { qty } from "../../lib/stock";
import { api } from "../../lib/tauri";
import type { Customer, InvoiceDetail, InvoiceItemInput, PaymentMode, Product, Settings } from "../../types";
import { NumberField } from "../common/NumberField";
import { ProductPicker } from "./ProductPicker";

type Mode = "create" | "edit" | "duplicate";

const blankItem = (taxRate: number): InvoiceItemInput => ({
  itemName: "",
  hsnCode: "",
  quantity: 1,
  unit: "pcs",
  unitPrice: 0,
  discountAmount: 0,
  taxRate
});

function itemsFrom(invoice: InvoiceDetail): InvoiceItemInput[] {
  return invoice.items.map((item) => ({
    productId: item.productId,
    itemName: item.itemName,
    description: item.description,
    hsnCode: item.hsnCode ?? "",
    quantity: item.quantity,
    unit: item.unit,
    unitPrice: item.unitPrice,
    discountAmount: item.discountAmount,
    taxRate: item.taxRate
  }));
}

export function InvoiceForm({ mode, source }: { mode: Mode; source?: InvoiceDetail }) {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<Settings>();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [customerId, setCustomerId] = useState(source?.customerId ? String(source.customerId) : "");
  const [customerName, setCustomerName] = useState(source?.customerNameSnapshot ?? "");
  const [customerPhone, setCustomerPhone] = useState(source?.customerPhoneSnapshot ?? "");
  const [customerAddress, setCustomerAddress] = useState(source?.customerAddressSnapshot ?? "");
  const [customerGstin, setCustomerGstin] = useState(source?.customerGstinSnapshot ?? "");
  const [customerState, setCustomerState] = useState(source?.customerStateSnapshot ?? "");
  const [placeOfSupply, setPlaceOfSupply] = useState(source?.placeOfSupply ?? "");
  const [invoiceDate, setInvoiceDate] = useState(mode === "edit" && source ? source.invoiceDate : today());
  const [dueDate, setDueDate] = useState(mode === "edit" ? source?.dueDate ?? "" : "");
  const [notes, setNotes] = useState(source?.notes ?? "");
  const [items, setItems] = useState<InvoiceItemInput[]>(source ? itemsFrom(source) : [blankItem(0)]);
  const [initialPayment, setInitialPayment] = useState(0);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>("cash");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  /** "" shows every product; otherwise only products in this category. Remembered for the next invoice. */
  const [category, setCategory] = useState("");

  useEffect(() => {
    void Promise.all([api.getSettings(), api.listCustomers(), api.listProducts()]).then(([settingsRow, customerRows, productRows]) => {
      setSettings(settingsRow);
      setCustomers(customerRows.filter((row) => row.isActive || String(row.id) === customerId));
      const activeProducts = productRows.filter((row) => row.isActive);
      setProducts(activeProducts);
      const remembered = settingsRow.lastInvoiceCategory ?? "";
      if (remembered && activeProducts.some((row) => row.category === remembered)) setCategory(remembered);
      const defaultTax = settingsRow.gstRegistration === "regular" && settingsRow.taxEnabled ? settingsRow.defaultTaxRate : 0;
      if (!source) setItems([blankItem(defaultTax)]);
      if (mode !== "edit" && settingsRow.defaultDueDays > 0) setDueDate(addDays(today(), settingsRow.defaultDueDays));
    });
    // Load once per form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const registration = settings?.gstRegistration ?? "unregistered";
  const isRegular = registration === "regular";
  const showHsn = registration !== "unregistered";
  const defaultTax = isRegular && settings?.taxEnabled ? settings.defaultTaxRate : 0;
  const categories = useMemo(
    () => [...new Set(products.map((p) => p.category?.trim()).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b)),
    [products]
  );
  const selectedCustomer = customers.find((row) => String(row.id) === customerId);
  const effectivePlace = placeOfSupply || customerState || stateFromGstin(customerGstin) || settings?.businessState || "";
  const interstate = isRegular && Boolean(settings?.businessState) && Boolean(effectivePlace) && effectivePlace !== settings?.businessState;

  const totals = useMemo(
    () =>
      calculateTotals(items, {
        applyTax: isRegular,
        inclusive: settings?.pricesIncludeTax ?? false,
        interstate,
        roundOff: settings?.roundOffEnabled ?? true
      }),
    [items, isRegular, settings?.pricesIncludeTax, settings?.roundOffEnabled, interstate]
  );

  /** For tracked products: what's billed on this form vs what's available (this invoice's own earlier quantities count as available when editing). */
  const stockCheck = useMemo(() => {
    const billed = new Map<number, number>();
    for (const item of items) if (item.productId) billed.set(item.productId, (billed.get(item.productId) ?? 0) + (item.quantity || 0));
    const alreadyTaken = new Map<number, number>();
    if (mode === "edit" && source && source.status !== "cancelled") {
      for (const item of source.items) if (item.productId) alreadyTaken.set(item.productId, (alreadyTaken.get(item.productId) ?? 0) + item.quantity);
    }
    const short = new Map<number, { available: number; billed: number; unit: string }>();
    for (const [id, qtyBilled] of billed) {
      const product = products.find((p) => p.id === id);
      if (!product?.trackStock) continue;
      const available = product.stockQty + (alreadyTaken.get(id) ?? 0);
      if (qtyBilled > available + 1e-9) short.set(id, { available, billed: qtyBilled, unit: product.unit });
    }
    return short;
  }, [items, products, mode, source]);

  function selectCustomer(id: string) {
    setCustomerId(id);
    const customer = customers.find((row) => row.id === Number(id));
    setCustomerName(customer?.name ?? "");
    setCustomerPhone(customer?.phone ?? "");
    setCustomerAddress(customer?.address ?? "");
    setCustomerGstin(customer?.gstin ?? "");
    setCustomerState(customer?.state ?? "");
    setPlaceOfSupply("");
    if (!customer && paymentMode === "customer_credit") setPaymentMode("cash");
  }

  function updateItem(index: number, patch: Partial<InvoiceItemInput>) {
    setItems((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function selectProduct(index: number, id: string) {
    const product = products.find((row) => row.id === Number(id));
    if (!product) return updateItem(index, { productId: undefined });
    updateItem(index, {
      productId: product.id,
      itemName: product.name,
      // Shown under the item name on the printed invoice; falls back to the category (e.g. "Mini 4").
      description: product.description || product.category,
      hsnCode: product.hsnCode ?? "",
      unit: product.unit,
      unitPrice: product.price,
      taxRate: isRegular ? product.taxRate : 0
    });
  }

  function changeCategory(value: string) {
    setCategory(value);
    void api.setInvoiceCategory(value).catch(() => undefined);
  }

  /** Products offered in a row: the chosen category, plus whatever the row already has selected. */
  function productOptions(selectedId?: number) {
    if (!category) return products;
    return products.filter((p) => p.category === category || p.id === selectedId);
  }

  /** Quick-add: store a manually typed item in the catalogue and link this row to it. */
  async function saveAsProduct(index: number) {
    const item = items[index];
    setMessage("");
    try {
      const product = await api.createProduct({
        name: item.itemName.trim(),
        description: item.description,
        hsnCode: item.hsnCode?.trim() || undefined,
        unit: item.unit,
        price: item.unitPrice,
        taxRate: item.taxRate,
        type: "product",
        category: category || undefined
      });
      setProducts((rows) => [...rows, product].sort((a, b) => a.name.localeCompare(b.name)));
      updateItem(index, { productId: product.id });
    } catch (err) {
      setMessage(errorMessage(err));
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage("");
    if (!customerName.trim()) return setMessage("Customer name is required.");
    if (items.some((item) => !item.itemName.trim() || item.quantity <= 0)) return setMessage("Every item needs a name and a quantity above zero.");
    if (items.some((item) => item.discountAmount > item.quantity * item.unitPrice)) return setMessage("A discount can't be more than the item's value.");
    if (dueDate && dueDate < invoiceDate) return setMessage("Due date can't be before the invoice date.");
    if (initialPayment > totals.total) return setMessage("Advance payment cannot exceed invoice total.");
    if (paymentMode === "customer_credit" && initialPayment > (selectedCustomer?.availableCredit ?? 0)) {
      return setMessage("Advance is more than the customer's available credit.");
    }
    const input = {
      customerId: customerId ? Number(customerId) : undefined,
      customerName,
      customerPhone,
      customerAddress,
      customerGstin: customerGstin.trim() || undefined,
      customerState: customerState || undefined,
      placeOfSupply: placeOfSupply || undefined,
      invoiceDate,
      dueDate: dueDate || undefined,
      notes,
      items: items.map((item) => ({ ...item, hsnCode: item.hsnCode?.trim() || undefined, taxRate: isRegular ? item.taxRate : 0 })),
      initialPayment: mode !== "edit" && initialPayment > 0 ? { amount: initialPayment, paymentMode, paymentDate: invoiceDate } : undefined
    };
    setSaving(true);
    try {
      const invoice = mode === "edit" && source ? await api.updateInvoice(source.id, input) : await api.createInvoice(input);
      navigate(`/invoices/${invoice.id}`);
    } catch (err) {
      setMessage(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  if (!settings) return <div className="panel p-4">Loading...</div>;

  // Built at runtime, so it has to be an inline style (Tailwind only sees literal class names).
  const gridStyle = { gridTemplateColumns: ["1.3fr", "1.2fr", showHsn ? "90px" : "", "72px", "90px", "84px", isRegular ? "68px" : "", "96px", "40px"].filter(Boolean).join(" ") };

  return (
    <form className="grid gap-5 xl:grid-cols-[1fr_340px]" onSubmit={submit}>
      <div className="space-y-5">
        <section className="panel p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">Customer</h2>
            <span className="text-xs font-semibold uppercase text-muted">{invoiceTitle(registration === "regular" ? "tax_invoice" : registration === "composition" ? "bill_of_supply" : "invoice")}</span>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <label>
              <span className="label">existing customer</span>
              <select className="field mt-1" value={customerId} onChange={(e) => selectCustomer(e.target.value)}>
                <option value="">Walk-in customer</option>
                {customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.name}
                    {customer.outstandingBalance > 0 ? ` · ${money(customer.outstandingBalance)} due` : ""}
                    {customer.availableCredit > 0 ? ` · ${money(customer.availableCredit)} credit` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label><span className="label">customer name</span><input className="field mt-1" value={customerName} onChange={(e) => setCustomerName(e.target.value)} /></label>
            <label><span className="label">phone</span><input className="field mt-1" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} /></label>
            <label>
              <span className="label">customer GSTIN</span>
              <input
                className="field mt-1"
                placeholder="Optional, for B2B invoices"
                maxLength={15}
                value={customerGstin}
                onChange={(e) => {
                  const gstin = e.target.value.toUpperCase();
                  setCustomerGstin(gstin);
                  if (!customerState && stateFromGstin(gstin)) setCustomerState(stateFromGstin(gstin));
                }}
              />
            </label>
            {isRegular ? (
              <>
                <label>
                  <span className="label">customer state</span>
                  <select className="field mt-1" value={customerState} onChange={(e) => setCustomerState(e.target.value)}>
                    <option value="">Not set (same as business)</option>
                    {INDIAN_STATES.map((state) => <option key={state.code} value={state.code}>{state.code} · {state.name}</option>)}
                  </select>
                </label>
                <label>
                  <span className="label">place of supply</span>
                  <select className="field mt-1" value={placeOfSupply} onChange={(e) => setPlaceOfSupply(e.target.value)}>
                    <option value="">Customer's state (default)</option>
                    {INDIAN_STATES.map((state) => <option key={state.code} value={state.code}>{state.code} · {state.name}</option>)}
                  </select>
                </label>
              </>
            ) : null}
          </div>
          <label className="mt-3 block"><span className="label">address</span><textarea className="field mt-1 min-h-16" value={customerAddress} onChange={(e) => setCustomerAddress(e.target.value)} /></label>
          {isRegular ? (
            <p className="mt-2 text-xs text-muted">
              {interstate ? "Inter-state supply: IGST will be charged." : "Intra-state supply: CGST + SGST will be charged."}
            </p>
          ) : null}
        </section>

        <section className="panel">
          <div className="flex items-center justify-between border-b border-line p-4">
            <h2 className="font-semibold">Items</h2>
            <div className="flex items-center gap-2">
              {categories.length ? (
                <label className="flex items-center gap-2 text-sm">
                  <span className="label">category</span>
                  <select className="field w-48" value={category} onChange={(e) => changeCategory(e.target.value)} aria-label="Category" title="Only products in this category are listed. Stays selected for the next invoice.">
                    <option value="">All categories</option>
                    {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
              ) : null}
              <button type="button" className="btn" onClick={() => setItems([...items, blankItem(defaultTax)])}><Plus size={16} /> Add Row</button>
            </div>
          </div>
          <div className="space-y-3 p-4">
            <div className="grid gap-2 px-3 text-xs font-semibold uppercase text-muted" style={gridStyle}>
              <span>Product</span>
              <span>Item</span>
              {showHsn ? <span>HSN/SAC</span> : null}
              <span>Qty</span>
              <span>Rate</span>
              <span>Discount</span>
              {isRegular ? <span>Tax %</span> : null}
              <span className="text-right">Amount</span>
              <span />
            </div>
            {items.map((item, index) => {
              const lineValue = Math.max(item.quantity * item.unitPrice - item.discountAmount, 0);
              const canSaveAsProduct = !item.productId && item.itemName.trim() !== "" && !products.some((p) => p.name.trim().toLowerCase() === item.itemName.trim().toLowerCase());
              return (
                <div className="rounded-md border border-line p-3" key={index}>
                <div className="grid items-center gap-2" style={gridStyle}>
                  <ProductPicker products={productOptions(item.productId)} selectedId={item.productId} onSelect={(id) => selectProduct(index, id ? String(id) : "")} />
                  <input className="field" placeholder="Item name" title={item.itemName || undefined} value={item.itemName} onChange={(e) => updateItem(index, { itemName: e.target.value })} aria-label="Item name" />
                  {showHsn ? <input className="field" placeholder="HSN" value={item.hsnCode ?? ""} onChange={(e) => updateItem(index, { hsnCode: e.target.value.replace(/\D/g, "").slice(0, 8) })} aria-label="HSN/SAC" /> : null}
                  <NumberField className="field" min={0.01} step={0.01} value={item.quantity} onChange={(quantity) => updateItem(index, { quantity })} />
                  <NumberField className="field" min={0} step={0.01} value={item.unitPrice} onChange={(unitPrice) => updateItem(index, { unitPrice })} />
                  <NumberField className="field" min={0} step={0.01} value={item.discountAmount} onChange={(discountAmount) => updateItem(index, { discountAmount })} />
                  {isRegular ? <NumberField className="field" min={0} max={100} step={0.01} value={item.taxRate} onChange={(taxRate) => updateItem(index, { taxRate })} /> : null}
                  <span className="text-right text-sm font-semibold">{money(lineValue)}</span>
                  <button
                    type="button"
                    className="btn h-10 px-0 text-danger disabled:text-muted"
                    onClick={() => setItems(items.filter((_, i) => i !== index))}
                    disabled={items.length <= 1}
                    title={items.length <= 1 ? "At least one item is required" : "Delete row"}
                    aria-label="Delete item row"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
                {item.productId && stockCheck.has(item.productId) ? (
                  <p className="mt-2 flex items-center gap-1 text-xs font-semibold text-warning">
                    <AlertTriangle size={14} />
                    {(() => {
                      const s = stockCheck.get(item.productId)!;
                      return s.available <= 0
                        ? `Out of stock (${qty(s.available)} ${s.unit}). You can still save; stock will go to ${qty(s.available - s.billed)}.`
                        : `Only ${qty(s.available)} ${s.unit} in stock, billing ${qty(s.billed)}. You can still save; stock will go to ${qty(s.available - s.billed)}.`;
                    })()}
                  </p>
                ) : null}
                {canSaveAsProduct ? (
                  <button type="button" className="mt-2 flex items-center gap-1 text-xs font-semibold text-brand hover:underline" onClick={() => void saveAsProduct(index)}>
                    <BookmarkPlus size={14} /> Save "{item.itemName.trim()}" as a product for next time
                  </button>
                ) : null}
                </div>
              );
            })}
            {isRegular && settings.pricesIncludeTax ? <p className="text-xs text-muted">Rates include tax (Settings → prices include tax). Tax is worked out from inside the price.</p> : null}
          </div>
        </section>
      </div>

      <aside className="panel h-fit p-4">
        <h2 className="mb-3 font-semibold">Totals</h2>
        <div className="space-y-2 text-sm">
          <Row label="Subtotal" value={money(totals.subtotal)} />
          {totals.discount > 0 ? <Row label="Discount" value={`− ${money(totals.discount)}`} /> : null}
          {isRegular ? <Row label="Taxable value" value={money(totals.taxable)} /> : null}
          {isRegular && !interstate ? <><Row label="CGST" value={money(totals.cgst)} /><Row label="SGST" value={money(totals.sgst)} /></> : null}
          {isRegular && interstate ? <Row label="IGST" value={money(totals.igst)} /> : null}
          {totals.roundOff !== 0 ? <Row label="Round off" value={money(totals.roundOff)} /> : null}
          <Row label="Total" value={money(totals.total)} strong />
          <p className="text-xs text-muted">{amountInWords(totals.total, settings.currency)}</p>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2">
          <label><span className="label">invoice date</span><input className="field mt-1" type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></label>
          <label><span className="label">due date</span><input className="field mt-1" type="date" min={invoiceDate} value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></label>
        </div>

        {mode === "edit" && source ? (
          <p className="mt-3 rounded-md bg-surface p-2 text-sm">Paid so far: <strong>{money(source.paidAmount)}</strong>. The new total can't be lower than this.</p>
        ) : (
          <>
            <label className="mt-4 block"><span className="label">advance payment</span><NumberField min={0} step={0.01} value={initialPayment} onChange={setInitialPayment} /></label>
            <label className="mt-3 block">
              <span className="label">mode</span>
              <select className="field mt-1" value={paymentMode} onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}>
                {RECEIPT_MODES.map((value) => <option key={value} value={value}>{paymentModeLabel(value)}</option>)}
                {selectedCustomer && selectedCustomer.availableCredit > 0 ? (
                  <option value="customer_credit">Customer credit ({money(selectedCustomer.availableCredit)} available)</option>
                ) : null}
              </select>
            </label>
            <div className="mt-3 text-sm"><Row label="Balance after advance" value={money(Math.max(totals.total - initialPayment, 0))} strong /></div>
          </>
        )}
        <label className="mt-3 block"><span className="label">notes</span><textarea className="field mt-1 min-h-20" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        {message ? <p className="mt-3 text-sm text-danger">{message}</p> : null}
        <button className="btn btn-primary mt-4 w-full" type="submit" disabled={saving}>
          <Save size={16} /> {mode === "edit" ? "Save Changes" : "Save Invoice"}
        </button>
      </aside>
    </form>
  );
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return <div className={`flex justify-between ${strong ? "border-t border-line pt-2 text-base font-bold" : ""}`}><span>{label}</span><span>{value}</span></div>;
}
