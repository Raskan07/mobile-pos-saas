/**
 * tests/unifiedBillingAndRepair.test.mts
 *
 * Unit tests for unified Products + Services billing math, reserved repair part
 * stock isolation, repair overdue/unclaimed alerts, and RBAC manager checks.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { calculateUnifiedBillTotals } from "../lib/types/serviceCatalogue.ts";
import {
  getSellableStock,
  getStockLineKey,
  isProductCardOutOfStock,
  validateRequestedStockLines,
} from "../lib/stock/oversellPolicy.ts";
import {
  classifyRepairOrServiceSale,
  evaluateRepairJobAlerts,
  formatLkr,
  getRepairRowState,
  isRepairManagerRole,
  splitSaleRevenueAndCogs,
} from "../lib/repair/repairHelpers.ts";
import { computeSalesAnalytics } from "../lib/services/salesAnalyticsService.ts";
import type { RepairTicket } from "../lib/types/repair.ts";
import type { SaleRecord } from "../lib/types/sale.ts";

test("calculateUnifiedBillTotals: mixed product + service bill with group discount, mixed taxability, and advance deduction", () => {
  const result = calculateUnifiedBillTotals(
    [
      { lineKey: "p1", lineType: "product", unitPrice: 2000, quantity: 1, taxable: true },
      { lineKey: "p2", lineType: "product", unitPrice: 8000, quantity: 1, taxable: true },
      { lineKey: "s1", lineType: "service", unitPrice: 3000, quantity: 1, taxable: true },
      { lineKey: "s2", lineType: "service", unitPrice: 2000, quantity: 1, taxable: false },
    ],
    { type: "percentage", value: 10, scope: "group" },
    10,
    4000
  );

  assert.equal(result.productSubtotal, 10000);
  assert.equal(result.serviceSubtotal, 5000);
  assert.equal(result.subtotal, 15000);
  assert.equal(result.discountAmount, 1500);
  assert.equal(result.taxableAmount, 11700);
  assert.equal(result.taxAmount, 1170);
  assert.equal(result.grandTotal, 14670);
  assert.equal(result.advanceDeduction, 4000);
  assert.equal(result.balanceDue, 10670);
});

test("calculateUnifiedBillTotals: per-line discounts and capped advance payment", () => {
  const result = calculateUnifiedBillTotals(
    [
      {
        lineKey: "p1",
        lineType: "product",
        unitPrice: 5000,
        quantity: 1,
        taxable: true,
        itemDiscountType: "fixed",
        itemDiscountValue: 500,
      },
      {
        lineKey: "s1",
        lineType: "service",
        unitPrice: 2000,
        quantity: 1,
        taxable: false,
        itemDiscountType: "percentage",
        itemDiscountValue: 25,
      },
    ],
    { type: "fixed", value: 0, scope: "item" },
    8,
    10000
  );

  assert.equal(result.subtotal, 7000);
  assert.equal(result.discountAmount, 1000);
  assert.equal(result.taxableAmount, 4500);
  assert.equal(result.taxAmount, 360);
  assert.equal(result.grandTotal, 6360);
  assert.equal(result.advanceDeduction, 6360);
  assert.equal(result.balanceDue, 0);
});

test("calculateUnifiedBillTotals: warranty return at zero price", () => {
  const result = calculateUnifiedBillTotals(
    [
      { lineKey: "w1", lineType: "service", unitPrice: 0, quantity: 1, taxable: true },
      { lineKey: "w2", lineType: "product", unitPrice: 0, quantity: 1, taxable: true },
    ],
    { type: "fixed", value: 0, scope: "group" },
    15,
    0
  );

  assert.equal(result.subtotal, 0);
  assert.equal(result.taxAmount, 0);
  assert.equal(result.grandTotal, 0);
  assert.equal(result.balanceDue, 0);
});

test("getSellableStock & oversell policy: reserved repair parts are excluded from walk-in sellable stock", () => {
  const sellable = getSellableStock(2, 2);
  assert.equal(sellable, 0);
  assert.equal(isProductCardOutOfStock({ stock: sellable }, false), true);
  assert.equal(isProductCardOutOfStock({ stock: sellable }, true), false);

  const liveMap = new Map([
    [
      getStockLineKey("bat-15"),
      {
        productId: "bat-15",
        name: "iPhone 15 Battery",
        exists: true,
        availableStock: getSellableStock(3, 2), // 1 sellable (3 physical - 2 reserved)
      },
    ],
  ]);

  const result = validateRequestedStockLines(
    [
      {
        productId: "bat-15",
        name: "iPhone 15 Battery",
        quantity: 2,
      },
    ],
    liveMap,
    false
  );
  assert.equal(result.valid, false);
  assert.equal(result.shortages.length, 1);
  assert.equal(result.shortages[0].currentStock, 1);
  assert.equal(result.shortages[0].requestedQuantity, 2);
});

test("evaluateRepairJobAlerts: detects overdue and unclaimed ready jobs accurately", () => {
  const now = new Date("2026-12-05T12:00:00Z").getTime();
  const DAY = 24 * 60 * 60 * 1000;

  const baseTicket = {
    id: "rep-1",
    shopId: "SHOP-1",
    branchId: "main",
    ticketNumber: "RP-0001",
    customerId: "c1",
    customerName: "Ali",
    customerPhone: "0771234567",
    deviceBrand: "Apple",
    deviceModel: "iPhone 15",
    deviceType: "phone",
    problemDescription: "Cracked screen",
    priority: "normal",
    status: "in_repair",
    estimatedCost: 25000,
    actualPartsCost: 0,
    actualLaborCost: 0,
    totalCost: 25000,
    advancePaid: 5000,
    totalPaid: 5000,
    balanceDue: 20000,
    paymentStatus: "partial",
    createdBy: { userId: "u1", username: "tech", role: "technician" },
    createdAt: now - 5 * DAY,
    updatedAt: now - 1 * DAY,
    estimatedCompletionDate: "2026-12-03",
  } as unknown as RepairTicket;

  const overdueAlert = evaluateRepairJobAlerts(baseTicket, now);
  assert.equal(overdueAlert.daysSinceReceived, 5);
  assert.equal(overdueAlert.isOverdue, true);
  assert.equal(overdueAlert.isUnclaimed, false);

  const readyUnclaimedTicket: RepairTicket = {
    ...baseTicket,
    status: "ready_for_collection",
    readyAt: now - 35 * DAY,
    unclaimedAfterDays: 30,
  };
  const unclaimedAlert = evaluateRepairJobAlerts(readyUnclaimedTicket, now);
  assert.equal(unclaimedAlert.isOverdue, false);
  assert.equal(unclaimedAlert.isUnclaimed, true);
  assert.equal(unclaimedAlert.readyDays, 35);

  const collectedTicket: RepairTicket = {
    ...readyUnclaimedTicket,
    status: "collected",
  };
  const collectedAlert = evaluateRepairJobAlerts(collectedTicket, now);
  assert.equal(collectedAlert.isOverdue, false);
  assert.equal(collectedAlert.isUnclaimed, false);
});

test("isRepairManagerRole: distinguishes managers/admins from technicians/cashiers", () => {
  assert.equal(isRepairManagerRole("admin"), true);
  assert.equal(isRepairManagerRole("super_admin"), true);
  assert.equal(isRepairManagerRole("shop_owner"), true);
  assert.equal(isRepairManagerRole("manager"), true);
  assert.equal(isRepairManagerRole("technician"), false);
  assert.equal(isRepairManagerRole("cashier"), false);
  assert.equal(isRepairManagerRole(undefined), false);
});

test("classifyRepairOrServiceSale: separates repair bills, custom service bills, parts cost, and excludes product-only bills", () => {
  const productOnly = classifyRepairOrServiceSale({
    items: [
      {
        lineType: "product",
        productId: "p1",
        name: "Silicone Case",
        sku: "CASE-1",
        unitPrice: 1500,
        costPrice: 500,
        quantity: 1,
        discount: 0,
        subtotal: 1500,
      },
    ],
  });
  assert.equal(productOnly.isRepairOrService, false);

  const customServiceBill = classifyRepairOrServiceSale({
    items: [
      {
        lineType: "service",
        productId: "svc_custom_123",
        name: "Water Damage Cleaning",
        sku: "SVC",
        categoryName: "Custom Service",
        unitPrice: 3500,
        costPrice: 0,
        quantity: 1,
        discount: 0,
        subtotal: 3500,
      },
    ],
  });
  assert.equal(customServiceBill.isRepairOrService, true);
  assert.equal(customServiceBill.hasCustomService, true);
  assert.equal(customServiceBill.hasRepairJob, false);
  assert.equal(customServiceBill.serviceTotal, 3500);

  const repairBillWithPart = classifyRepairOrServiceSale({
    linkedRepairJobs: [
      { jobId: "rep-1", jobNumber: "RP-0001", deviceLabel: "Pixel 8", advanceApplied: 2000 },
    ],
    items: [
      {
        lineType: "product",
        productId: "rpart_123",
        name: "Pixel 8 Battery",
        sku: "PRT-101",
        unitPrice: 9000,
        costPrice: 4500,
        quantity: 1,
        discount: 0,
        subtotal: 9000,
        repairJobId: "rep-1",
        repairJobNumber: "RP-0001",
      },
      {
        lineType: "service",
        productId: "svc_bat",
        name: "Battery Replacement",
        sku: "SVC-REP",
        unitPrice: 2500,
        costPrice: 0,
        quantity: 1,
        discount: 0,
        subtotal: 2500,
        repairJobId: "rep-1",
        repairJobNumber: "RP-0001",
      },
    ],
  });
  assert.equal(repairBillWithPart.isRepairOrService, true);
  assert.equal(repairBillWithPart.hasRepairJob, true);
  assert.equal(repairBillWithPart.serviceTotal, 2500);
  assert.equal(repairBillWithPart.partsRevenue, 9000);
  assert.equal(repairBillWithPart.partsCost, 4500);
});

test("getRepairRowState & formatLkr: maps Done, Pending, Overdue rows and formats LKR 500 cleanly", () => {
  const now = new Date("2026-12-16T12:00:00Z").getTime();
  const base = {
    id: "r1",
    shopId: "SHOP-1",
    branchId: "main",
    ticketNumber: "RP-0001",
    customerName: "Nimal",
    customerPhone: "0771234567",
    brand: "Apple",
    model: "iPhone 14 Pro Max",
    status: "in_repair",
    estimatedCompletionDate: "2026-12-20",
    createdAt: now - 86_400_000,
    updatedAt: now,
  } as unknown as RepairTicket;

  assert.equal(getRepairRowState(base, now), "pending");
  assert.equal(
    getRepairRowState({ ...base, estimatedCompletionDate: "2026-12-10" }, now),
    "overdue"
  );
  assert.equal(
    getRepairRowState(
      { ...base, status: "ready_for_collection", estimatedCompletionDate: "2026-12-10" },
      now
    ),
    "done"
  );
  assert.equal(
    getRepairRowState({ ...base, status: "collected" }, now),
    "done"
  );

  assert.equal(formatLkr(500), "LKR 500");
  assert.equal(formatLkr(12500), "LKR 12,500");
  assert.equal(formatLkr(500.5), "LKR 500.50");
  assert.equal(formatLkr(0), "LKR 0");
});

test("splitSaleRevenueAndCogs & classifyRepairOrServiceSale: optional service partsCost flows into COGS and profit reports", () => {
  // 1. Mixed unified POS bill: retail product + catalogue service with optional repair parts cost
  const mixedSale = {
    saleId: "sale_mixed_1",
    subtotal: 6000,
    discountAmount: 600,
    taxAmount: 0,
    grandTotal: 5400,
    total: 5400,
    items: [
      {
        lineType: "product" as const,
        productId: "prod_cover",
        name: "Back Cover",
        sku: "COV-01",
        unitPrice: 1000,
        costPrice: 400,
        quantity: 1,
        discount: 0,
        subtotal: 1000,
      },
      {
        lineType: "service" as const,
        serviceId: "svc_cat_bat",
        productId: "svc_cat_bat",
        name: "Battery Replacement",
        sku: "SVC",
        categoryName: "Battery & Power",
        unitPrice: 5000,
        costPrice: 2200, // Optional repair parts cost configured in Service Catalogue
        quantity: 1,
        discount: 0,
        subtotal: 5000,
      },
    ],
  };

  const split = splitSaleRevenueAndCogs(mixedSale);
  assert.equal(split.productGross, 1000);
  assert.equal(split.productDiscount, 100);
  assert.equal(split.productCogs, 400);
  assert.equal(split.repairServiceGross, 5000);
  assert.equal(split.repairServiceDiscount, 500);
  assert.equal(split.repairServiceCogs, 2200);

  const classified = classifyRepairOrServiceSale(mixedSale);
  assert.equal(classified.isRepairOrService, true);
  assert.equal(classified.hasCatalogueService, true);
  assert.equal(classified.serviceTotal, 5000);
  // Both product cost (400) and service parts cost (2200) are included
  assert.equal(classified.partsCost, 2600);

  // 2. Service with NO optional partsCost (pure labour) keeps COGS = 0;
  //    service with fallback lookup in serviceCostMap picks up partsCost
  const serviceCostMap = new Map<string, number>([["svc_cat_screen", 8500]]);
  const fallbackSplit = splitSaleRevenueAndCogs(
    {
      saleId: "sale_svc_2",
      subtotal: 15000,
      discountAmount: 0,
      taxAmount: 0,
      grandTotal: 15000,
      total: 15000,
      items: [
        {
          lineType: "service",
          serviceId: "svc_cat_screen",
          productId: "svc_cat_screen",
          name: "Display Replacement",
          sku: "SVC",
          unitPrice: 12000,
          costPrice: 0,
          quantity: 1,
          discount: 0,
          subtotal: 12000,
        },
        {
          lineType: "service",
          serviceId: "svc_cat_software",
          productId: "svc_cat_software",
          name: "Software Update",
          sku: "SVC",
          unitPrice: 3000,
          costPrice: 0,
          quantity: 1,
          discount: 0,
          subtotal: 3000,
        },
      ],
    },
    { serviceCostMap }
  );
  assert.equal(fallbackSplit.productGross, 0);
  assert.equal(fallbackSplit.repairServiceGross, 15000);
  assert.equal(fallbackSplit.repairServiceCogs, 8500);
});

test("computeSalesAnalytics: includes service repair parts cost in totalCogs, servicePartsCost, and grossProfit", () => {
  const analytics = computeSalesAnalytics([
    {
      saleId: "s1",
      invoiceNumber: "INV-1",
      shopId: "SHOP-1",
      branchId: "main",
      cashierId: "u1",
      cashierName: "Cashier",
      paymentMethod: "cash",
      status: "completed",
      subtotal: 6000,
      discountAmount: 0,
      taxAmount: 0,
      grandTotal: 6000,
      total: 6000,
      itemCount: 2,
      createdAt: Date.now(),
      items: [
        {
          lineType: "product",
          productId: "p1",
          name: "Back Cover",
          sku: "COV-01",
          unitPrice: 1000,
          costPrice: 400,
          quantity: 1,
          discount: 0,
          subtotal: 1000,
        },
        {
          lineType: "service",
          serviceId: "svc_1",
          productId: "svc_1",
          name: "Battery Replacement",
          sku: "SVC",
          unitPrice: 5000,
          costPrice: 2200,
          quantity: 1,
          discount: 0,
          subtotal: 5000,
        },
      ],
    } as unknown as SaleRecord,
  ]);

  assert.equal(analytics.kpis.netRevenue, 6000);
  assert.equal(analytics.kpis.totalCogs, 2600);
  assert.equal(analytics.kpis.servicePartsCost, 2200);
  assert.equal(analytics.kpis.grossProfit, 3400);
  assert.equal(Math.round(analytics.kpis.grossMarginPct * 10) / 10, 56.7);
});

test("splitSaleRevenueAndCogs: resolves service linkedRepairPartId cost from Repair Parts Stock map & multiplies by linkedRepairPartQty", () => {
  const repairPartCostMap = new Map<string, number>([["rpart_iphone14_bat", 3200]]);
  const res = splitSaleRevenueAndCogs(
    {
      saleId: "sale_linked_part",
      subtotal: 15000,
      discountAmount: 0,
      taxAmount: 0,
      grandTotal: 15000,
      total: 15000,
      items: [
        {
          lineType: "service",
          serviceId: "svc_cat_bat_replace",
          productId: "svc_cat_bat_replace",
          name: "iPhone 14 Battery Replacement",
          sku: "SVC",
          unitPrice: 7500,
          costPrice: 0,
          quantity: 2,
          discount: 0,
          subtotal: 15000,
          linkedRepairPartId: "rpart_iphone14_bat",
          linkedRepairPartName: "iPhone 14 Original Battery",
          linkedRepairPartSku: "BAT-IP14",
          linkedRepairPartQty: 1,
        },
      ],
    },
    { repairPartCostMap }
  );

  assert.equal(res.productGross, 0);
  assert.equal(res.repairServiceGross, 15000);
  // 2 services × 1 linked battery × LKR 3,200 = LKR 6,400 COGS
  assert.equal(res.repairServiceCogs, 6400);
});
