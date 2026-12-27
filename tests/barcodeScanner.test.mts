/**
 * tests/barcodeScanner.test.mts
 *
 * Unit tests for barcode validation (400 error cases), 2-second scan cooldown,
 * and mobile scanner cart quantity + running total calculations.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  SCAN_COOLDOWN_MS,
  ScanCooldownTracker,
  addScannedProductToCart,
  barcodeCodesMatch,
  calculateScannerCartTotals,
  updateScannerCartQty,
  validateBarcodeCode,
  type ScannedProductDTO,
} from "../lib/scanner/barcodeScannerHelpers.ts";
import {
  PHONE_SCANNER_ACTIVE_TTL_MS,
  filterActivePhoneScannersForBranch,
  formatActivePhoneScannerLabel,
  isPhoneScannerSessionLive,
  shouldProcessPhoneScanEvent,
  type PhoneScanEventRecord,
  type PhoneScannerSessionRecord,
} from "../lib/scanner/phoneBridgeHelpers.ts";

test("validateBarcodeCode rejects empty, path-traversal, and oversized codes", () => {
  assert.equal(validateBarcodeCode(null).valid, false);
  assert.equal(validateBarcodeCode("").valid, false);
  assert.equal(validateBarcodeCode("   ").valid, false);
  assert.equal(validateBarcodeCode("../secret").valid, false);
  assert.equal(validateBarcodeCode("products/123").valid, false);
  assert.equal(validateBarcodeCode("a".repeat(129)).valid, false);

  const ok = validateBarcodeCode(" 8901234567890 ");
  assert.equal(ok.valid, true);
  assert.equal(ok.code, "8901234567890");
});

test("ScanCooldownTracker enforces a 2-second cooldown per barcode without blocking other barcodes", () => {
  assert.equal(SCAN_COOLDOWN_MS, 2000);
  const tracker = new ScanCooldownTracker(SCAN_COOLDOWN_MS);

  // First scan accepted
  assert.equal(tracker.shouldAccept("8901234567890", 10_000), true);
  // Same code within 2 seconds is rejected
  assert.equal(tracker.shouldAccept("8901234567890", 10_500), false);
  assert.equal(tracker.shouldAccept("8901234567890", 11_999), false);
  // Different code is accepted immediately even during the first code's cooldown
  assert.equal(tracker.shouldAccept("4909876543210", 10_600), true);
  // Same code at/after 2000ms is accepted again (increments quantity)
  assert.equal(tracker.shouldAccept("8901234567890", 12_000), true);
});

test("mobile scanner cart adds items, increments quantities, removes at 0, and computes running total", () => {
  const caseItem: ScannedProductDTO = {
    id: "p_case",
    code: "890001",
    name: "iPhone 15 Case",
    price: 1500,
    currency: "LKR",
  };
  const cableItem: ScannedProductDTO = {
    id: "p_cable",
    code: "890002",
    name: "USB-C Fast Cable",
    price: 2250.5,
    currency: "LKR",
  };

  let cart = addScannedProductToCart([], caseItem);
  cart = addScannedProductToCart(cart, cableItem);
  cart = addScannedProductToCart(cart, caseItem);

  const totals = calculateScannerCartTotals(cart);
  assert.equal(totals.lineCount, 2);
  assert.equal(totals.totalItems, 3);
  assert.equal(totals.runningTotal, 5250.5);

  cart = updateScannerCartQty(cart, "p_cable", -1);
  const afterRemove = calculateScannerCartTotals(cart);
  assert.equal(afterRemove.lineCount, 1);
  assert.equal(afterRemove.totalItems, 2);
  assert.equal(afterRemove.runningTotal, 3000);
});

test("barcodeCodesMatch handles exact, case-insensitive SKU, UPC-A/EAN-13 leading zero, and 12-vs-13 check digit scans", () => {
  // Exact & trimmed case-insensitive
  assert.equal(barcodeCodesMatch("880123456789", " 880123456789 "), true);
  assert.equal(barcodeCodesMatch("VAR-4710-1T8", "var-4710-1t8"), true);

  // UPC-A (12 digits) <-> EAN-13 (leading zero + 12 digits)
  assert.equal(barcodeCodesMatch("012345678905", "0012345678905"), true);
  assert.equal(barcodeCodesMatch("0012345678905", "012345678905"), true);

  // POS generated 12-digit numeric barcode <-> EAN-13 camera scan with appended check digit
  assert.equal(barcodeCodesMatch("880123456789", "8801234567894"), true);
  assert.equal(barcodeCodesMatch("8801234567894", "880123456789"), true);

  // Non-matching codes
  assert.equal(barcodeCodesMatch("880123456789", "880999999999"), false);
  assert.equal(barcodeCodesMatch(undefined, "880123456789"), false);
  assert.equal(barcodeCodesMatch("880123456789", ""), false);
});

test("phone scanner presence enforces TTL, offline status, and branch isolation", () => {
  const now = 1_000_000;
  const activeMain: PhoneScannerSessionRecord = {
    sessionId: "phone_u1_a",
    shopId: "SHP-4413",
    branchId: "main",
    branchName: "Main Branch",
    userId: "u1",
    username: "safrath",
    displayName: "Safrath",
    role: "cashier",
    deviceLabel: "iPhone",
    status: "active",
    connectedAt: now - 20_000,
    lastHeartbeat: now - 10_000,
    updatedAt: now - 10_000,
  };
  const staleMain: PhoneScannerSessionRecord = {
    ...activeMain,
    sessionId: "phone_u2_b",
    username: "stale",
    displayName: "Stale User",
    lastHeartbeat: now - PHONE_SCANNER_ACTIVE_TTL_MS - 1_000,
  };
  const offlineMain: PhoneScannerSessionRecord = {
    ...activeMain,
    sessionId: "phone_u3_c",
    username: "offline",
    displayName: "Offline User",
    status: "offline",
  };
  const activeBranch2: PhoneScannerSessionRecord = {
    ...activeMain,
    sessionId: "phone_u4_d",
    branchId: "br_kandy",
    branchName: "Kandy Branch",
    username: "ahamed",
    displayName: "Ahamed",
  };

  assert.equal(isPhoneScannerSessionLive(activeMain, now), true);
  assert.equal(isPhoneScannerSessionLive(staleMain, now), false);
  assert.equal(isPhoneScannerSessionLive(offlineMain, now), false);

  const mainOnly = filterActivePhoneScannersForBranch(
    [activeMain, staleMain, offlineMain, activeBranch2],
    "main",
    now
  );
  assert.equal(mainOnly.length, 1);
  assert.equal(mainOnly[0].displayName, "Safrath");
  assert.equal(formatActivePhoneScannerLabel(mainOnly), "Safrath • Barcode Phone Active");

  const allBranches = filterActivePhoneScannersForBranch(
    [activeMain, staleMain, offlineMain, activeBranch2],
    "ALL",
    now
  );
  assert.equal(allBranches.length, 2);
  assert.equal(formatActivePhoneScannerLabel(allBranches), "Safrath +1 • Barcode Phones Active");
});

test("shouldProcessPhoneScanEvent filters branch, dedupes processed IDs, and ignores stale or consumed scans", () => {
  const terminalStartedAt = 2_000_000;
  const now = 2_010_000;
  const processed = new Set<string>(["scan_already_done"]);

  const baseEvent: PhoneScanEventRecord = {
    eventId: "scan_live_1",
    shopId: "SHP-4413",
    branchId: "main",
    branchName: "Main Branch",
    sessionId: "phone_u1_a",
    scannedByUserId: "u1",
    scannedByUsername: "safrath",
    scannedByDisplayName: "Safrath",
    code: "880123456789",
    product: {
      id: "prod_1",
      code: "880123456789",
      name: "IPHONE 16 PRO MAX",
      price: 220000,
      currency: "LKR",
    },
    quantity: 1,
    status: "pending",
    createdAt: 2_005_000,
  };

  // Live pending event on matching branch -> accepted
  assert.equal(shouldProcessPhoneScanEvent(baseEvent, "main", terminalStartedAt, processed, now), true);
  // Different branch -> rejected
  assert.equal(shouldProcessPhoneScanEvent(baseEvent, "br_kandy", terminalStartedAt, processed, now), false);
  // Already processed locally -> rejected
  assert.equal(
    shouldProcessPhoneScanEvent(
      { ...baseEvent, eventId: "scan_already_done" },
      "main",
      terminalStartedAt,
      processed,
      now
    ),
    false
  );
  // Already consumed by another terminal -> rejected
  assert.equal(
    shouldProcessPhoneScanEvent(
      { ...baseEvent, status: "consumed" },
      "main",
      terminalStartedAt,
      processed,
      now
    ),
    false
  );
  // Historical scan created way before terminal opened -> rejected
  assert.equal(
    shouldProcessPhoneScanEvent(
      { ...baseEvent, createdAt: terminalStartedAt - 60_000 },
      "main",
      terminalStartedAt,
      processed,
      now
    ),
    false
  );

  // Add Barcode mode event (raw code without existing product):
  // - rejected by POS billing listener ("pos_billing")
  // - accepted by Add Product form listener ("add_barcode")
  const addBarcodeEvent: PhoneScanEventRecord = {
    eventId: "bar_live_1",
    kind: "add_barcode",
    shopId: "SHP-4413",
    branchId: "main",
    branchName: "Main Branch",
    sessionId: "phone_u1_a",
    scannedByUserId: "u1",
    scannedByUsername: "safrath",
    scannedByDisplayName: "Safrath",
    code: "4901234567890",
    quantity: 1,
    status: "pending",
    createdAt: 2_006_000,
  };
  assert.equal(
    shouldProcessPhoneScanEvent(addBarcodeEvent, "main", terminalStartedAt, processed, now, "pos_billing"),
    false
  );
  assert.equal(
    shouldProcessPhoneScanEvent(addBarcodeEvent, "main", terminalStartedAt, processed, now, "add_barcode"),
    true
  );
  assert.equal(
    shouldProcessPhoneScanEvent(baseEvent, "main", terminalStartedAt, processed, now, "add_barcode"),
    false
  );
});
