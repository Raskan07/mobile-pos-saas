/**
 * lib/services/saleServerService.ts
 *
 * Authoritative, transactional sale completion with server-side stock validation,
 * unified Product + Service line support, reserved repair part conversion, and
 * single-billing repair job closure.
 *
 * Guarantees inside a single Firestore `runTransaction`:
 * 1. Service lines (`lineType === "service"`) NEVER touch stock.
 * 2. Product lines linked to a reserved repair part (`repairPartUsageId` + `repairJobId`)
 *    convert `reservedQuantity` into final `stockQuantity` deduction and mark `parts_usage`
 *    as `"consumed"`.
 * 3. Ordinary product lines validate `available = stockQuantity - reservedQuantity` against
 *    requested quantity (honoring shop/branch `allowNegativeStock`), aborting with zero
 *    deductions if any item is short.
 * 4. Linked repair jobs are verified not already billed (`!finalSaleId`), marked `"collected"`
 *    and `isLocked: true`, stamped with `finalSaleId` & `finalInvoiceNumber`, and logged in
 *    `status_history`.
 */

import { doc, runTransaction } from "firebase/firestore";
import { db } from "../firebase";
import { normalizeShopId } from "./shopAuthService";
import { fetchEffectiveStockSettings } from "./stockSettingsService";
import {
  getSellableStock,
  getStockLineKey,
  isServiceOrAdhocProductId,
  validateRequestedStockLines,
  type LiveStockEntry,
  type StockShortage,
} from "../stock/oversellPolicy";
import type { CreateSaleInput, SaleItemSnapshot, SaleRecord } from "../types/sale";
import type { ProductItem, ProductVariant } from "../types/catalog";
import type { RepairPartUsage, RepairTicket } from "../types/repair";

