/**
 * lib/stock/oversellPolicy.ts
 *
 * Pure, dependency-free stock validation & oversell protection logic shared by:
 *   - POS Dashboard UI (product cards, variant picker, cart quantity controls, barcode scans)
 *   - Server-side atomic checkout API (`POST /api/sales`)
 *   - Negative-stock data review & cleanup tool in Stock Settings
 *
 * Keeping this pure allows identical enforcement on client & server and direct unit testing.
 */

export interface StockSettings {
  shopId: string;
  /** "default" for shop-wide setting, or a specific branchId for branch override */
  branchId: string;
  /** When false (default), items cannot be sold beyond available stock. */
  allowNegativeStock: boolean;
  updatedAt: number;
  updatedBy?: string;
}

export const DEFAULT_ALLOW_NEGATIVE_STOCK = false;

export interface RequestedStockLine {
  productId: string;
  name: string;
  variantId?: string;
  variantName?: string;
  quantity: number;
}

export interface LiveStockEntry {
  productId: string;
  name: string;
  variantId?: string;
  variantName?: string;
  exists: boolean;
  availableStock: number;
}

export interface StockShortage {
  productId: string;
  name: string;
  variantId?: string;
  variantName?: string;
  requestedQuantity: number;
  availableQuantity: number;
  /** Raw current stock on record (may be negative for legacy corrupted data) */
  currentStock: number;
}

export interface StockValidationResult {
  valid: boolean;
  allowNegativeStock: boolean;
  shortages: StockShortage[];
  errorMessage?: string;
}

export interface NegativeStockEntry {
  key: string;
  productId: string;
  productName: string;
  sku: string;
  branchId: string;
  branchName?: string;
  variantId?: string;
  variantLabel?: string;
  currentStock: number;
}

const SERVICE_OR_ADHOC_PREFIXES = [
  "prod_adhoc_",
  "repair_",
  "rep_",
  "svc_",
  "charge_",
  "init_item_",
];

export function isServiceOrAdhocProductId(productId?: string | null): boolean {
  if (!productId) return true;
  return SERVICE_OR_ADHOC_PREFIXES.some((prefix) => productId.startsWith(prefix));
}

/** Deterministic key matching a product or product+variant across cart & server aggregation. */
export function getStockLineKey(productId: string, variantId?: string | null): string {
  const cleanVariant = (variantId || "").trim();
  return cleanVariant ? `${productId}::${cleanVariant}` : productId;
}

/**
 * Available sellable stock = physical stockQuantity minus units reserved by active repair jobs.
 */
export function getSellableStock(stockQuantity?: number, reservedQuantity?: number): number {
  return Number(stockQuantity ?? 0) - Math.max(0, Number(reservedQuantity ?? 0));
}

/**
 * UI helper: returns true when a single stock count should be treated as Out of Stock.
 * When `allowNegativeStock` is true, items are never blocked as out of stock.
 */
export function isStockBlocked(stock: number, allowNegativeStock: boolean): boolean {
  if (allowNegativeStock) return false;
  return Number(stock || 0) <= 0;
}

/**
 * UI helper: returns true when a product card (including multi-variant products)
 * has zero sellable stock and must display "Out of stock" + disable adding.
 */
export function isProductCardOutOfStock(
  product: {
    stock: number;
    hasVariants?: boolean;
    variants?: Array<{ stockQuantity?: number }>;
  },
  allowNegativeStock: boolean
): boolean {
  if (allowNegativeStock) return false;
  if (product.hasVariants && product.variants && product.variants.length > 0) {
    return product.variants.every((v) => Number(v.stockQuantity ?? 0) <= 0);
  }
  return Number(product.stock ?? 0) <= 0;
}

/**
 * UI helper: returns true when the cashier is allowed to increase the quantity of a line
 * in the current bill by `delta` (default +1).
 */
export function canIncreaseQuantity(
  currentQtyInBill: number,
  availableStock: number,
  allowNegativeStock: boolean,
  delta = 1
): boolean {
  if (delta <= 0) return true;
  if (allowNegativeStock) return true;
  const maxSellable = Math.max(0, Number(availableStock || 0));
  return currentQtyInBill + delta <= maxSellable;
}

/**
 * Formats a clear, user-facing shortage message naming every short item and its available quantity.
 */
export function formatStockShortageMessage(shortages: StockShortage[]): string {
  if (shortages.length === 0) return "";
  if (shortages.length === 1) {
    const s = shortages[0];
    const label = s.variantName ? `${s.name} (${s.variantName})` : s.name;
    if (s.availableQuantity <= 0) {
      return s.currentStock < 0
        ? `"${label}" is out of stock (current stock: ${s.currentStock}, available: 0).`
        : `"${label}" is out of stock (available: 0).`;
    }
    return `Insufficient stock for "${label}": requested ${s.requestedQuantity}, only ${s.availableQuantity} available.`;
  }
  const details = shortages
    .map((s) => {
      const label = s.variantName ? `${s.name} (${s.variantName})` : s.name;
      return `${label} (requested ${s.requestedQuantity}, available ${s.availableQuantity})`;
    })
    .join("; ");
  return `Insufficient stock to complete sale: ${details}.`;
}

