/**
 * lib/types/serviceCatalogue.ts
 *
 * Multi-tenant Service Catalogue model (scoped by `shopId` and `branchId`)
 * plus pure unified bill calculation helpers for mixed product + service bills.
 */

import type { AuditUser } from "./catalog";

export type BillLineType = "product" | "service";

export interface ServiceCatalogueItem {
  id: string;
  shopId: string;
  /** "ALL" = available across all branches of the shop, or a specific branchId */
  branchId: string;
  branchName?: string;
  name: string;
  description?: string;
  category: string;
  defaultPrice: number;
  /** Optional internal repair parts cost (LKR) — impacts COGS, P&L, and profit reports */
  partsCost?: number;
  /** Optional linked repair part ID from Repair Parts Stock (`shops/{shopId}/repair_parts`) */
  repairPartId?: string;
  /** Cached name of the linked repair part for quick display */
  repairPartName?: string;
  /** Cached SKU of the linked repair part */
  repairPartSku?: string;
  /** Units of the linked repair part consumed per 1 unit of this service (default 1) */
  repairPartQty?: number;
  /** Shop-configurable per-service tax/SST toggle */
  taxable: boolean;
  /** Optional estimated duration in minutes (e.g. 30, 45, 90) */
  estimatedDurationMinutes?: number;
  active: boolean;
  createdBy: AuditUser;
  createdAt: number;
  updatedAt: number;
  updatedBy?: AuditUser;
}

export interface CreateServiceCatalogueInput {
  branchId?: string;
  branchName?: string;
  name: string;
  description?: string;
  category?: string;
  defaultPrice: number;
  /** Optional internal repair parts cost (LKR) */
  partsCost?: number;
  /** Optional linked repair part ID from Repair Parts Stock */
  repairPartId?: string;
  repairPartName?: string;
  repairPartSku?: string;
  repairPartQty?: number;
  taxable: boolean;
  estimatedDurationMinutes?: number;
  active?: boolean;
}

export const SERVICE_CATEGORIES = [
  "Screen & Display",
  "Battery & Power",
  "Charging & Ports",
  "Software & Unlock",
  "Board & Micro-Soldering",
  "Diagnostics & Cleaning",
  "General Labour",
] as const;

export interface UnifiedBillCalcLine {
  lineKey: string;
  lineType: BillLineType;
  unitPrice: number;
  quantity: number;
  /** Defaults to true for products; per-service configurable for services */
  taxable?: boolean;
  itemDiscountType?: "percentage" | "fixed";
  itemDiscountValue?: number;
}

export interface UnifiedBillTotalsResult {
  productSubtotal: number;
  serviceSubtotal: number;
  subtotal: number;
  discountAmount: number;
  taxableAmount: number;
  nonTaxableAmount: number;
  taxAmount: number;
  grandTotal: number;
  advanceDeduction: number;
  balanceDue: number;
  lineBreakdown: Record<
    string,
    {
      gross: number;
      lineDiscount: number;
      netAfterDiscount: number;
      taxable: boolean;
      lineTax: number;
    }
  >;
}

function roundMoney2(val: number): number {
  return Math.round((Number(val) + Number.EPSILON) * 100) / 100;
}

/**
 * Computes exact subtotal, group or per-line discounts, per-line tax/SST (honouring each
 * service's `taxable` flag), grand total, and balance payable after repair advance deductions.
 */
