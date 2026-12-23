/**
 * lib/repair/repairHelpers.ts
 *
 * Pure repair job helpers (zero Firebase / Next.js runtime dependencies)
 * so they can be shared across UI, server routes, and Node unit tests.
 */

import type { RepairTicket } from "../types/repair";
import type { SaleItemSnapshot, SaleRecord } from "../types/sale";

const MANAGER_ROLES = new Set([
  "admin",
  "super_admin",
  "root",
  "root_admin",
  "shop_owner",
  "owner",
  "manager",
  "partner",
]);

export function isRepairManagerRole(role?: string | null): boolean {
  if (!role) return false;
  return MANAGER_ROLES.has(role.trim().toLowerCase());
}

export interface RepairJobAlertMeta {
  daysSinceReceived: number;
  isOverdue: boolean;
  isUnclaimed: boolean;
  readyDays: number;
}

/**
 * Computes whether a repair job is overdue (past estimatedCompletionDate) or unclaimed
 * (in Ready status for at least `unclaimedAfterDays`, default 30 days).
 */
export function evaluateRepairJobAlerts(
  job: RepairTicket,
  nowMs: number = Date.now()
): RepairJobAlertMeta {
  const DAY_MS = 86_400_000;
  const created = Number(job.createdAt) || nowMs;
  const daysSinceReceived = Math.max(0, Math.floor((nowMs - created) / DAY_MS));

  const isClosed =
    job.status === "collected" ||
    job.status === "delivered" ||
    job.status === "cancelled";

  const isReady = job.status === "ready_for_collection";

  let isOverdue = false;
  if (!isClosed && !isReady && job.estimatedCompletionDate) {
    const raw = String(job.estimatedCompletionDate).trim();
    const targetMs = raw.includes("T")
      ? new Date(raw).getTime()
      : new Date(`${raw}T23:59:59`).getTime();
    if (Number.isFinite(targetMs) && nowMs > targetMs) {
      isOverdue = true;
    }
  }

  const readySince = job.readyAt || job.updatedAt || created;
  const readyDays = isReady ? Math.max(0, Math.floor((nowMs - readySince) / DAY_MS)) : 0;
  const unclaimedThreshold = Math.max(1, Number(job.unclaimedAfterDays) || 30);
  const isUnclaimed = isReady && readyDays >= unclaimedThreshold;

  return {
    daysSinceReceived,
    isOverdue,
    isUnclaimed,
    readyDays,
  };
}

export type RepairRowState = "done" | "overdue" | "pending";

/**
 * Computes the visual row state for the spreadsheet-style Repair Jobs table:
 * - "done": ready_for_collection, collected, or delivered
 * - "overdue": not done, not cancelled, and past estimatedCompletionDate
 * - "pending": all other open jobs
 */
export function getRepairRowState(
  job: RepairTicket,
  nowMs: number = Date.now()
): RepairRowState {
  if (
    job.status === "ready_for_collection" ||
    job.status === "collected" ||
    job.status === "delivered"
  ) {
    return "done";
  }
  const alerts = evaluateRepairJobAlerts(job, nowMs);
  if (alerts.isOverdue) {
    return "overdue";
  }
  return "pending";
}

/**
 * Formats currency amounts cleanly as "LKR 500" (or "LKR 500.50" when cents exist).
 */
