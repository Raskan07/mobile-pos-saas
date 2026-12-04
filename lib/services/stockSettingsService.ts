/**
 * lib/services/stockSettingsService.ts
 *
 * Manages per-shop and per-branch Stock Settings (specifically `allowNegativeStock`,
 * OFF by default) plus negative-stock review & verified physical-count reconciliation.
 *
 * Firestore Paths:
 *   - Shop default:    shops/{shopId}/settings/stock
 *   - Branch override: shops/{shopId}/branches/{branchId}/settings/stock
 */

import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  onSnapshot,
  Unsubscribe,
} from "firebase/firestore";
import { db } from "../firebase";
import { normalizeShopId } from "./shopAuthService";
import { getProducts } from "./catalogService";
import type { AuditUser, ProductItem } from "../types/catalog";
import {
  DEFAULT_ALLOW_NEGATIVE_STOCK,
  extractNegativeStockEntries,
  type NegativeStockEntry,
  type StockSettings,
} from "../stock/oversellPolicy";
import { STOCK_TRANSACTIONS_COLLECTION } from "./stockService";

const LOCAL_CACHE_PREFIX = "skyfox_stock_settings_";

function normalizeBranch(branchId?: string): string {
  const b = (branchId || "").trim();
  if (!b || b === "ALL") return "default";
  return b;
}

function getCacheKey(shopId: string, branchId?: string): string {
  return `${LOCAL_CACHE_PREFIX}${normalizeShopId(shopId)}_${normalizeBranch(branchId)}`;
}

export function getCachedStockSettings(shopId: string, branchId?: string): StockSettings {
  const normShopId = normalizeShopId(shopId);
  const normBranch = normalizeBranch(branchId);
  const fallback: StockSettings = {
    shopId: normShopId,
    branchId: normBranch,
    allowNegativeStock: DEFAULT_ALLOW_NEGATIVE_STOCK,
    updatedAt: 0,
  };
  if (typeof window === "undefined" || !normShopId) return fallback;
  try {
    const raw =
      localStorage.getItem(getCacheKey(normShopId, normBranch)) ||
      localStorage.getItem(getCacheKey(normShopId, "default"));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StockSettings>;
      return {
        ...fallback,
        ...parsed,
        allowNegativeStock: Boolean(parsed.allowNegativeStock),
      };
    }
  } catch {
    // ignore localStorage errors
  }
  return fallback;
}

function writeCache(settings: StockSettings): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      getCacheKey(settings.shopId, settings.branchId),
      JSON.stringify(settings)
    );
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Resolves effective Stock Settings from Firestore for a shop (checking branch override
 * first when a specific branchId is supplied, then shop-level default, then false).
 * Works identically on both server (API routes) and client.
 */
export async function fetchEffectiveStockSettings(
  shopId: string,
  branchId?: string
): Promise<{
  effective: StockSettings;
  shopDefault: StockSettings;
  branchOverride: StockSettings | null;
}> {
  const normShopId = normalizeShopId(shopId);
  const normBranch = normalizeBranch(branchId);

  const defaultObj: StockSettings = {
    shopId: normShopId,
    branchId: "default",
    allowNegativeStock: DEFAULT_ALLOW_NEGATIVE_STOCK,
    updatedAt: 0,
  };

  if (!normShopId) {
    return { effective: defaultObj, shopDefault: defaultObj, branchOverride: null };
  }

  const shopDocRef = doc(db, "shops", normShopId, "settings", "stock");
  const branchDocRef =
    normBranch !== "default"
      ? doc(db, "shops", normShopId, "branches", normBranch, "settings", "stock")
      : null;

  const [shopSnap, branchSnap] = await Promise.all([
    getDoc(shopDocRef).catch(() => null),
    branchDocRef ? getDoc(branchDocRef).catch(() => null) : Promise.resolve(null),
  ]);

  const shopDefault: StockSettings =
    shopSnap && shopSnap.exists()
      ? {
          shopId: normShopId,
          branchId: "default",
          allowNegativeStock: Boolean(shopSnap.data()?.allowNegativeStock),
          updatedAt: Number(shopSnap.data()?.updatedAt) || 0,
          updatedBy: shopSnap.data()?.updatedBy,
        }
      : defaultObj;

  const branchOverride: StockSettings | null =
    branchSnap && branchSnap.exists()
      ? {
          shopId: normShopId,
          branchId: normBranch,
          allowNegativeStock: Boolean(branchSnap.data()?.allowNegativeStock),
          updatedAt: Number(branchSnap.data()?.updatedAt) || 0,
          updatedBy: branchSnap.data()?.updatedBy,
        }
      : null;

  const effective = branchOverride || { ...shopDefault, branchId: normBranch };
  writeCache(effective);
  return { effective, shopDefault, branchOverride };
}

