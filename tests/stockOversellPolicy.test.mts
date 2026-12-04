/**
 * tests/stockOversellPolicy.test.mts
 *
 * Run with: node --test tests/stockOversellPolicy.test.mts
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ALLOW_NEGATIVE_STOCK,
  canIncreaseQuantity,
  extractNegativeStockEntries,
  getStockLineKey,
  isProductCardOutOfStock,
  isStockBlocked,
  validateRequestedStockLines,
  type LiveStockEntry,
} from "../lib/stock/oversellPolicy.ts";

test("default allowNegativeStock setting is OFF (false)", () => {
  assert.equal(DEFAULT_ALLOW_NEGATIVE_STOCK, false);
});

// ── UI blocking rules ────────────────────────────────────────────────────────
test("zero-stock and negative-stock items are blocked when allowNegativeStock is OFF", () => {
  assert.equal(isStockBlocked(0, false), true);
  assert.equal(isStockBlocked(-3, false), true);
  assert.equal(isStockBlocked(1, false), false);

  assert.equal(isProductCardOutOfStock({ stock: 0 }, false), true);
  assert.equal(isProductCardOutOfStock({ stock: -3 }, false), true);
  assert.equal(isProductCardOutOfStock({ stock: 5 }, false), false);
});

test("multi-variant card is out of stock only when every variant has <= 0 stock", () => {
  assert.equal(
    isProductCardOutOfStock(
      {
        stock: 0,
        hasVariants: true,
        variants: [{ stockQuantity: 0 }, { stockQuantity: -1 }],
      },
      false
    ),
    true
  );
  assert.equal(
    isProductCardOutOfStock(
      {
        stock: 2,
        hasVariants: true,
        variants: [{ stockQuantity: 0 }, { stockQuantity: 2 }],
      },
      false
    ),
    false
  );
});

test("bill quantity plus button stops once quantity reaches available stock", () => {
  // Available stock = 3
  assert.equal(canIncreaseQuantity(0, 3, false), true);
  assert.equal(canIncreaseQuantity(1, 3, false), true);
  assert.equal(canIncreaseQuantity(2, 3, false), true);
  assert.equal(canIncreaseQuantity(3, 3, false), false); // stops at 3
  assert.equal(canIncreaseQuantity(0, 0, false), false);
  assert.equal(canIncreaseQuantity(0, -3, false), false);
  // Decreasing is always allowed
  assert.equal(canIncreaseQuantity(3, 1, false, -1), true);
});

test("turning allowNegativeStock ON skips UI blocking", () => {
  assert.equal(isStockBlocked(0, true), false);
  assert.equal(isStockBlocked(-3, true), false);
  assert.equal(isProductCardOutOfStock({ stock: 0 }, true), false);
  assert.equal(isProductCardOutOfStock({ stock: -3 }, true), false);
  assert.equal(canIncreaseQuantity(5, 0, true), true);
  assert.equal(canIncreaseQuantity(1, -3, true), true);
});

// ── Server-side validation (direct API call protection) ──────────────────────
test("server validation rejects overselling a zero-stock or short item with clear error", () => {
  const stockMap = new Map<string, LiveStockEntry>([
    [
      "prod_iphone16",
      {
        productId: "prod_iphone16",
        name: "IPHONE 16 PRO MAX",
        exists: true,
        availableStock: -3,
      },
    ],
    [
      "prod_case",
      {
        productId: "prod_case",
        name: "SILICONE CASE",
        exists: true,
        availableStock: 2,
      },
    ],
  ]);

  // Zero/negative stock item
  const r1 = validateRequestedStockLines(
    [{ productId: "prod_iphone16", name: "IPHONE 16 PRO MAX", quantity: 1 }],
    stockMap,
    false
  );
  assert.equal(r1.valid, false);
  assert.equal(r1.shortages.length, 1);
  assert.equal(r1.shortages[0].availableQuantity, 0);
  assert.equal(r1.shortages[0].currentStock, -3);
  assert.match(r1.errorMessage || "", /IPHONE 16 PRO MAX/);
  assert.match(r1.errorMessage || "", /available: 0/);

  // Partial stock shortage (requested 3, only 2 available)
  const r2 = validateRequestedStockLines(
    [{ productId: "prod_case", name: "SILICONE CASE", quantity: 3 }],
    stockMap,
    false
  );
  assert.equal(r2.valid, false);
  assert.equal(r2.shortages[0].requestedQuantity, 3);
  assert.equal(r2.shortages[0].availableQuantity, 2);
  assert.match(r2.errorMessage || "", /SILICONE CASE/);
  assert.match(r2.errorMessage || "", /only 2 available/);
});

test("server validation aggregates duplicate lines so split API payloads cannot bypass stock limits", () => {
  const stockMap = new Map<string, LiveStockEntry>([
    [
      "prod_case",
      {
        productId: "prod_case",
        name: "SILICONE CASE",
        exists: true,
        availableStock: 3,
      },
    ],
  ]);

  const res = validateRequestedStockLines(
    [
      { productId: "prod_case", name: "SILICONE CASE", quantity: 2 },
      { productId: "prod_case", name: "SILICONE CASE", quantity: 2 },
    ],
    stockMap,
    false
  );
  assert.equal(res.valid, false);
  assert.equal(res.shortages[0].requestedQuantity, 4);
  assert.equal(res.shortages[0].availableQuantity, 3);
});

test("server validation checks variant-level stock independently", () => {
  const redKey = getStockLineKey("prod_16", "var_red");
  const blackKey = getStockLineKey("prod_16", "var_black");
  const stockMap = new Map<string, LiveStockEntry>([
    [
      redKey,
      {
        productId: "prod_16",
        name: "IPHONE 16 PRO MAX",
        variantId: "var_red",
        variantName: "256GB / Red",
        exists: true,
        availableStock: 0,
      },
    ],
    [
      blackKey,
      {
        productId: "prod_16",
        name: "IPHONE 16 PRO MAX",
        variantId: "var_black",
        variantName: "256GB / Black",
        exists: true,
        availableStock: 4,
      },
    ],
  ]);

  // Selling in-stock Black variant succeeds
  const ok = validateRequestedStockLines(
    [{ productId: "prod_16", name: "IPHONE 16 PRO MAX", variantId: "var_black", quantity: 2 }],
    stockMap,
    false
  );
  assert.equal(ok.valid, true);

  // Selling out-of-stock Red variant fails with variant name in error
  const fail = validateRequestedStockLines(
    [{ productId: "prod_16", name: "IPHONE 16 PRO MAX", variantId: "var_red", quantity: 1 }],
    stockMap,
    false
  );
  assert.equal(fail.valid, false);
  assert.match(fail.errorMessage || "", /256GB \/ Red/);
});

test("server validation permits overselling when allowNegativeStock is ON", () => {
  const stockMap = new Map<string, LiveStockEntry>([
    [
      "prod_iphone16",
      {
        productId: "prod_iphone16",
        name: "IPHONE 16 PRO MAX",
        exists: true,
        availableStock: 0,
      },
    ],
  ]);

  const res = validateRequestedStockLines(
    [{ productId: "prod_iphone16", name: "IPHONE 16 PRO MAX", quantity: 2 }],
    stockMap,
    true
  );
  assert.equal(res.valid, true);
  assert.equal(res.shortages.length, 0);
});

// ── Negative stock cleanup discovery ─────────────────────────────────────────
test("extractNegativeStockEntries lists negative products & variants without mutating them", () => {
  const catalog = [
    { id: "p1", name: "IPHONE 16 PRO MAX", sku: "IP16PM", stockQuantity: -3, branchId: "main" },
    { id: "p2", name: "AIRPODS PRO", sku: "APP2", stockQuantity: 0, branchId: "main" },
    { id: "p3", name: "USB-C CABLE", sku: "USBC", stockQuantity: 12, branchId: "main" },
    {
      id: "p4",
      name: "IPHONE 15 CASE",
      sku: "IP15C",
      stockQuantity: 4,
      hasVariants: true,
      branchId: "main",
      variants: [
        { id: "v1", color: "Black", sku: "IP15C-BLK", stockQuantity: -1 },
        { id: "v2", color: "Clear", sku: "IP15C-CLR", stockQuantity: 5 },
      ],
    },
  ];

  const found = extractNegativeStockEntries(catalog);
  assert.equal(found.length, 2);
  // Sorted most-negative first
  assert.equal(found[0].productId, "p1");
  assert.equal(found[0].currentStock, -3);
  assert.equal(found[1].productId, "p4");
  assert.equal(found[1].variantId, "v1");
  assert.equal(found[1].currentStock, -1);
  // Original catalog was NOT silently zeroed
  assert.equal(catalog[0].stockQuantity, -3);
  assert.equal(catalog[3].variants![0].stockQuantity, -1);
});
