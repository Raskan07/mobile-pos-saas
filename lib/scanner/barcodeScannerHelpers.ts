/**
 * lib/scanner/barcodeScannerHelpers.ts
 *
 * Pure helpers for camera barcode validation, 2-second duplicate scan cooldown,
 * and mobile scanner cart math (zero Firebase / Next.js / browser runtime dependencies
 * so it can be shared across API routes, UI components, and Node unit tests).
 */

export const SCAN_COOLDOWN_MS = 2000;

/**
 * Validates and normalizes a raw barcode/product code query parameter.
 * Rejects empty values, path traversal characters (`/`), control characters,
 * or absurdly long strings (> 128 chars).
 */
export function validateBarcodeCode(raw: string | null | undefined): {
  valid: boolean;
  code: string;
  error?: string;
} {
  if (typeof raw !== "string") {
    return { valid: false, code: "", error: "Missing barcode code parameter." };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, code: "", error: "Barcode code cannot be empty." };
  }
  if (trimmed.length > 128) {
    return { valid: false, code: "", error: "Barcode code is too long (max 128 characters)." };
  }
  // Disallow Firestore path separators, whitespace-only tricks, or control chars
  if (trimmed.includes("/") || trimmed === "." || trimmed === ".." || /[\x00-\x1F\x7F]/.test(trimmed)) {
    return { valid: false, code: "", error: "Invalid barcode format." };
  }
  return { valid: true, code: trimmed };
}

/**
 * Stateful 2-second cooldown tracker per barcode so the same code is not
 * scanned repeatedly while held in front of the camera, while immediately
 * allowing a different barcode or a re-scan after `cooldownMs` (default 2000 ms).
 */
export class ScanCooldownTracker {
  private lastScannedAt = new Map<string, number>();
  private readonly cooldownMs: number;

  constructor(cooldownMs = SCAN_COOLDOWN_MS) {
    this.cooldownMs = Math.max(0, cooldownMs);
  }

  /**
   * Returns true if `code` is allowed to fire at timestamp `nowMs`,
   * and records the timestamp when allowed.
   */
  shouldAccept(code: string, nowMs = Date.now()): boolean {
    const key = code.trim();
    if (!key) return false;
    const prev = this.lastScannedAt.get(key);
    if (prev !== undefined && nowMs - prev < this.cooldownMs) {
      return false;
    }
    this.lastScannedAt.set(key, nowMs);
    return true;
  }

  reset(): void {
    this.lastScannedAt.clear();
  }
}

export interface ScannedProductDTO {
  id: string;
  code: string;
  name: string;
  price: number;
  currency: string;
  sku?: string;
  barcode?: string;
  stock?: number;
  costPrice?: number;
  categoryName?: string;
  brand?: string;
  imageUrl?: string;
  variantId?: string;
  variantLabel?: string;
  shopId?: string;
  branchId?: string;
}

export interface ScannerCartItem {
  key: string;
  product: ScannedProductDTO;
  quantity: number;
}

export function getScannerCartKey(product: Pick<ScannedProductDTO, "id" | "variantId">): string {
  return product.variantId ? `${product.id}__${product.variantId}` : product.id;
}

export function addScannedProductToCart(
  cart: ScannerCartItem[],
  product: ScannedProductDTO
): ScannerCartItem[] {
  const key = getScannerCartKey(product);
  const existing = cart.find((item) => item.key === key);
  if (existing) {
    return cart.map((item) =>
      item.key === key ? { ...item, quantity: item.quantity + 1, product } : item
    );
  }
  return [{ key, product, quantity: 1 }, ...cart];
}

export function updateScannerCartQty(
  cart: ScannerCartItem[],
  key: string,
  delta: number
): ScannerCartItem[] {
  return cart
    .map((item) =>
      item.key === key ? { ...item, quantity: item.quantity + delta } : item
    )
    .filter((item) => item.quantity > 0);
}

export function calculateScannerCartTotals(cart: ScannerCartItem[]): {
  totalItems: number;
  lineCount: number;
  runningTotal: number;
} {
  let totalItems = 0;
  let runningTotal = 0;
  for (const item of cart) {
    const qty = Math.max(0, Number(item.quantity) || 0);
    const price = Math.max(0, Number(item.product.price) || 0);
    totalItems += qty;
    runningTotal += qty * price;
  }
  return {
    totalItems,
    lineCount: cart.length,
    runningTotal: Math.round(runningTotal * 100) / 100,
  };
}
