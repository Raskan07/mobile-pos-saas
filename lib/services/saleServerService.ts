/**
 * lib/services/saleServerService.ts
 *
 * Authoritative, transactional sale completion with server-side stock validation.
 *
 * Guarantees:
 * 1. Never trusts client stock numbers or client-supplied `allowNegativeStock` flags.
 * 2. Reads the shop/branch `allowNegativeStock` setting directly from Firestore.
 * 3. Inside a single Firestore `runTransaction`:
 *      - Re-reads every sold product/variant's live stock quantity.
 *      - Aggregates duplicate lines for the same `(productId, variantId)`.
 *      - If `allowNegativeStock` is false and ANY item is short, aborts the transaction
 *        before writing anything (zero stock deducted, no sale recorded) and throws
 *        `StockShortageError` naming the item(s) and available quantity.
 *      - Otherwise atomically deducts product & variant stock, records the sale, and
 *        writes immutable `stock_transactions` audit entries.
 */

import { doc, runTransaction } from "firebase/firestore";
import { db } from "../firebase";
import { normalizeShopId } from "./shopAuthService";
import { fetchEffectiveStockSettings } from "./stockSettingsService";
import {
  getStockLineKey,
  isServiceOrAdhocProductId,
  validateRequestedStockLines,
  type LiveStockEntry,
  type StockShortage,
} from "../stock/oversellPolicy";
import type { CreateSaleInput, SaleItemSnapshot, SaleRecord } from "../types/sale";
import type { ProductItem, ProductVariant } from "../types/catalog";

const SALES_COLLECTION = "sales";
const SHOPS_COLLECTION = "shops";

export class StockShortageError extends Error {
  status = 409;
  code = "INSUFFICIENT_STOCK";
  shortages: StockShortage[];

  constructor(message: string, shortages: StockShortage[]) {
    super(message);
    this.name = "StockShortageError";
    this.shortages = shortages;
  }
}

function generateInvoiceNumber(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const randomSuffix = Math.floor(1000 + Math.random() * 9000);
  return `INV-${year}${month}${day}-${randomSuffix}`;
}

export interface UpdatedStockResult {
  productId: string;
  stockQuantity: number;
  variants?: ProductVariant[];
}

