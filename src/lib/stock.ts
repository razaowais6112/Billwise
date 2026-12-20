import type { Product, StockMovementKind } from "../types";

/** Quantities show up to 3 decimals without trailing zeros: 12, 2.5, 0.125 */
export function qty(value: number | undefined) {
  const rounded = Math.round((value ?? 0) * 1000) / 1000;
  return (Object.is(rounded, -0) ? 0 : rounded).toLocaleString("en-IN", { maximumFractionDigits: 3 });
}

export type StockLevel = "out" | "low" | "ok";

export function stockLevel(product: Pick<Product, "trackStock" | "stockQty" | "lowStockLevel">): StockLevel | undefined {
  if (!product.trackStock) return undefined;
  if (product.stockQty <= 0) return "out";
  if (product.lowStockLevel != null && product.stockQty <= product.lowStockLevel) return "low";
  return "ok";
}

export const MOVEMENT_LABELS: Record<StockMovementKind, string> = {
  opening: "Opening stock",
  purchase: "Stock received",
  adjustment: "Adjustment",
  sale: "Sold",
  sale_edit: "Invoice edited",
  sale_cancel: "Invoice cancelled"
};