const SALES_COLLECTION = "sales";
const SHOPS_COLLECTION = "shops";
const REPAIRS_COLLECTION = "repairs";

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
  reservedQuantity?: number;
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

  // 2. Sanitize line items (preserving explicit product vs service lineType & repair links)
  const sanitizedItems: SaleItemSnapshot[] = input.items.map((item) => {
    const unitPrice = Number(item.unitPrice) || 0;
    const quantity = Number(item.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error(`Invalid quantity for "${item.name || item.productId}".`);
    }
    const discount = Math.max(0, Number(item.discount) || 0);
    const subtotal = Math.max(0, unitPrice * quantity - discount);
    const lineType = item.lineType === "service" ? "service" : "product";

    return {
      lineType,
      ...(item.serviceId ? { serviceId: item.serviceId.trim() } : {}),
      productId:
        item.productId ||
        (lineType === "service" ? `svc_custom_${now}` : `prod_adhoc_${now}`),
      name: (item.name || "Unnamed Item").trim(),
      variant: item.variant?.trim() || "",
      variantId: item.variantId?.trim() || "",
      sku: (item.sku || item.barcode || (lineType === "service" ? "SVC" : "SKU-GEN"))
        .trim()
        .toUpperCase(),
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
      taxable: item.taxable !== false,
      ...(item.repairJobId ? { repairJobId: item.repairJobId.trim() } : {}),
      ...(item.repairJobNumber ? { repairJobNumber: item.repairJobNumber.trim() } : {}),
      ...(item.repairPartUsageId ? { repairPartUsageId: item.repairPartUsageId.trim() } : {}),
      ...(item.linkedRepairPartId
        ? {
            linkedRepairPartId: item.linkedRepairPartId.trim(),
            ...(item.linkedRepairPartName
              ? { linkedRepairPartName: item.linkedRepairPartName.trim() }
              : {}),
            ...(item.linkedRepairPartSku
              ? { linkedRepairPartSku: item.linkedRepairPartSku.trim() }
              : {}),
            linkedRepairPartQty: Math.max(1, Math.floor(Number(item.linkedRepairPartQty) || 1)),
          }
        : {}),
      ...(item.isWarrantyZero ? { isWarrantyZero: true } : {}),
      unit: item.unit?.trim() || (lineType === "service" ? "service" : "pcs"),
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

  const advancePaidAmount = Math.max(
    0,
    Math.min(grandTotal, Number(input.advancePaidAmount) || 0)
  );
  const balanceCollected = Math.max(0, Math.round((grandTotal - advancePaidAmount) * 100) / 100);

  const paymentMethod = input.paymentMethod || "cash";
  const cashReceived =
    paymentMethod === "cash"
      ? Number(input.cashReceived ?? balanceCollected)
      : undefined;
  const change =
    paymentMethod === "cash" && cashReceived !== undefined
      ? Math.max(0, Math.round((cashReceived - balanceCollected) * 100) / 100)
      : undefined;

  // Collect all unique linked repair job IDs across lines & explicit summary
  const linkedJobIdSet = new Set<string>();
  for (const it of sanitizedItems) {
    if (it.repairJobId) linkedJobIdSet.add(it.repairJobId);
  }
  for (const lrj of input.linkedRepairJobs || []) {
    if (lrj.jobId) linkedJobIdSet.add(lrj.jobId);
  }
  const uniqueLinkedJobIds = Array.from(linkedJobIdSet);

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
    ...(advancePaidAmount > 0 ? { advancePaidAmount, balanceCollected } : {}),
    ...(input.linkedRepairJobs && input.linkedRepairJobs.length > 0
      ? { linkedRepairJobs: input.linkedRepairJobs }
      : {}),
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

  // Product lines (non-service, non-adhoc) touch inventory
  const stockProductItems = sanitizedItems.filter(
    (it) => it.lineType !== "service" && !isServiceOrAdhocProductId(it.productId)
  );
  // Service lines explicitly linked to a Repair Parts Stock item also deduct from `repair_parts`
  // (skip if the same repair job already has an explicit product/part line for that partId to prevent double deduction)
  const reservedPartIdsByJob = new Set(
    stockProductItems
      .filter((it) => it.repairJobId)
      .map((it) => `${it.repairJobId}::${it.productId}`)
  );
  const serviceLinkedPartItems = sanitizedItems.filter(
    (it) =>
      it.lineType === "service" &&
      Boolean(it.linkedRepairPartId) &&
      !(it.repairJobId && reservedPartIdsByJob.has(`${it.repairJobId}::${it.linkedRepairPartId}`))
  );

  const uniqueProductIds = Array.from(
    new Set([
      ...stockProductItems.map((it) => it.productId),
      ...serviceLinkedPartItems.map((it) => it.linkedRepairPartId!),
    ])
  );

  // Reserved repair part refs to read inside the transaction
  const reservedPartEntries = stockProductItems
    .filter((it) => Boolean(it.repairJobId && it.repairPartUsageId))
    .map((it) => ({
      repairJobId: it.repairJobId!,
      partUsageId: it.repairPartUsageId!,
      key: `${it.repairJobId}::${it.repairPartUsageId}`,
    }));

  const updatedStocks: UpdatedStockResult[] = [];

  // 3. Atomic Firestore Transaction:
  //    Reads ALL products, repair jobs, and reserved parts BEFORE writing anything.
  await runTransaction(db, async (tx) => {
    type LoadedProductState = {
      productId: string;
      repairPartRef: ReturnType<typeof doc>;
      shopProdRef: ReturnType<typeof doc>;
      branchProdRef: ReturnType<typeof doc>;
      rootProdRef: ReturnType<typeof doc>;
      repairPartExists: boolean;
      shopExists: boolean;
      branchExists: boolean;
      rootExists: boolean;
      data: ProductItem | null;
      prodBranchId: string;
    };

    const loadedProducts = new Map<string, LoadedProductState>();
    const loadedRepairJobs = new Map<
      string,
      { ref: ReturnType<typeof doc>; data: RepairTicket }
    >();
    const loadedReservedParts = new Map<
      string,
      { ref: ReturnType<typeof doc>; data: RepairPartUsage | null }
    >();

    // Phase A1: Read all product & repair_parts documents
    for (const productId of uniqueProductIds) {
      const repairPartRef = doc(db, SHOPS_COLLECTION, normShopId, "repair_parts", productId);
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

      const [repairPartSnap, shopSnap, branchSnap, rootSnap] = await Promise.all([
        tx.get(repairPartRef),
        tx.get(shopProdRef),
        tx.get(branchProdRef),
        tx.get(rootProdRef),
      ]);

      let rawData: ProductItem | null = null;
      if (repairPartSnap.exists()) {
        const rp = repairPartSnap.data() as Record<string, unknown>;
        rawData = {
          id: repairPartSnap.id,
          shopId: normShopId,
          branchId: String(rp.branchId || branchId),
          name: String(rp.name || "Repair Part"),
          sku: String(rp.sku || ""),
          costPrice: Number(rp.costPrice ?? rp.costPriceLKR ?? 0) || 0,
          sellingPrice: Number(rp.sellingPrice ?? rp.sellingPriceLKR ?? 0) || 0,
          stockQuantity: Number(rp.stockQuantity ?? rp.inStockQty ?? 0) || 0,
          reservedQuantity: Math.max(0, Number(rp.reservedQuantity ?? 0) || 0),
        } as ProductItem;
      } else if (branchSnap.exists()) {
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
        repairPartRef,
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
        repairPartExists: repairPartSnap.exists(),
        shopExists: shopSnap.exists(),
        branchExists: prodBranchId === branchId ? branchSnap.exists() : false,
        rootExists:
          rootSnap.exists() &&
          normalizeShopId((rootSnap.data() as Partial<ProductItem>)?.shopId || "") === normShopId,
        data: rawData,
        prodBranchId,
      });
    }

    // Phase A2: Read all linked repair jobs (enforce single billing!)
    for (const jobId of uniqueLinkedJobIds) {
      const jobRef = doc(db, SHOPS_COLLECTION, normShopId, REPAIRS_COLLECTION, jobId);
      const jobSnap = await tx.get(jobRef);
      if (!jobSnap.exists()) {
        throw new Error(`Linked repair job (${jobId}) was not found.`);
      }
      const jobData = { id: jobSnap.id, ...(jobSnap.data() as Omit<RepairTicket, "id">) } as RepairTicket;
      if (normalizeShopId(jobData.shopId) !== normShopId) {
        throw new Error("Security violation: repair job does not belong to this shop.");
      }
      if (jobData.finalSaleId) {
        throw new Error(
          `Repair job ${jobData.ticketNumber} has already been billed on invoice ${
            jobData.finalInvoiceNumber || jobData.finalSaleId
          }. Each repair job can only be billed once.`
        );
      }
      loadedRepairJobs.set(jobId, { ref: jobRef, data: jobData });
    }

    // Phase A3: Read all reserved repair part entries
    for (const rp of reservedPartEntries) {
      if (loadedReservedParts.has(rp.key)) continue;
      const partRef = doc(
        db,
        SHOPS_COLLECTION,
        normShopId,
        REPAIRS_COLLECTION,
        rp.repairJobId,
        "parts_usage",
        rp.partUsageId
      );
      const partSnap = await tx.get(partRef);
      loadedReservedParts.set(rp.key, {
        ref: partRef,
        data: partSnap.exists() ? (partSnap.data() as RepairPartUsage) : null,
      });
    }

    // Authoritatively hydrate costPrice on service lines linked to Repair Parts Stock
    for (const svcItem of serviceLinkedPartItems) {
      const partId = svcItem.linkedRepairPartId!;
      const loadedPart = loadedProducts.get(partId);
      const partQtyPerSvc = Math.max(1, Math.floor(Number(svcItem.linkedRepairPartQty) || 1));
      if (loadedPart?.data) {
        if (!svcItem.linkedRepairPartName && loadedPart.data.name) {
          svcItem.linkedRepairPartName = loadedPart.data.name;
        }
        if (!svcItem.linkedRepairPartSku && loadedPart.data.sku) {
          svcItem.linkedRepairPartSku = loadedPart.data.sku;
        }
        if ((Number(svcItem.costPrice) || 0) <= 0 && (Number(loadedPart.data.costPrice) || 0) > 0) {
          svcItem.costPrice =
            Math.round(Number(loadedPart.data.costPrice) * partQtyPerSvc * 100) / 100;
        }
      }
    }

    // Phase B: Validate UNRESERVED (ordinary) product lines AND service-linked repair parts
    // against sellable stock (`stockQuantity - reservedQuantity`)
    const ordinaryProductItems = stockProductItems.filter((it) => {
      if (it.repairJobId && it.repairPartUsageId) {
        const loaded = loadedReservedParts.get(`${it.repairJobId}::${it.repairPartUsageId}`);
        if (loaded?.data && loaded.data.status === "reserved") {
          return false; // Already reserved for this job; validated at reservation time
        }
      }
      return true;
    });

    const requestedValidationLines = [
      ...ordinaryProductItems.map((it) => ({
        productId: it.productId,
        name: it.name,
        variantId: it.variantId || undefined,
        variantName: it.variant || undefined,
        quantity: it.quantity,
      })),
      ...serviceLinkedPartItems.map((it) => ({
        productId: it.linkedRepairPartId!,
        name: `${it.linkedRepairPartName || "Repair Part"} (for ${it.name})`,
        variantId: undefined,
        variantName: undefined,
        quantity: it.quantity * Math.max(1, Math.floor(Number(it.linkedRepairPartQty) || 1)),
      })),
    ];

    if (requestedValidationLines.length > 0) {
      const liveStockByKey = new Map<string, LiveStockEntry>();
      for (const reqLine of requestedValidationLines) {
        const key = getStockLineKey(reqLine.productId, reqLine.variantId);
        if (liveStockByKey.has(key)) continue;

        const loaded = loadedProducts.get(reqLine.productId);
        const prodData = loaded?.data;
        if (!prodData) {
          liveStockByKey.set(key, {
            productId: reqLine.productId,
            name: reqLine.name,
            variantId: reqLine.variantId || undefined,
            variantName: reqLine.variantName || undefined,
            exists: false,
            availableStock: 0,
          });
          continue;
        }

        if (reqLine.variantId && Array.isArray(prodData.variants) && prodData.variants.length > 0) {
          const matchedVariant = prodData.variants.find((v) => v.id === reqLine.variantId);
          const variantLabel = matchedVariant
            ? [matchedVariant.size, matchedVariant.color].filter(Boolean).join(" / ") ||
              matchedVariant.sku
            : reqLine.variantName;
          const sellable = matchedVariant
            ? getSellableStock(matchedVariant.stockQuantity, matchedVariant.reservedQuantity)
            : 0;
          liveStockByKey.set(key, {
            productId: reqLine.productId,
            name: prodData.name || reqLine.name,
            variantId: reqLine.variantId,
            variantName: variantLabel || undefined,
            exists: Boolean(matchedVariant),
            availableStock: sellable,
          });
        } else {
          const sellable = getSellableStock(prodData.stockQuantity, prodData.reservedQuantity);
          liveStockByKey.set(key, {
            productId: reqLine.productId,
            name: prodData.name || reqLine.name,
            exists: true,
            availableStock: sellable,
          });
        }
      }

      const validation = validateRequestedStockLines(
        requestedValidationLines,
        liveStockByKey,
        allowNegativeStock
      );

      if (!validation.valid) {
        throw new StockShortageError(
          validation.errorMessage || "Insufficient stock to complete this sale.",
          validation.shortages
        );
      }
    }

    // Phase C1: Write unified Sale Record
    const rootSaleRef = doc(db, SALES_COLLECTION, saleId);
    const nestedSaleRef = doc(db, SHOPS_COLLECTION, normShopId, SALES_COLLECTION, saleId);
    tx.set(rootSaleRef, saleData);
    tx.set(nestedSaleRef, saleData);

    // Phase C2: Deduct product stock + service-linked repair parts stock (and release reservedQuantity for repair parts) + audit logs
    type StockDeductionEntry = {
      productId: string;
      name: string;
      sku: string;
      barcode: string;
      variantId: string;
      variant: string;
      quantity: number;
      unitCost: number;
      unitSellingPrice: number;
      repairJobId?: string;
      repairJobNumber?: string;
      repairPartUsageId?: string;
      reason: string;
    };

    const deductionsByProduct = new Map<string, StockDeductionEntry[]>();
    for (const item of stockProductItems) {
      const list = deductionsByProduct.get(item.productId) || [];
      list.push({
        productId: item.productId,
        name: item.name,
        sku: item.sku || "",
        barcode: item.barcode || "",
        variantId: item.variantId || "",
        variant: item.variant || "",
        quantity: item.quantity,
        unitCost: item.costPrice || 0,
        unitSellingPrice: item.unitPrice || 0,
        repairJobId: item.repairJobId,
        repairJobNumber: item.repairJobNumber,
        repairPartUsageId: item.repairPartUsageId,
        reason: item.repairJobNumber
          ? `Repair Part Consumed (${item.repairJobNumber}) · ${invoiceNumber}`
          : `POS Sale: ${invoiceNumber}`,
      });
      deductionsByProduct.set(item.productId, list);
    }

    for (const svcItem of serviceLinkedPartItems) {
      const partId = svcItem.linkedRepairPartId!;
      const partQtyPerSvc = Math.max(1, Math.floor(Number(svcItem.linkedRepairPartQty) || 1));
      const totalPartQty = svcItem.quantity * partQtyPerSvc;
      const loadedPart = loadedProducts.get(partId);
      const unitPartCost =
        loadedPart?.data?.costPrice ??
        (partQtyPerSvc > 0 ? (Number(svcItem.costPrice) || 0) / partQtyPerSvc : 0);
      const list = deductionsByProduct.get(partId) || [];
      list.push({
        productId: partId,
        name: svcItem.linkedRepairPartName || loadedPart?.data?.name || "Repair Part",
        sku: svcItem.linkedRepairPartSku || loadedPart?.data?.sku || "",
        barcode: "",
        variantId: "",
        variant: "",
        quantity: totalPartQty,
        unitCost: unitPartCost,
        unitSellingPrice: svcItem.unitPrice || 0,
        repairJobId: svcItem.repairJobId,
        repairJobNumber: svcItem.repairJobNumber,
        reason: `Service Part Consumed (${svcItem.name}) · ${invoiceNumber}`,
      });
      deductionsByProduct.set(partId, list);
    }

    updatedStocks.length = 0;

    for (const [productId, prodItems] of deductionsByProduct.entries()) {
      const loaded = loadedProducts.get(productId);
      if (!loaded || !loaded.data) continue;

      const prodData = loaded.data;
      let nextVariants = Array.isArray(prodData.variants)
        ? prodData.variants.map((v) => ({ ...v }))
        : undefined;
      let runningParentStock = Number(prodData.stockQuantity ?? 0);
      let runningParentReserved = Math.max(0, Number(prodData.reservedQuantity ?? 0));

      for (const item of prodItems) {
        const partKey =
          item.repairJobId && item.repairPartUsageId
            ? `${item.repairJobId}::${item.repairPartUsageId}`
            : null;
        const partEntry = partKey ? loadedReservedParts.get(partKey) : undefined;
        const wasReserved = Boolean(partEntry?.data && partEntry.data.status === "reserved");

        let prevLineStock = runningParentStock;
        let nextLineStock = runningParentStock - item.quantity;

        if (item.variantId && nextVariants && nextVariants.length > 0) {
          const vIdx = nextVariants.findIndex((v) => v.id === item.variantId);
          if (vIdx >= 0) {
            prevLineStock = Number(nextVariants[vIdx].stockQuantity ?? 0);
            nextLineStock = prevLineStock - item.quantity;
            nextVariants[vIdx].stockQuantity = nextLineStock;
            if (wasReserved) {
              const prevVarRes = Math.max(0, Number(nextVariants[vIdx].reservedQuantity ?? 0));
              nextVariants[vIdx].reservedQuantity = Math.max(0, prevVarRes - item.quantity);
            }
          }
          runningParentStock = nextVariants.reduce(
            (sum, v) => sum + Number(v.stockQuantity ?? 0),
            0
          );
          runningParentReserved = nextVariants.reduce(
            (sum, v) => sum + Math.max(0, Number(v.reservedQuantity ?? 0)),
            0
          );
        } else {
          runningParentStock = nextLineStock;
          if (wasReserved) {
            runningParentReserved = Math.max(0, runningParentReserved - item.quantity);
          }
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
          reason: item.reason,
          referenceNumber: invoiceNumber,
          unitCost: item.unitCost || 0,
          unitSellingPrice: item.unitSellingPrice || 0,
          totalValueChange: -item.quantity * (item.unitCost || 0),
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

        // Mark reserved repair part usage as consumed
        if (wasReserved && partEntry?.ref) {
          tx.update(partEntry.ref, {
            status: "consumed",
            stockTransactionId: txId,
            updatedAt: now,
          });
        }
      }

      const stockPatch: Record<string, unknown> = {
        stockQuantity: runningParentStock,
        reservedQuantity: runningParentReserved,
        updatedAt: now,
        ...(nextVariants ? { variants: nextVariants } : {}),
      };

      if (loaded.repairPartExists) {
        tx.update(loaded.repairPartRef, {
          stockQuantity: runningParentStock,
          inStockQty: runningParentStock,
          reservedQuantity: runningParentReserved,
          updatedAt: now,
        });
      }
      if (loaded.shopExists) tx.update(loaded.shopProdRef, stockPatch);
      if (loaded.branchExists) tx.update(loaded.branchProdRef, stockPatch);
      if (loaded.rootExists) tx.update(loaded.rootProdRef, stockPatch);

      updatedStocks.push({
        productId,
        stockQuantity: runningParentStock,
        reservedQuantity: runningParentReserved,
        ...(nextVariants ? { variants: nextVariants } : {}),
      });
    }

    // Phase C3: Mark all linked repair jobs Collected & Locked with timestamped history log
    for (const [jobId, { ref: jobRef, data: jobData }] of loadedRepairJobs.entries()) {
      tx.update(jobRef, {
        status: "collected",
        isLocked: true,
        finalSaleId: saleId,
        finalInvoiceNumber: invoiceNumber,
        billedAt: now,
        closedAt: now,
        balanceDue: 0,
        totalPaid: Math.max(jobData.totalPaid || 0, jobData.estimatedCost || 0),
        updatedAt: now,
      });

      const histId = `hist_${now}_${Math.random().toString(36).substring(2, 6)}`;
      const histRef = doc(
        db,
        SHOPS_COLLECTION,
        normShopId,
        REPAIRS_COLLECTION,
        jobId,
        "status_history",
        histId
      );
      tx.set(histRef, {
        id: histId,
        ticketId: jobId,
        shopId: normShopId,
        branchId: saleData.branchId,
        fromStatus: jobData.status,
        toStatus: "collected",
        reason: `Billed and collected via POS Invoice ${invoiceNumber}`,
        performedBy: {
          userId: input.cashier?.userId || "cashier",
          username: input.cashier?.username || "Cashier",
          role: input.cashier?.role || "cashier",
          displayName: input.cashier?.displayName || input.cashier?.username || "Cashier",
        },
        timestamp: now,
        createdAt: now,
        updatedAt: now,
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
        ...stockProductItems.map((item) =>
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
