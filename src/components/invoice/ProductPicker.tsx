import { ChevronDown } from "lucide-react";
import { KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { qty } from "../../lib/stock";
import type { Product } from "../../types";

const MAX_RESULTS = 200;

/** Every typed word must appear in the name or category, in any order: "4 pro arm" finds "Mini 4 Pro Arm with Motor". */
function matches(product: Product, words: string[]) {
  const text = `${product.name} ${product.category ?? ""}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

type Props = {
  products: Product[];
  selectedId?: number;
  onSelect: (id?: number) => void;
};

/** Product dropdown you can type into to search. Picking "Manual item" clears the link to a product. */
export function ProductPicker({ products, selectedId, onSelect }: Props) {
  const selected = selectedId ? products.find((p) => p.id === selectedId) : undefined;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const results = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (words.length ? products.filter((p) => matches(p, words)) : products).slice(0, MAX_RESULTS);
  }, [products, query]);

  // Row 0 is "Manual item"; products follow.
  const optionCount = results.length + 1;

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${highlight}"]`)?.scrollIntoView({ block: "nearest" });
  }, [highlight, open]);

  function openList() {
    setQuery("");
    const index = selected ? products.indexOf(selected) : -1;
    setHighlight(index >= 0 && index < MAX_RESULTS ? index + 1 : 0);
    setOpen(true);
  }

  function choose(index: number) {
    onSelect(index === 0 ? undefined : results[index - 1]?.id);
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!open && (event.key === "ArrowDown" || event.key === "Enter")) {
      event.preventDefault();
      openList();
      return;
    }
    if (!open) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlight((h) => Math.min(h + 1, optionCount - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(highlight);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      setQuery("");
    }
  }

  return (
    <div className="relative">
      <input
        ref={inputRef}
        className="field pr-8"
        role="combobox"
        aria-label="Product"
        aria-expanded={open}
        aria-autocomplete="list"
        placeholder={open ? "Type to search…" : "Manual item"}
        title={selected ? selected.name : "Manual item: type to search products"}
        value={open ? query : selected?.name ?? ""}
        onFocus={openList}
        onClick={() => { if (!open) openList(); }}
        onBlur={() => { setOpen(false); setQuery(""); }}
        onChange={(e) => { setQuery(e.target.value); setHighlight(e.target.value.trim() ? 1 : 0); if (!open) setOpen(true); }}
        onKeyDown={onKeyDown}
      />
      <ChevronDown size={16} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted" />
      {open ? (
        <ul ref={listRef} role="listbox" className="absolute left-0 top-full z-30 mt-1 max-h-72 w-[max(100%,22rem)] overflow-y-auto rounded-md border border-line bg-white py-1 text-sm shadow-lg">
          {[undefined, ...results].map((product, index) => (
            <li
              key={product?.id ?? "manual"}
              data-index={index}
              role="option"
              aria-selected={index === highlight}
              title={product?.name}
              className={`cursor-pointer px-3 py-1.5 ${index === highlight ? "bg-brand/10" : ""} ${product && product.id === selectedId ? "font-semibold" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setHighlight(index)}
              onClick={() => choose(index)}
            >
              {product ? (
                <>
                  <span>{product.name}</span>
                  {product.category || product.trackStock ? (
                    <span className="ml-2 text-xs text-muted">
                      {[product.category, product.trackStock ? `${qty(product.stockQty)} ${product.unit} in stock` : ""].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="text-muted">Manual item</span>
              )}
            </li>
          ))}
          {!results.length ? <li className="px-3 py-1.5 text-muted">No products match "{query.trim()}"</li> : null}
          {results.length === MAX_RESULTS ? <li className="px-3 py-1.5 text-xs text-muted">Showing the first {MAX_RESULTS}. Type more to narrow it down.</li> : null}
        </ul>
      ) : null}
    </div>
  );
}