/**
 * Authoritative validation used on the server inside the Firestore transaction before
 * committing a sale or deducting any stock.
 *
 * - Aggregates duplicate lines for the same `(productId, variantId)` so split lines
 *   cannot bypass stock limits.
 * - Rejects any non-service item whose requested total exceeds live available stock
 *   whenever `allowNegativeStock` is false.
 * - When `allowNegativeStock` is true, permits overselling cleanly.
 */
export function validateRequestedStockLines(
  lines: RequestedStockLine[],
  liveStockByKey: Map<string, LiveStockEntry>,
  allowNegativeStock: boolean
): StockValidationResult {
  if (!lines || lines.length === 0) {
    return {
      valid: false,
      allowNegativeStock,
      shortages: [],
      errorMessage: "Cannot complete sale: no items provided.",
    };
  }

  // Aggregate requested quantities per (productId, variantId)
  const aggregated = new Map<
    string,
    {
      productId: string;
      name: string;
      variantId?: string;
      variantName?: string;
      totalQty: number;
    }
  >();

  for (const line of lines) {
    const qty = Number(line.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      return {
        valid: false,
        allowNegativeStock,
        shortages: [],
        errorMessage: `Invalid quantity for "${line.name || line.productId}".`,
      };
    }

    if (isServiceOrAdhocProductId(line.productId)) {
      continue;
    }

    const key = getStockLineKey(line.productId, line.variantId);
    const existing = aggregated.get(key);
    if (existing) {
      existing.totalQty += qty;
    } else {
      aggregated.set(key, {
        productId: line.productId,
        name: line.name || line.productId,
        variantId: line.variantId?.trim() || undefined,
        variantName: line.variantName?.trim() || undefined,
        totalQty: qty,
      });
    }
  }

  if (allowNegativeStock) {
    return { valid: true, allowNegativeStock: true, shortages: [] };
  }

  const shortages: StockShortage[] = [];

  for (const [key, req] of aggregated.entries()) {
    const live = liveStockByKey.get(key);
    const currentStock = live && live.exists ? Number(live.availableStock || 0) : 0;
    const availableQuantity = Math.max(0, currentStock);

    if (req.totalQty > availableQuantity) {
      shortages.push({
        productId: req.productId,
        name: live?.name || req.name,
        variantId: req.variantId,
        variantName: live?.variantName || req.variantName,
        requestedQuantity: req.totalQty,
        availableQuantity,
        currentStock,
      });
    }
  }

  if (shortages.length > 0) {
    return {
      valid: false,
      allowNegativeStock: false,
      shortages,
      errorMessage: formatStockShortageMessage(shortages),
    };
  }

  return { valid: true, allowNegativeStock: false, shortages: [] };
}

/**
 * Extracts every standalone product and individual product variant currently holding
 * a negative stock count (`< 0`) for owner review & manual physical-count correction.
 * Does NOT mutate or silently reset any item.
 */
export function extractNegativeStockEntries(
  products: Array<{
    id: string;
    name: string;
    sku?: string;
    branchId?: string;
    branchName?: string;
    stockQuantity?: number;
    hasVariants?: boolean;
    variants?: Array<{
      id: string;
      size?: string;
      color?: string;
      sku?: string;
      stockQuantity?: number;
    }>;
  }>
): NegativeStockEntry[] {
  const entries: NegativeStockEntry[] = [];

  for (const prod of products) {
    const branchId = prod.branchId || "main";

    if (prod.hasVariants && prod.variants && prod.variants.length > 0) {
      let addedVariant = false;
      for (const v of prod.variants) {
        const vStock = Number(v.stockQuantity ?? 0);
        if (vStock < 0) {
          addedVariant = true;
          const vLabel = [v.size, v.color].filter(Boolean).join(" / ") || v.sku || v.id;
          entries.push({
            key: getStockLineKey(prod.id, v.id),
            productId: prod.id,
            productName: prod.name,
            sku: v.sku || prod.sku || "",
            branchId,
            branchName: prod.branchName,
            variantId: v.id,
            variantLabel: vLabel,
            currentStock: vStock,
          });
        }
      }
      // Also surface parent product if its aggregate stockQuantity itself was pushed below zero
      // while variants weren't individually negative (e.g. legacy decrement only touched parent).
      const parentStock = Number(prod.stockQuantity ?? 0);
      if (!addedVariant && parentStock < 0) {
        entries.push({
          key: prod.id,
          productId: prod.id,
          productName: prod.name,
          sku: prod.sku || "",
          branchId,
          branchName: prod.branchName,
          currentStock: parentStock,
        });
      }
    } else {
      const stock = Number(prod.stockQuantity ?? 0);
      if (stock < 0) {
        entries.push({
          key: prod.id,
          productId: prod.id,
          productName: prod.name,
          sku: prod.sku || "",
          branchId,
          branchName: prod.branchName,
          currentStock: stock,
        });
      }
    }
  }

  // Show most negative items first so the worst discrepancies are immediately visible
  entries.sort((a, b) => a.currentStock - b.currentStock);
  return entries;
}
