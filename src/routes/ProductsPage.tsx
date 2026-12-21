import { Boxes, Download, PackageSearch, RefreshCw, Save, Upload, X } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { NumberField } from "../components/common/NumberField";
import { ImportDialog } from "../components/common/ImportDialog";
import { StockDialog } from "../components/products/StockDialog";
import { PageHeader } from "../components/common/PageHeader";
import { exportTableCsv } from "../lib/files";
import { errorMessage, money, today } from "../lib/formatters";
import { qty, stockLevel } from "../lib/stock";
import { api } from "../lib/tauri";
import type { GstRegistration, Product } from "../types";

type ProductForm = Partial<Product> & { openingStock?: number };

const empty: ProductForm = { name: "", description: "", category: "", type: "product", unit: "pcs", price: 0, taxRate: 0, hsnCode: "", trackStock: false, openingStock: 0 };

export function ProductsPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [form, setForm] = useState<ProductForm>(empty);
  const [stockFor, setStockFor] = useState<Product>();
  const [searchParams] = useSearchParams();
  const [lowOnly, setLowOnly] = useState(searchParams.get("stock") === "low");
  const [editingId, setEditingId] = useState<number>();
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [importing, setImporting] = useState(false);
  const [registration, setRegistration] = useState<GstRegistration>("unregistered");

  async function load() {
    setProducts(await api.listProducts(query));
  }

  useEffect(() => {
    void load();
    void api.getSettings().then((settings) => setRegistration(settings.gstRegistration));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isRegular = registration === "regular";
  const lowCount = products.filter((p) => p.isActive && (stockLevel(p) === "low" || stockLevel(p) === "out")).length;
  const shown = lowOnly ? products.filter((p) => p.isActive && (stockLevel(p) === "low" || stockLevel(p) === "out")) : products;
  const showHsn = registration !== "unregistered";
  const categories = [...new Set(products.map((p) => p.category?.trim()).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b));

  function resetForm() {
    setForm(empty);
    setEditingId(undefined);
    setMessage("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage("");
    if (!form.name?.trim()) return setMessage("Product/service name is required.");
    if ((form.price ?? 0) < 0) return setMessage("Price must be 0 or greater.");
    if ((form.taxRate ?? 0) < 0 || (form.taxRate ?? 0) > 100) return setMessage("Tax rate must be between 0 and 100.");
    if (form.hsnCode && !/^\d{4,8}$/.test(form.hsnCode)) return setMessage("HSN/SAC code must be 4 to 8 digits.");
    const tracks = form.type === "product" && !!form.trackStock;
    const input = {
      trackStock: tracks,
      lowStockLevel: tracks && form.lowStockLevel != null && String(form.lowStockLevel) !== "" ? form.lowStockLevel : undefined,
      openingStock: !editingId && tracks ? form.openingStock ?? 0 : undefined,
      name: form.name,
      description: form.description ?? "",
      category: form.category?.trim() ?? "",
      type: form.type,
      unit: form.unit,
      price: form.price ?? 0,
      taxRate: form.taxRate ?? 0,
      hsnCode: form.hsnCode ?? ""
    };
    try {
      if (editingId) await api.updateProduct({ id: editingId, input });
      else await api.createProduct(input);
      resetForm();
      await load();
    } catch (err) {
      setMessage(errorMessage(err));
    }
  }

  return (
    <>
      <PageHeader title="Products & Services" description="Reusable billing items with prices, units, HSN/SAC codes and tax rates." actions={
          <>
            <button className="btn" onClick={() => setImporting(true)}><Upload size={16} /> Import CSV</button>
            <button className="btn" onClick={() => void exportTableCsv("products", `billwise-products-${today()}.csv`)}><Download size={16} /> Export CSV</button>
            <button className="btn" onClick={load}><RefreshCw size={16} /> Refresh</button>
          </>
        } />
      {stockFor ? (
        <StockDialog
          product={stockFor}
          onClose={() => setStockFor(undefined)}
          onChanged={(updated) => {
            setProducts((rows) => rows.map((row) => (row.id === updated.id ? updated : row)));
            if (editingId === updated.id) setForm((f) => ({ ...f, stockQty: updated.stockQty }));
          }}
        />
      ) : null}
      {importing ? <ImportDialog kind="products" onClose={() => setImporting(false)} onImported={() => void load()} /> : null}
      <div className="grid gap-5 lg:grid-cols-[360px_1fr]">
        <form className="panel h-fit p-4" onSubmit={submit}>
          <h2 className="mb-4 flex items-center justify-between font-semibold">
            <span className="flex items-center gap-2"><Boxes size={18} /> {editingId ? "Edit item" : "Add item"}</span>
            {editingId ? <button type="button" className="text-muted hover:text-ink" onClick={resetForm} aria-label="Stop editing"><X size={16} /></button> : null}
          </h2>
          <label className="mb-3 block"><span className="label">name</span><input className="field mt-1" value={form.name ?? ""} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="mb-3 block">
            <span className="label">category</span>
            <input className="field mt-1" list="product-categories" placeholder="Optional, e.g. Mini 4" value={form.category ?? ""} onChange={(e) => setForm({ ...form, category: e.target.value })} />
            <datalist id="product-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="mb-3 block"><span className="label">type</span><select className="field mt-1" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as Product["type"] })}><option value="product">Product</option><option value="service">Service</option></select></label>
            <label className="mb-3 block">
              <span className="label">{form.type === "service" ? "SAC code" : "HSN code"}</span>
              <input className="field mt-1" inputMode="numeric" placeholder={showHsn ? "4–8 digits" : "Optional"} value={form.hsnCode ?? ""} onChange={(e) => setForm({ ...form, hsnCode: e.target.value.replace(/\D/g, "").slice(0, 8) })} />
            </label>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <label className="mb-3 block"><span className="label">unit</span><input className="field mt-1" value={form.unit ?? ""} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></label>
            <label className="mb-3 block"><span className="label">price</span><NumberField min={0} step={0.01} value={form.price ?? 0} onChange={(price) => setForm({ ...form, price })} /></label>
            <label className="mb-3 block"><span className="label">GST %</span><NumberField min={0} max={100} step={0.01} value={form.taxRate ?? 0} onChange={(taxRate) => setForm({ ...form, taxRate })} /></label>
          </div>
          {!isRegular ? <p className="mb-3 text-xs text-muted">Your business isn't set as GST-registered (regular), so tax rates are saved but not charged on invoices.</p> : null}
          {form.type === "product" ? (
            <div className="mb-3 rounded-md border border-line p-3">
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input type="checkbox" checked={!!form.trackStock} onChange={(e) => setForm({ ...form, trackStock: e.target.checked })} /> Track stock
              </label>
              {form.trackStock ? (
                <>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {editingId ? (
                      <div><span className="label">in stock</span><p className="mt-2 text-sm font-semibold">{qty(form.stockQty)} {form.unit}</p></div>
                    ) : (
                      <label className="block"><span className="label">opening stock</span><NumberField min={0} step={0.001} value={form.openingStock ?? 0} onChange={(openingStock) => setForm({ ...form, openingStock })} /></label>
                    )}
                    <label className="block">
                      <span className="label">low stock alert at</span>
                      <input className="field mt-1" type="number" min={0} step="any" placeholder="Optional" value={form.lowStockLevel ?? ""}
                        onChange={(e) => setForm({ ...form, lowStockLevel: e.target.value === "" ? undefined : Number(e.target.value) })} />
                    </label>
                  </div>
                  <p className="mt-2 text-xs text-muted">
                    {editingId ? "Use the Stock button in the list to add, remove or recount stock." : "Invoices reduce stock automatically; cancelling an invoice puts it back."}
                  </p>
                </>
              ) : null}
            </div>
          ) : null}
          <label className="mb-3 block"><span className="label">description</span><textarea className="field mt-1 min-h-20" value={form.description ?? ""} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          {message ? <p className="mb-3 text-sm text-danger">{message}</p> : null}
          <button className="btn btn-primary" type="submit"><Save size={16} /> Save Item</button>
        </form>
        <section className="panel overflow-hidden">
          <form className="flex gap-2 border-b border-line p-3" onSubmit={(e) => { e.preventDefault(); void load(); }}>
            <input className="field" placeholder="Search name, category or HSN/SAC" value={query} onChange={(e) => setQuery(e.target.value)} />
            <button className="btn" type="submit">Search</button>
            <label className="flex shrink-0 items-center gap-2 px-2 text-sm">
              <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Low stock only{lowCount ? ` (${lowCount})` : ""}
            </label>
          </form>
          <table className="table w-full">
            <thead><tr><th>Name</th><th>Category</th><th>Type</th><th>HSN/SAC</th><th>Price</th><th>GST</th><th className="text-right">Stock</th><th /></tr></thead>
            <tbody>
              {shown.map((product) => (
                <tr key={product.id} className={!product.isActive ? "opacity-50" : ""}>
                  <td>{product.name}</td>
                  <td>{product.category ?? ""}</td>
                  <td className="capitalize">{product.type}</td>
                  <td>{product.hsnCode ?? (showHsn ? <span className="text-warning">missing</span> : "")}</td>
                  <td>{money(product.price)}<span className="text-xs text-muted"> / {product.unit}</span></td>
                  <td>{product.taxRate}%</td>
                  <td className="whitespace-nowrap text-right"><StockCell product={product} /></td>
                  <td className="whitespace-nowrap text-right">
                    {product.trackStock ? <button className="btn mr-2" onClick={() => setStockFor(product)}><PackageSearch size={16} /> Stock</button> : null}
                    <button className="btn mr-2" onClick={() => { setEditingId(product.id); setForm({ ...product, hsnCode: product.hsnCode ?? "", category: product.category ?? "" }); setMessage(""); }}>Edit</button>
                    {product.isActive ? (
                      <button className="btn" onClick={async () => { if (!window.confirm(`Deactivate ${product.name}? It will be hidden from new invoices. You can reactivate it later.`)) return; await api.setProductActive(product.id, false); await load(); }}>Deactivate</button>
                    ) : (
                      <button className="btn" onClick={async () => { await api.setProductActive(product.id, true); await load(); }}>Reactivate</button>
                    )}
                  </td>
                </tr>
              ))}
              {!shown.length ? <tr><td colSpan={8} className="text-center text-muted">{lowOnly ? "Nothing is low on stock." : "No products or services yet."}</td></tr> : null}
            </tbody>
          </table>
        </section>
      </div>
    </>
  );
}

function StockCell({ product }: { product: Product }) {
  const level = stockLevel(product);
  if (!level) return <span className="text-xs text-muted">{product.type === "service" ? "" : "not tracked"}</span>;
  const tone = level === "out" ? "text-danger" : level === "low" ? "text-warning" : "";
  return (
    <span className={`font-semibold ${tone}`} title={level === "out" ? "Out of stock" : level === "low" ? "Low stock" : undefined}>
      {qty(product.stockQty)} <span className="text-xs font-normal text-muted">{product.unit}</span>
      {level !== "ok" ? <span className="ml-1 text-xs">{level === "out" ? "· out" : "· low"}</span> : null}
    </span>
  );
}