/**
 * Real-time subscription to effective Stock Settings so toggling "Allow negative stock"
 * in Settings immediately updates open POS registers without requiring a reload.
 */
export function subscribeToStockSettings(
  shopId: string,
  branchId: string | undefined,
  onChange: (settings: StockSettings) => void
): Unsubscribe {
  const normShopId = normalizeShopId(shopId);
  const normBranch = normalizeBranch(branchId);
  if (!normShopId) return () => {};

  let shopDefaultVal: StockSettings = {
    shopId: normShopId,
    branchId: "default",
    allowNegativeStock: DEFAULT_ALLOW_NEGATIVE_STOCK,
    updatedAt: 0,
  };
  let branchOverrideVal: StockSettings | null = null;

  const emit = () => {
    const effective = branchOverrideVal || { ...shopDefaultVal, branchId: normBranch };
    writeCache(effective);
    onChange(effective);
  };

  const unsubShop = onSnapshot(
    doc(db, "shops", normShopId, "settings", "stock"),
    (snap) => {
      if (snap.exists()) {
        shopDefaultVal = {
          shopId: normShopId,
          branchId: "default",
          allowNegativeStock: Boolean(snap.data()?.allowNegativeStock),
          updatedAt: Number(snap.data()?.updatedAt) || 0,
          updatedBy: snap.data()?.updatedBy,
        };
      } else {
        shopDefaultVal = {
          shopId: normShopId,
          branchId: "default",
          allowNegativeStock: DEFAULT_ALLOW_NEGATIVE_STOCK,
          updatedAt: 0,
        };
      }
      emit();
    },
    () => {}
  );

  let unsubBranch: Unsubscribe | null = null;
  if (normBranch !== "default") {
    unsubBranch = onSnapshot(
      doc(db, "shops", normShopId, "branches", normBranch, "settings", "stock"),
      (snap) => {
        if (snap.exists()) {
          branchOverrideVal = {
            shopId: normShopId,
            branchId: normBranch,
            allowNegativeStock: Boolean(snap.data()?.allowNegativeStock),
            updatedAt: Number(snap.data()?.updatedAt) || 0,
            updatedBy: snap.data()?.updatedBy,
          };
        } else {
          branchOverrideVal = null;
        }
        emit();
      },
      () => {}
    );
  }

  return () => {
    unsubShop();
    if (unsubBranch) unsubBranch();
  };
}

/**
 * Persists `allowNegativeStock` either at the shop default level or as a branch override.
 */
export async function saveStockSettings(params: {
  shopId: string;
  branchId?: string;
  scope: "shop" | "branch";
  allowNegativeStock: boolean;
  updatedBy?: string;
}): Promise<StockSettings> {
  const normShopId = normalizeShopId(params.shopId);
  if (!normShopId) throw new Error("Shop ID is required.");

  const now = Date.now();
  const normBranch =
    params.scope === "branch" ? normalizeBranch(params.branchId) : "default";

  const payload: StockSettings = {
    shopId: normShopId,
    branchId: normBranch,
    allowNegativeStock: Boolean(params.allowNegativeStock),
    updatedAt: now,
    ...(params.updatedBy ? { updatedBy: params.updatedBy } : {}),
  };

  if (params.scope === "branch" && normBranch !== "default") {
    const branchRef = doc(db, "shops", normShopId, "branches", normBranch, "settings", "stock");
    await setDoc(branchRef, payload, { merge: true });
  } else {
    const shopRef = doc(db, "shops", normShopId, "settings", "stock");
    await setDoc(shopRef, payload, { merge: true });
  }

  writeCache(payload);
  return payload;
}

/**
 * Scans all products (and product variants) in the shop (or specific branch)
 * and returns every item whose stock is currently below zero (`< 0`).
 */
export async function fetchNegativeStockItems(
  shopId: string,
  branchId?: string
): Promise<NegativeStockEntry[]> {
  const normShopId = normalizeShopId(shopId);
  if (!normShopId) return [];
  const products = await getProducts(
    normShopId,
    undefined,
    undefined,
    branchId && branchId !== "ALL" ? branchId : undefined
  );
  return extractNegativeStockEntries(products);
}

/**
 * Updates a negative-stock product or variant to the exact physical quantity confirmed
 * by the shop owner, syncing all catalog mirrors and recording an immutable audit entry.
 */