export async function completeSaleWithServerStockValidation(
  authenticatedShopId: string,
  input: CreateSaleInput
): Promise<{
  sale: SaleRecord;
  updatedStocks: UpdatedStockResult[];
  allowNegativeStock: boolean;
}> {
  const normShopId = normalizeShopId(authenticatedShopId || "");
  if (!normShopId) {
    throw new Error("Security violation: Active authenticated shop session required.");
  }

  const inputNormShopId = normalizeShopId(input.shopId || "");
  if (inputNormShopId && inputNormShopId !== normShopId) {
    throw new Error(
      `Security violation: Attempted to record sale for shop ${inputNormShopId} while authenticated as ${normShopId}.`
    );
  }

  if (!input.items || input.items.length === 0) {
    throw new Error("Cannot finalize sale: Cart contains no items.");
  }

  const branchId =
    input.branchId && input.branchId !== "ALL" ? input.branchId.trim() : "main";
  const branchName = input.branchName || "Main Branch";

  // 1. Authoritatively fetch shop/branch stock policy directly from Firestore
  const { effective: stockSettings } = await fetchEffectiveStockSettings(normShopId, branchId);
  const allowNegativeStock = Boolean(stockSettings.allowNegativeStock);

  const now = Date.now();
  const saleId = `sale_${now}_${Math.random().toString(36).substring(2, 7)}`;
  const invoiceNumber = generateInvoiceNumber();

  // 2. Sanitize line items
  const sanitizedItems: SaleItemSnapshot[] = input.items.map((item) => {
    const unitPrice = Number(item.unitPrice) || 0;
    const quantity = Number(item.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error(`Invalid quantity for "${item.name || item.productId}".`);
    }
    const discount = Math.max(0, Number(item.discount) || 0);
    const subtotal = Math.max(0, unitPrice * quantity - discount);

    return {
      productId: item.productId || `prod_adhoc_${now}`,
      name: (item.name || "Unnamed Product").trim(),
      variant: item.variant?.trim() || "",
      variantId: item.variantId?.trim() || "",
      sku: (item.sku || item.barcode || "SKU-GEN").trim().toUpperCase(),
      barcode: item.barcode?.trim() || "",
      unitPrice,
      ...(typeof item.originalUnitPrice === "number"
        ? { originalUnitPrice: Number(item.originalUnitPrice) }
        : {}),
      ...(item.promotion ? { promotion: item.promotion } : {}),
      costPrice: Number(item.costPrice) || 0,
      quantity,
      discount,
      subtotal,
      unit: item.unit?.trim() || "pcs",
      brand: item.brand?.trim() || "",
      categoryName: item.categoryName?.trim() || "",
      imageUrl: item.imageUrl?.trim() || "",
    };
  });

  const totalItemCount = sanitizedItems.reduce((acc, it) => acc + it.quantity, 0);
  const calculatedSubtotal = sanitizedItems.reduce((acc, it) => acc + it.subtotal, 0);
  const grandTotal =
    typeof input.grandTotal === "number" && Number.isFinite(input.grandTotal)
      ? input.grandTotal
      : calculatedSubtotal;
  const paymentMethod = input.paymentMethod || "cash";
  const cashReceived =
    paymentMethod === "cash"
      ? Number(input.cashReceived ?? grandTotal)
      : undefined;
  const change =
    paymentMethod === "cash" && cashReceived !== undefined
      ? Math.max(0, cashReceived - grandTotal)
      : undefined;

  const saleData: SaleRecord = {
    saleId,
    invoiceNumber,
    shopId: normShopId,
    shopName: input.shopName || normShopId,
    branchId,
    branchName,
    cashierId: input.cashier.userId || "anonymous",
    cashierName: input.cashier.displayName || input.cashier.username || "Cashier",
    cashierRole: input.cashier.role || "cashier",
    cashierPermissionsSnapshot: input.cashier.permissions || [],
    items: sanitizedItems,
    itemCount: totalItemCount,
    subtotal: input.subtotal ?? calculatedSubtotal,
    discountSetting: {
      type: input.discountSetting?.type || "fixed",
      value: Number(input.discountSetting?.value) || 0,
    },
    discountAmount: Number(input.discountAmount) || 0,
    taxRate:
      input.taxRate !== undefined &&
      input.taxRate !== null &&
      !Number.isNaN(Number(input.taxRate))
        ? Number(input.taxRate)
        : 0,
    taxAmount: Number(input.taxAmount) || 0,
    grandTotal,
    total: grandTotal,
    paymentMethod,
    ...(input.splitPayments && input.splitPayments.length > 0
      ? { splitPayments: input.splitPayments }
      : {}),
    ...(cashReceived !== undefined ? { cashReceived } : {}),
    ...(change !== undefined ? { change } : {}),
    status: "completed",
    notes: input.notes?.trim() || "",
    createdAt: now,
    createdAtISO: new Date(now).toISOString(),
    updatedAt: now,
    ...(input.promotionSummary ? { promotionSummary: input.promotionSummary } : {}),
    ...(input.customer && Object.values(input.customer).some(Boolean)
      ? {
          customer: {
            ...(input.customer.customerId ? { customerId: input.customer.customerId } : {}),
            ...(input.customer.name ? { name: input.customer.name } : {}),
            ...(input.customer.phone ? { phone: input.customer.phone } : {}),
            ...(input.customer.email ? { email: input.customer.email } : {}),
          },
        }
      : {}),
  };

  // Unique catalog product IDs that require live stock checks & deduction
  const uniqueProductIds = Array.from(
    new Set(
      sanitizedItems
        .map((it) => it.productId)
        .filter((pid) => !isServiceOrAdhocProductId(pid))
    )
  );

  // 3. Atomic Firestore Transaction:
  //    ALL reads happen before ALL writes. If any item lacks stock (when allowNegativeStock is false),
  //    we throw StockShortageError and NOTHING is written or deducted.
  const updatedStocks: UpdatedStockResult[] = [];

  await runTransaction(db, async (tx) => {
    type LoadedProductState = {
      productId: string;
      shopProdRef: ReturnType<typeof doc>;
      branchProdRef: ReturnType<typeof doc>;
      rootProdRef: ReturnType<typeof doc>;
      shopExists: boolean;
      branchExists: boolean;
      rootExists: boolean;
      data: ProductItem | null;
      prodBranchId: string;
    };

    const loadedProducts = new Map<string, LoadedProductState>();

    // Phase A: Read all product documents inside transaction
    for (const productId of uniqueProductIds) {
      const shopProdRef = doc(db, SHOPS_COLLECTION, normShopId, "products", productId);
      const branchProdRef = doc(
        db,
        SHOPS_COLLECTION,
        normShopId,
        "branches",
        branchId,
        "products",
        productId
      );
      const rootProdRef = doc(db, "products", productId);

      const [shopSnap, branchSnap, rootSnap] = await Promise.all([
        tx.get(shopProdRef),
        tx.get(branchProdRef),
        tx.get(rootProdRef),
      ]);

      // Prefer branch-specific doc when present and belonging to this shop, then shop doc, then root doc
      let rawData: ProductItem | null = null;
      if (branchSnap.exists()) {
        rawData = {
          id: branchSnap.id,
          ...(branchSnap.data() as Omit<ProductItem, "id">),
        } as ProductItem;
      } else if (shopSnap.exists()) {
        rawData = {
          id: shopSnap.id,
          ...(shopSnap.data() as Omit<ProductItem, "id">),
        } as ProductItem;
      } else if (rootSnap.exists()) {
        const candidate = rootSnap.data() as Omit<ProductItem, "id">;
        if (normalizeShopId(candidate.shopId || "") === normShopId) {
          rawData = { id: rootSnap.id, ...candidate } as ProductItem;
        }
      }

      const prodBranchId = rawData?.branchId || branchId;

      loadedProducts.set(productId, {
        productId,
        shopProdRef,
        branchProdRef:
          prodBranchId === branchId
            ? branchProdRef
            : doc(
                db,
                SHOPS_COLLECTION,
                normShopId,
                "branches",
                prodBranchId,
                "products",
                productId
              ),
        rootProdRef,
        shopExists: shopSnap.exists(),
        branchExists: prodBranchId === branchId ? branchSnap.exists() : false,
        rootExists:
          rootSnap.exists() &&
          normalizeShopId((rootSnap.data() as Partial<ProductItem>)?.shopId || "") === normShopId,
        data: rawData,
        prodBranchId,
      });
    }

    // Build live stock map keyed by (productId, variantId)
    const liveStockByKey = new Map<string, LiveStockEntry>();
    for (const item of sanitizedItems) {
      if (isServiceOrAdhocProductId(item.productId)) continue;
      const key = getStockLineKey(item.productId, item.variantId);
      if (liveStockByKey.has(key)) continue;

      const loaded = loadedProducts.get(item.productId);
      const prodData = loaded?.data;
      if (!prodData) {
        liveStockByKey.set(key, {
          productId: item.productId,
          name: item.name,
          variantId: item.variantId || undefined,
          variantName: item.variant || undefined,
          exists: false,
          availableStock: 0,
        });
        continue;
      }

      if (item.variantId && Array.isArray(prodData.variants) && prodData.variants.length > 0) {
        const matchedVariant = prodData.variants.find((v) => v.id === item.variantId);
        const variantLabel = matchedVariant
          ? [matchedVariant.size, matchedVariant.color].filter(Boolean).join(" / ") ||
            matchedVariant.sku
          : item.variant;
        liveStockByKey.set(key, {
          productId: item.productId,
          name: prodData.name || item.name,
          variantId: item.variantId,
          variantName: variantLabel || undefined,
          exists: Boolean(matchedVariant),
          availableStock: matchedVariant ? Number(matchedVariant.stockQuantity ?? 0) : 0,
        });
      } else {
        liveStockByKey.set(key, {
          productId: item.productId,
          name: prodData.name || item.name,
          exists: true,
          availableStock: Number(prodData.stockQuantity ?? 0),
        });
      }
    }

    // Phase B: Validate stock before ANY write occurs
    const validation = validateRequestedStockLines(
      sanitizedItems.map((it) => ({
        productId: it.productId,
        name: it.name,
        variantId: it.variantId || undefined,
        variantName: it.variant || undefined,
        quantity: it.quantity,
      })),
      liveStockByKey,
      allowNegativeStock
    );

    if (!validation.valid) {
      throw new StockShortageError(
        validation.errorMessage || "Insufficient stock to complete this sale.",
        validation.shortages
      );
    }

    // Phase C: Atomic Writes — Sale Record + Product/Variant Stock Deductions + Stock Audit Logs
    const rootSaleRef = doc(db, SALES_COLLECTION, saleId);
    const nestedSaleRef = doc(db, SHOPS_COLLECTION, normShopId, SALES_COLLECTION, saleId);

    tx.set(rootSaleRef, saleData);
    tx.set(nestedSaleRef, saleData);

    // Group deductions per productId so multi-variant lines on the same product update atomically
    const itemsByProduct = new Map<string, SaleItemSnapshot[]>();
    for (const item of sanitizedItems) {
      if (isServiceOrAdhocProductId(item.productId)) continue;
      const list = itemsByProduct.get(item.productId) || [];
      list.push(item);
      itemsByProduct.set(item.productId, list);
    }

    updatedStocks.length = 0;

    for (const [productId, prodItems] of itemsByProduct.entries()) {
      const loaded = loadedProducts.get(productId);
      if (!loaded || !loaded.data) continue;

      const prodData = loaded.data;
      let nextVariants = Array.isArray(prodData.variants)
        ? prodData.variants.map((v) => ({ ...v }))
        : undefined;
      let runningParentStock = Number(prodData.stockQuantity ?? 0);

      for (const item of prodItems) {
        let prevLineStock = runningParentStock;
        let nextLineStock = runningParentStock - item.quantity;

        if (item.variantId && nextVariants && nextVariants.length > 0) {
          const vIdx = nextVariants.findIndex((v) => v.id === item.variantId);
          if (vIdx >= 0) {
            prevLineStock = Number(nextVariants[vIdx].stockQuantity ?? 0);
            nextLineStock = prevLineStock - item.quantity;
            nextVariants[vIdx].stockQuantity = nextLineStock;
          }
          runningParentStock = nextVariants.reduce(
            (sum, v) => sum + Number(v.stockQuantity ?? 0),
            0
          );
        } else {
          runningParentStock = nextLineStock;
        }

        const txId = `stk_${now}_${Math.random().toString(36).substring(2, 7)}`;
        const txDocRef = doc(db, SHOPS_COLLECTION, normShopId, "stock_transactions", txId);
        tx.set(txDocRef, {
          id: txId,
          shopId: normShopId,
          branchId: saleData.branchId,
          productId: item.productId,
          productName: item.name,
          sku: item.sku || "",
          barcode: item.barcode || "",
          variantId: item.variantId || "",
          variantName: item.variant || "",
          type: "SALE",
          quantityDelta: -item.quantity,
          previousStock: prevLineStock,
          newStock: nextLineStock,
          reason: `POS Sale: ${invoiceNumber}`,
          referenceNumber: invoiceNumber,
          unitCost: item.costPrice || 0,
          unitSellingPrice: item.unitPrice || 0,
          totalValueChange: -item.quantity * (item.costPrice || 0),
          notes: `Tender: ${saleData.paymentMethod.toUpperCase()} | Customer: ${
            saleData.customer?.name || "Walk-in Guest"
          }`,
          performedBy: {
            userId: input.cashier?.userId || "cashier",
            username: input.cashier?.username || "Cashier",
            role: input.cashier?.role || "cashier",
            displayName:
              input.cashier?.displayName || input.cashier?.username || "Cashier",
          },
          createdAt: now,
        });
      }

      const stockPatch: Record<string, unknown> = {
        stockQuantity: runningParentStock,
        updatedAt: now,
        ...(nextVariants ? { variants: nextVariants } : {}),
      };

      if (loaded.shopExists) {
        tx.update(loaded.shopProdRef, stockPatch);
      }
      if (loaded.branchExists) {
        tx.update(loaded.branchProdRef, stockPatch);
      }
      if (loaded.rootExists) {
        tx.update(loaded.rootProdRef, stockPatch);
      }

      updatedStocks.push({
        productId,
        stockQuantity: runningParentStock,
        ...(nextVariants ? { variants: nextVariants } : {}),
      });
    }
  });

  // 4. Non-blocking post-commit mirrors (branch_stock ledger, loyalty points, storage tracking, promotion stats)
  void (async () => {
    try {
      const [
        { adjustBranchStock },
        { awardLoyaltyPoints },
        { assertAndTrackShopStorageUsage },
        { recordPromotionUsageForSale },
      ] = await Promise.all([
        import("./branchService"),
        import("./customerService"),
        import("./subscriptionService"),
        import("./promotionService"),
      ]);

      await Promise.all([
        ...sanitizedItems
          .filter((it) => !isServiceOrAdhocProductId(it.productId))
          .map((item) =>
            adjustBranchStock(
              normShopId,
              saleData.branchId || "main",
              item.productId,
              -item.quantity,
              input.cashier?.userId || "cashier",
              {
                variantId: item.variantId,
                productName: item.name,
                sku: item.sku,
              }
            ).catch(() => {})
          ),
        saleData.customer?.customerId
          ? awardLoyaltyPoints(
              normShopId,
              saleData.customer.customerId,
              saleData.grandTotal,
              saleData.saleId,
              {
                userId: input.cashier?.userId || "cashier",
                username: input.cashier?.username || "Cashier",
                role: input.cashier?.role || "cashier",
                displayName:
                  input.cashier?.displayName || input.cashier?.username || "Cashier",
              }
            ).catch(() => {})
          : Promise.resolve(),
        assertAndTrackShopStorageUsage(
          normShopId,
          JSON.stringify(saleData).length * 2 + 512
        ).catch(() => {}),
        recordPromotionUsageForSale(normShopId, saleData).catch(() => {}),
      ]);
    } catch {
      // Non-blocking post-sale mirror tasks
    }
  })();

  return { sale: saleData, updatedStocks, allowNegativeStock };
}
