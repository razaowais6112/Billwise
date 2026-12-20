import { History, PackageMinus, PackagePlus, ScanLine, X } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { displayDate, errorMessage, today } from "../../lib/formatters";
import { MOVEMENT_LABELS, qty } from "../../lib/stock";
import { api } from "../../lib/tauri";
import type { Product, StockAction, StockMovement } from "../../types";

const ACTIONS: Array<{ action: StockAction; label: string; icon: typeof PackagePlus; help: string; quantityLabel: string }> = [
  { action: "add", label: "Stock in", icon: PackagePlus, help: "Goods received from a supplier, or returned by a customer.", quantityLabel: "quantity received" },
  { action: "remove", label: "Stock out", icon: PackageMinus, help: "Damaged, expired, lost or used in the shop — anything not sold on an invoice.", quantityLabel: "quantity removed" },
  { action: "count", label: "Set count", icon: ScanLine, help: "After a physical count, enter what is actually on the shelf. The difference is recorded.", quantityLabel: "counted quantity" }
];

/** Stock in / out / recount for one product, with its stock history. */
export function StockDialog({ product, onClose, onChanged }: { product: Product; onClose: () => void; onChanged: (product: Product) => void }) {
  const [current, setCurrent] = useState(product);
  const [action, setAction] = useState<StockAction>("add");
  const [quantity, setQuantity] = useState("");
  const [movementDate, setMovementDate] = useState(today());
  const [note, setNote] = useState("");
  const [history, setHistory] = useState<StockMovement[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function loadHistory() {
    setHistory(await api.listStockMovements(product.id));
  }

  useEffect(() => {
    void loadHistory().catch((err) => setError(errorMessage(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.id]);

  const amount = Number(quantity);
  const valid = quantity.trim() !== "" && Number.isFinite(amount) && amount >= 0 && (action === "count" || amount > 0);
  const after = !valid ? undefined : action === "add" ? current.stockQty + amount : action === "remove" ? current.stockQty - amount : amount;
  const spec = ACTIONS.find((a) => a.action === action)!;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) return setError(action === "count" ? "Enter the counted quantity (0 or more)." : "Enter a quantity greater than 0.");
    setBusy(true);
    setError("");
    try {
      const updated = await api.adjustStock({ productId: product.id, action, quantity: amount, movementDate, note });
      setCurrent(updated);
      onChanged(updated);
      setQuantity("");
      setNote("");
      await loadHistory();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-labelledby="stock-title">
      <div className="panel flex max-h-[90vh] w-full max-w-2xl flex-col p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="stock-title" className="text-lg font-bold">Stock · {current.name}</h2>
            <p className="mt-1 text-sm text-muted">
              In stock: <strong className={current.stockQty <= 0 ? "text-danger" : "text-ink"}>{qty(current.stockQty)} {current.unit}</strong>
              {current.lowStockLevel != null ? <> · low stock alert at {qty(current.lowStockLevel)}</> : null}
            </p>
          </div>
          <button className="text-muted hover:text-ink" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>

        <form className="mt-4 rounded-md border border-line p-3" onSubmit={submit}>
          <div className="flex flex-wrap gap-2">
            {ACTIONS.map(({ action: a, label, icon: Icon }) => (
              <button type="button" key={a} className={`btn ${action === a ? "btn-primary" : ""}`} onClick={() => { setAction(a); setError(""); }}>
                <Icon size={16} /> {label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted">{spec.help}</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_2fr]">
            <label className="block"><span className="label">{spec.quantityLabel}</span>
              <input className="field mt-1" type="number" min={0} step="any" autoFocus value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </label>
            <label className="block"><span className="label">date</span><input className="field mt-1" type="date" value={movementDate} onChange={(e) => setMovementDate(e.target.value)} /></label>
            <label className="block"><span className="label">note (optional)</span>
              <input className="field mt-1" placeholder={action === "add" ? "e.g. Supplier bill no." : action === "remove" ? "e.g. Damaged" : "e.g. Monthly count"} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          </div>
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-sm text-muted">{after !== undefined ? <>Stock after: <strong className={after < 0 ? "text-danger" : "text-ink"}>{qty(after)} {current.unit}</strong></> : null}</span>
            <button className="btn btn-primary" type="submit" disabled={busy}>Save</button>
          </div>
          {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}
        </form>

        <h3 className="mt-5 mb-2 flex items-center gap-2 font-semibold"><History size={16} /> History</h3>
        <div className="min-h-0 flex-1 overflow-auto rounded-md border border-line">
          <table className="table w-full text-sm">
            <thead><tr><th>Date</th><th>What</th><th className="text-right">Change</th><th className="text-right">Stock after</th></tr></thead>
            <tbody>
              {history.map((m) => (
                <tr key={m.id}>
                  <td className="whitespace-nowrap">{displayDate(m.movementDate)}</td>
                  <td>
                    {MOVEMENT_LABELS[m.kind] ?? m.kind}
                    {m.invoiceId ? <> · <Link className="text-brand" to={`/invoices/${m.invoiceId}`} onClick={onClose}>{m.invoiceNumber}</Link></> : null}
                    {m.note && m.kind !== "sale_edit" && m.kind !== "sale_cancel" ? <span className="text-muted"> · {m.note}</span> : null}
                  </td>
                  <td className={`text-right font-semibold ${m.quantity < 0 ? "text-danger" : "text-positive"}`}>{m.quantity > 0 ? "+" : ""}{qty(m.quantity)}</td>
                  <td className="text-right">{qty(m.balanceAfter)}</td>
                </tr>
              ))}
              {!history.length ? <tr><td colSpan={4} className="text-center text-muted">No stock changes yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