export async function reconcileNegativeStockItem(params: {
  shopId: string;
  productId: string;
  variantId?: string;
  confirmedQuantity: number;
  reason?: string;
  user: AuditUser;
}): Promise<{ previousStock: number; newStock: number }> {
  const normShopId = normalizeShopId(params.shopId);
  if (!normShopId) throw new Error("Active Shop ID is required.");
  const confirmedQty = Math.floor(Number(params.confirmedQuantity));
  if (!Number.isFinite(confirmedQty) || confirmedQty < 0) {
    throw new Error("Confirmed physical quantity must be 0 or greater.");
  }

  const productRef = doc(db, "shops", normShopId, "products", params.productId);
  const rootProductRef = doc(db, "products", params.productId);
  const prodSnap = await getDoc(productRef);

  let productData: ProductItem | null = prodSnap.exists()
    ? ({ id: prodSnap.id, ...(prodSnap.data() as Omit<ProductItem, "id">) } as ProductItem)
    : null;

  if (!productData) {
    const rootSnap = await getDoc(rootProductRef);
    if (rootSnap.exists()) {
      productData = {
        id: rootSnap.id,
        ...(rootSnap.data() as Omit<ProductItem, "id">),
      } as ProductItem;
    }
  }

  if (!productData) {
    throw new Error("Product not found in this shop.");
  }

  const prodBranchId = productData.branchId || "main";
  const branchProdRef = doc(
    db,
    "shops",
    normShopId,
    "branches",
    prodBranchId,
    "products",
    params.productId
  );

  const now = Date.now();
  let previousStock = Number(productData.stockQuantity ?? 0);
  let newProductStock = confirmedQty;
  let updatedVariants = productData.variants;
  let variantName = "";

  if (params.variantId && productData.variants && productData.variants.length > 0) {
    let foundVariant = false;
    updatedVariants = productData.variants.map((v) => {
      if (v.id === params.variantId) {
        foundVariant = true;
        previousStock = Number(v.stockQuantity ?? 0);
        variantName = [v.size, v.color].filter(Boolean).join(" / ") || v.sku || v.id;
        return { ...v, stockQuantity: confirmedQty };
      }
      return v;
    });
    if (!foundVariant) {
      throw new Error("Product variant not found.");
    }
    // Recompute parent aggregate stock from all variants
    newProductStock = updatedVariants.reduce(
      (sum, v) => sum + Number(v.stockQuantity ?? 0),
      0
    );
  }

  const quantityDelta = confirmedQty - previousStock;
  const auditUser = {
    userId: params.user.userId,
    username: params.user.username,
    role: params.user.role,
    displayName: params.user.displayName || params.user.username,
  };

  const updatePayload: Record<string, unknown> = {
    stockQuantity: newProductStock,
    updatedAt: now,
    updatedBy: auditUser,
    ...(updatedVariants ? { variants: updatedVariants } : {}),
  };

  await Promise.all([
    prodSnap.exists()
      ? updateDoc(productRef, updatePayload)
      : setDoc(productRef, { ...productData, ...updatePayload }, { merge: true }),
    updateDoc(branchProdRef, updatePayload).catch(() => {}),
    updateDoc(rootProductRef, updatePayload).catch(() => {}),
  ]);

  // Write immutable stock reconciliation audit log
  const txId = `stk_${now}_${Math.random().toString(36).substring(2, 7)}`;
  const txRef = doc(db, "shops", normShopId, STOCK_TRANSACTIONS_COLLECTION, txId);
  await setDoc(txRef, {
    id: txId,
    shopId: normShopId,
    branchId: prodBranchId,
    productId: params.productId,
    productName: productData.name,
    sku: productData.sku || "",
    barcode: productData.barcode || "",
    variantId: params.variantId || "",
    variantName,
    type: "ADJUSTMENT",
    quantityDelta,
    previousStock,
    newStock: confirmedQty,
    reason:
      params.reason?.trim() || "Negative stock cleanup (owner physical count verified)",
    referenceNumber: `RECON-${now.toString().slice(-6)}`,
    unitCost: Number(productData.costPrice) || 0,
    unitSellingPrice: Number(productData.sellingPrice) || 0,
    totalValueChange: quantityDelta * (Number(productData.costPrice) || 0),
    notes: `Corrected negative stock from ${previousStock} to verified physical count ${confirmedQty}`,
    performedBy: auditUser,
    createdAt: now,
  }).catch(() => {});

  // Keep branch_stock mirror aligned
  try {
    const { adjustBranchStock } = await import("./branchService");
    await adjustBranchStock(
      normShopId,
      prodBranchId,
      params.productId,
      quantityDelta,
      params.user.userId,
      {
        variantId: params.variantId,
        productName: productData.name,
        sku: productData.sku,
      }
    );
  } catch {
    // non-blocking mirror
  }

  return { previousStock, newStock: confirmedQty };
}