export function calculateUnifiedBillTotals(
  lines: UnifiedBillCalcLine[],
  discountSetting: { type: "percentage" | "fixed"; value: number; scope?: "group" | "item" },
  taxRatePct: number,
  advanceDeductionRaw = 0
): UnifiedBillTotalsResult {
  const scope = discountSetting.scope || "group";
  const rate = Math.max(0, Number(taxRatePct) || 0) / 100;

  let productSubtotal = 0;
  let serviceSubtotal = 0;

  const grossByLine = lines.map((line) => {
    const qty = Math.max(0, Number(line.quantity) || 0);
    const price = Math.max(0, Number(line.unitPrice) || 0);
    const gross = roundMoney2(qty * price);
    if (line.lineType === "service") {
      serviceSubtotal = roundMoney2(serviceSubtotal + gross);
    } else {
      productSubtotal = roundMoney2(productSubtotal + gross);
    }
    return { line, gross };
  });

  const subtotal = roundMoney2(productSubtotal + serviceSubtotal);

  // 1. Compute discounts (either per-line or bill-wide group discount)
  let totalDiscount = 0;
  const discountByIndex: number[] = [];

  if (subtotal <= 0) {
    for (let i = 0; i < grossByLine.length; i++) discountByIndex.push(0);
  } else if (scope === "item") {
    for (const { line, gross } of grossByLine) {
      const val = Math.max(0, Number(line.itemDiscountValue) || 0);
      let d = 0;
      if (val > 0 && gross > 0) {
        d =
          line.itemDiscountType === "percentage"
            ? roundMoney2((gross * Math.min(100, val)) / 100)
            : roundMoney2(Math.min(gross, val));
      }
      discountByIndex.push(d);
      totalDiscount = roundMoney2(totalDiscount + d);
    }
  } else {
    const rawGroupVal = Math.max(0, Number(discountSetting.value) || 0);
    totalDiscount =
      discountSetting.type === "percentage"
        ? roundMoney2((subtotal * Math.min(100, rawGroupVal)) / 100)
        : roundMoney2(Math.min(subtotal, rawGroupVal));

    // Proportionally allocate group discount across lines so taxable vs non-taxable split is exact
    let allocated = 0;
    for (let i = 0; i < grossByLine.length; i++) {
      const { gross } = grossByLine[i];
      if (i === grossByLine.length - 1) {
        discountByIndex.push(roundMoney2(Math.max(0, totalDiscount - allocated)));
      } else {
        const share = subtotal > 0 ? roundMoney2((totalDiscount * gross) / subtotal) : 0;
        discountByIndex.push(share);
        allocated = roundMoney2(allocated + share);
      }
    }
  }

  // 2. Compute taxable vs non-taxable amounts honoring per-service `taxable` setting
  let taxableAmount = 0;
  let nonTaxableAmount = 0;
  const lineBreakdown: UnifiedBillTotalsResult["lineBreakdown"] = {};

  for (let i = 0; i < grossByLine.length; i++) {
    const { line, gross } = grossByLine[i];
    const lineDiscount = discountByIndex[i] || 0;
    const netAfterDiscount = roundMoney2(Math.max(0, gross - lineDiscount));
    const isTaxable = line.taxable !== false;
    const lineTax = isTaxable ? roundMoney2(netAfterDiscount * rate) : 0;

    if (isTaxable) {
      taxableAmount = roundMoney2(taxableAmount + netAfterDiscount);
    } else {
      nonTaxableAmount = roundMoney2(nonTaxableAmount + netAfterDiscount);
    }

    lineBreakdown[line.lineKey] = {
      gross,
      lineDiscount,
      netAfterDiscount,
      taxable: isTaxable,
      lineTax,
    };
  }

  const taxAmount = roundMoney2(taxableAmount * rate);
  const grandTotal = roundMoney2(Math.max(0, subtotal - totalDiscount + taxAmount));
  const advanceDeduction = roundMoney2(Math.min(grandTotal, Math.max(0, Number(advanceDeductionRaw) || 0)));
  const balanceDue = roundMoney2(Math.max(0, grandTotal - advanceDeduction));

  return {
    productSubtotal,
    serviceSubtotal,
    subtotal,
    discountAmount: totalDiscount,
    taxableAmount,
    nonTaxableAmount,
    taxAmount,
    grandTotal,
    advanceDeduction,
    balanceDue,
    lineBreakdown,
  };
}