export function formatLkr(amount: number, currency = "LKR"): string {
  const num = Number(amount) || 0;
  const isWhole = Math.abs(num - Math.round(num)) < 0.005;
  const formatted = num.toLocaleString("en-US", {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `${currency} ${formatted}`;
}

export interface RepairOrServiceSaleClassification {
  isRepairOrService: boolean;
  hasRepairJob: boolean;
  hasCustomService: boolean;
  hasCatalogueService: boolean;
  serviceTotal: number;
  partsRevenue: number;
  partsCost: number;
}

/**
 * Returns true if a SaleItemSnapshot represents a service or repair line
 * (Service Catalogue item, Custom Service, Diagnosis Fee, or Repair Job line).
 */
export function isServiceOrRepairSaleItem(it: SaleItemSnapshot): boolean {
  return (
    it.lineType === "service" ||
    it.sku === "SVC" ||
    it.sku === "SVC-REP" ||
    it.sku === "SVC-DIAG" ||
    String(it.productId || "").startsWith("svc_") ||
    Boolean(it.repairJobId || it.repairJobNumber)
  );
}

/**
 * Resolves the unit cost for a single SaleItemSnapshot (product, spare part, or service with optional partsCost).
 * Prefers the frozen `item.costPrice` stamped at checkout, falling back to live catalogue maps when `<= 0`.
 */
export function resolveSaleItemUnitCost(
  it: SaleItemSnapshot,
  maps?: {
    productCostMap?: Map<string, number>;
    repairPartCostMap?: Map<string, number>;
    serviceCostMap?: Map<string, number>;
  }
): number {
  const direct = Number(it.costPrice || 0);
  if (direct > 0) return direct;

  const isServiceLine =
    it.lineType === "service" ||
    it.sku === "SVC" ||
    it.sku === "SVC-REP" ||
    it.sku === "SVC-DIAG" ||
    String(it.productId || "").startsWith("svc_");

  if (isServiceLine) {
    if (it.linkedRepairPartId && maps?.repairPartCostMap) {
      const partKey = it.linkedRepairPartId.toLowerCase();
      if (maps.repairPartCostMap.has(partKey)) {
        const partQty = Math.max(1, Math.floor(Number(it.linkedRepairPartQty) || 1));
        return Math.round(maps.repairPartCostMap.get(partKey)! * partQty * 100) / 100;
      }
    }
    if (maps?.serviceCostMap) {
      if (it.serviceId && maps.serviceCostMap.has(it.serviceId)) {
        return maps.serviceCostMap.get(it.serviceId)!;
      }
      if (it.productId && maps.serviceCostMap.has(it.productId)) {
        return maps.serviceCostMap.get(it.productId)!;
      }
      if (it.name && maps.serviceCostMap.has(it.name.toLowerCase())) {
        return maps.serviceCostMap.get(it.name.toLowerCase())!;
      }
    }
    return 0;
  }

  if (maps?.productCostMap) {
    if (it.productId && maps.productCostMap.has(it.productId)) {
      return maps.productCostMap.get(it.productId)!;
    }
    if (it.sku && maps.productCostMap.has(it.sku.toLowerCase())) {
      return maps.productCostMap.get(it.sku.toLowerCase())!;
    }
    if (it.barcode && maps.productCostMap.has(it.barcode)) {
      return maps.productCostMap.get(it.barcode)!;
    }
  }
  if (maps?.repairPartCostMap) {
    if (it.productId && maps.repairPartCostMap.has(it.productId.toLowerCase())) {
      return maps.repairPartCostMap.get(it.productId.toLowerCase())!;
    }
    if (it.sku && maps.repairPartCostMap.has(it.sku.toLowerCase())) {
      return maps.repairPartCostMap.get(it.sku.toLowerCase())!;
    }
    if (it.name && maps.repairPartCostMap.has(it.name.toLowerCase())) {
      return maps.repairPartCostMap.get(it.name.toLowerCase())!;
    }
  }

  return 0;
}

export interface SplitSaleRevenueAndCogsResult {
  productGross: number;
  productDiscount: number;
  productCogs: number;
  repairServiceGross: number;
  repairServiceDiscount: number;
  repairServiceCogs: number;
}

/**
 * Splits a completed SaleRecord cleanly across Product Sales and Repair & Service channels,
 * allocating bill-level discounts proportionally and counting optional service `partsCost`
 * (stored in `item.costPrice`) into `repairServiceCogs`.
 */
export function splitSaleRevenueAndCogs(
  sale: Pick<SaleRecord, "saleId" | "items" | "subtotal" | "discountAmount" | "taxAmount" | "grandTotal" | "total" | "notes" | "linkedRepairJobs">,
  options?: {
    isLegacyFullRepairSale?: boolean;
    ticketFallbackPartsCost?: number;
    productCostMap?: Map<string, number>;
    repairPartCostMap?: Map<string, number>;
    serviceCostMap?: Map<string, number>;
  }
): SplitSaleRevenueAndCogsResult {
  const disc = Math.max(0, Number(sale.discountAmount || 0));
  const tax = Math.max(0, Number(sale.taxAmount || 0));
  const grandTot = Number(sale.grandTotal || sale.total || 0);
  const sub =
    Number(sale.subtotal || 0) > 0
      ? Number(sale.subtotal)
      : Math.max(0, grandTot + disc - tax);

  const items = Array.isArray(sale.items) ? sale.items : [];
  const isLegacyFullRepair = Boolean(options?.isLegacyFullRepairSale);

  if (items.length === 0) {
    if (isLegacyFullRepair) {
      return {
        productGross: 0,
        productDiscount: 0,
        productCogs: 0,
        repairServiceGross: sub,
        repairServiceDiscount: disc,
        repairServiceCogs: Math.max(0, Number(options?.ticketFallbackPartsCost) || 0),
      };
    }
    return {
      productGross: sub,
      productDiscount: disc,
      productCogs: 0,
      repairServiceGross: 0,
      repairServiceDiscount: 0,
      repairServiceCogs: 0,
    };
  }

  let rawProductGross = 0;
  let rawRepairGross = 0;
  let productCogs = 0;
  let repairServiceCogs = 0;

  for (const it of items) {
    const qty = Math.max(0, Number(it.quantity ?? 1));
    const lineGross =
      Number(it.subtotal) > 0
        ? Number(it.subtotal)
        : Math.max(0, Number(it.unitPrice || 0) * qty);
    const unitCost = resolveSaleItemUnitCost(it, {
      productCostMap: options?.productCostMap,
      repairPartCostMap: options?.repairPartCostMap,
      serviceCostMap: options?.serviceCostMap,
    });
    const lineCost = unitCost * qty;

    const belongsToRepairChannel = isLegacyFullRepair || isServiceOrRepairSaleItem(it);
    if (belongsToRepairChannel) {
      rawRepairGross += lineGross;
      repairServiceCogs += lineCost;
    } else {
      rawProductGross += lineGross;
      productCogs += lineCost;
    }
  }

  const rawTotal = rawProductGross + rawRepairGross;
  let productGross = 0;
  let repairServiceGross = 0;
  let productDiscount = 0;
  let repairServiceDiscount = 0;

  if (rawTotal > 0) {
    const repairRatio = rawRepairGross / rawTotal;
    repairServiceGross = sub * repairRatio;
    productGross = sub - repairServiceGross;
    repairServiceDiscount = disc * repairRatio;
    productDiscount = disc - repairServiceDiscount;
  } else if (isLegacyFullRepair) {
    repairServiceGross = sub;
    repairServiceDiscount = disc;
  } else {
    productGross = sub;
    productDiscount = disc;
  }

  if (
    repairServiceCogs <= 0 &&
    (isLegacyFullRepair || rawRepairGross > 0) &&
    Number(options?.ticketFallbackPartsCost || 0) > 0
  ) {
    repairServiceCogs = Number(options!.ticketFallbackPartsCost);
  }

  return {
    productGross,
    productDiscount,
    productCogs,
    repairServiceGross,
    repairServiceDiscount,
    repairServiceCogs,
  };
}

/**
 * Classifies a completed SaleRecord for the Repair & Service Billing showcase
 * and computes service revenue, parts revenue, and parts cost accurately
 * (including optional `partsCost` stamped as `costPrice` on service lines).
 */
export function classifyRepairOrServiceSale(
  sale: Pick<SaleRecord, "items" | "linkedRepairJobs">
): RepairOrServiceSaleClassification {
  const hasLinkedJobs = Boolean(sale.linkedRepairJobs && sale.linkedRepairJobs.length > 0);
  const hasRepairLine = (sale.items || []).some((it) =>
    Boolean(it.repairJobId || it.repairJobNumber)
  );
  const hasRepairJob = hasLinkedJobs || hasRepairLine;

  let hasCustomService = false;
  let hasCatalogueService = false;
  let serviceTotal = 0;
  let partsRevenue = 0;
  let partsCost = 0;

  for (const it of sale.items || []) {
    const isService =
      it.lineType === "service" ||
      it.sku === "SVC" ||
      it.sku === "SVC-REP" ||
      it.sku === "SVC-DIAG" ||
      (it.productId || "").startsWith("svc_");

    const qty = Number(it.quantity) || 1;
    const lineCost = Math.max(0, Number(it.costPrice) || 0) * qty;

    if (isService) {
      serviceTotal += Number(it.subtotal) || 0;
      partsCost += lineCost;
      const isCustom =
        (it.productId || "").startsWith("svc_custom_") ||
        (it.categoryName || "").toLowerCase() === "custom service";
      if (isCustom) {
        hasCustomService = true;
      } else {
        hasCatalogueService = true;
      }
    } else {
      partsRevenue += Number(it.subtotal) || 0;
      partsCost += lineCost;
    }
  }

  return {
    isRepairOrService: hasRepairJob || hasCustomService || hasCatalogueService,
    hasRepairJob,
    hasCustomService,
    hasCatalogueService,
    serviceTotal,
    partsRevenue,
    partsCost,
  };
}
