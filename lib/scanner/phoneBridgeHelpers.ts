/**
 * lib/scanner/phoneBridgeHelpers.ts
 *
 * Pure helpers and shared types for the Phone-to-POS Real-Time Barcode Scanner Bridge.
 * Kept free of Firebase SDK imports so it can be unit-tested cleanly with `node --test`.
 */

import type { ScannedProductDTO } from "./barcodeScannerHelpers";

export const PHONE_SCANNER_HEARTBEAT_INTERVAL_MS = 12_000;
export const PHONE_SCANNER_ACTIVE_TTL_MS = 45_000;
export const PHONE_SCAN_EVENT_MAX_AGE_MS = 120_000;
export const PHONE_SCAN_CLOCK_SKEW_TOLERANCE_MS = 15_000;

export type PhoneScannerMode = "pos_billing" | "add_barcode";

export interface PhoneScannerSessionRecord {
  sessionId: string;
  shopId: string;
  branchId: string;
  branchName: string;
  userId: string;
  username: string;
  displayName: string;
  role: string;
  deviceLabel: string;
  mode?: PhoneScannerMode;
  status: "active" | "offline";
  connectedAt: number;
  lastHeartbeat: number;
  updatedAt: number;
  lastScannedProductName?: string;
  lastScanAt?: number;
}

export interface PhoneScanEventRecord {
  eventId: string;
  /** "pos_billing" adds product to POS cart; "add_barcode" fills the Add/Edit Product barcode input */
  kind?: PhoneScannerMode;
  shopId: string;
  branchId: string;
  branchName: string;
  sessionId: string;
  scannedByUserId: string;
  scannedByUsername: string;
  scannedByDisplayName: string;
  code: string;
  product?: ScannedProductDTO;
  quantity: number;
  status: "pending" | "consumed";
  createdAt: number;
  consumedAt?: number;
  consumedByTerminalId?: string;
}

export function normalizeBridgeBranchId(branchId?: string | null): string {
  const clean = (branchId || "").trim();
  if (!clean || clean === "ALL") return "main";
  return clean;
}

/**
 * Returns true if a phone scanner session is marked active and has sent a
 * heartbeat within the active TTL window.
 */
export function isPhoneScannerSessionLive(
  session: PhoneScannerSessionRecord,
  now: number = Date.now(),
  ttlMs: number = PHONE_SCANNER_ACTIVE_TTL_MS
): boolean {
  if (!session || session.status !== "active") return false;
  const lastSeen = Number(session.lastHeartbeat || session.updatedAt || 0);
  if (!Number.isFinite(lastSeen) || lastSeen <= 0) return false;
  return now - lastSeen <= ttlMs;
}

/**
 * Filters active phone scanner sessions scoped to the POS terminal's active branch.
 * When `activeBranchId === "ALL"`, all active phone scanners in the shop are shown.
 */
export function filterActivePhoneScannersForBranch(
  sessions: PhoneScannerSessionRecord[],
  activeBranchId: string,
  now: number = Date.now(),
  ttlMs: number = PHONE_SCANNER_ACTIVE_TTL_MS
): PhoneScannerSessionRecord[] {
  const isAll = (activeBranchId || "").trim() === "ALL";
  const targetBranch = normalizeBridgeBranchId(activeBranchId);

  return sessions
    .filter((s) => {
      if (!isPhoneScannerSessionLive(s, now, ttlMs)) return false;
      if (isAll) return true;
      return normalizeBridgeBranchId(s.branchId) === targetBranch;
    })
    .sort((a, b) => (b.lastHeartbeat || 0) - (a.lastHeartbeat || 0));
}

/**
 * Determines whether an incoming phone scan event should be claimed and processed
 * by the target listener (`"pos_billing"` for POS cart or `"add_barcode"` for Add Product form).
 */
export function shouldProcessPhoneScanEvent(
  event: PhoneScanEventRecord,
  activeBranchId: string,
  terminalStartedAt: number,
  processedIds: ReadonlySet<string>,
  now: number = Date.now(),
  expectedKind: PhoneScannerMode = "pos_billing"
): boolean {
  if (!event || !event.eventId) return false;
  if (event.status !== "pending") return false;
  if (processedIds.has(event.eventId)) return false;

  const eventKind: PhoneScannerMode = event.kind || "pos_billing";
  if (eventKind !== expectedKind) return false;

  if (expectedKind === "pos_billing" && !event.product) return false;
  if (expectedKind === "add_barcode" && !(event.code || "").trim()) return false;

  const isAll = (activeBranchId || "").trim() === "ALL";
  if (!isAll) {
    if (normalizeBridgeBranchId(event.branchId) !== normalizeBridgeBranchId(activeBranchId)) {
      return false;
    }
  }

  const createdAt = Number(event.createdAt || 0);
  if (!Number.isFinite(createdAt) || createdAt <= 0) return false;

  // Ignore historical events created before this screen opened (allowing minor clock skew)
  if (createdAt < terminalStartedAt - PHONE_SCAN_CLOCK_SKEW_TOLERANCE_MS) {
    return false;
  }

  // Ignore stale events older than the max age window
  if (now - createdAt > PHONE_SCAN_EVENT_MAX_AGE_MS) {
    return false;
  }

  return true;
}

/**
 * Builds a concise human-readable status label for the POS terminal top bar.
 */
export function formatActivePhoneScannerLabel(
  activeSessions: PhoneScannerSessionRecord[]
): string {
  if (activeSessions.length === 0) return "";
  const primary = activeSessions[0];
  const name = (primary.displayName || primary.username || "User").trim();
  if (activeSessions.length === 1) {
    return `${name} • Barcode Phone Active`;
  }
  return `${name} +${activeSessions.length - 1} • Barcode Phones Active`;
}
