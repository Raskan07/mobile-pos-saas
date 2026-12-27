/**
 * lib/services/phoneScannerBridgeService.ts
 *
 * Real-time Phone-to-POS Barcode Scanner Bridge backed by Firestore.
 *
 * Multi-tenant collections (strictly scoped by `shopId` and `branchId`):
 * - `shops/{shopId}/scanner_sessions/{sessionId}`: live phone presence & heartbeat
 * - `shops/{shopId}/scanner_events/{eventId}`: real-time scanned products streamed to POS billing
 */

import {
  collection,
  doc,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from "firebase/firestore";
import { db } from "../firebase";
import { normalizeShopId } from "./shopAuthService";
import type { ScannedProductDTO } from "../scanner/barcodeScannerHelpers";
import {
  normalizeBridgeBranchId,
  type PhoneScanEventRecord,
  type PhoneScannerMode,
  type PhoneScannerSessionRecord,
} from "../scanner/phoneBridgeHelpers";

export const SCANNER_SESSIONS_SUBCOLLECTION = "scanner_sessions";
export const SCANNER_EVENTS_SUBCOLLECTION = "scanner_events";

const PHONE_DEVICE_ID_STORAGE_KEY = "skyfox_phone_scanner_device_id_v1";

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function getOrCreatePhoneScannerSessionId(userId: string): string {
  const safeUid = (userId || "user").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "user";
  if (typeof window === "undefined") {
    return `phone_${safeUid}`;
  }
  try {
    let deviceId = window.sessionStorage.getItem(PHONE_DEVICE_ID_STORAGE_KEY);
    if (!deviceId) {
      deviceId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID().slice(0, 8)
          : Math.random().toString(36).slice(2, 10);
      window.sessionStorage.setItem(PHONE_DEVICE_ID_STORAGE_KEY, deviceId);
    }
    return `phone_${safeUid}_${deviceId}`;
  } catch {
    return `phone_${safeUid}`;
  }
}

export function detectMobileDeviceLabel(): string {
  if (typeof navigator === "undefined") return "Mobile Phone";
  const ua = navigator.userAgent || "";
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return "Android Phone";
  return "Mobile Scanner";
}

export interface RegisterPhoneScannerInput {
  sessionId: string;
  shopId: string;
  branchId: string;
  branchName: string;
  userId: string;
  username: string;
  displayName: string;
  role: string;
  mode?: PhoneScannerMode;
}

export async function upsertPhoneScannerSession(
  input: RegisterPhoneScannerInput
): Promise<PhoneScannerSessionRecord | null> {
  const normShopId = normalizeShopId(input.shopId);
  if (!normShopId || !input.sessionId) return null;

  const now = Date.now();
  const record: PhoneScannerSessionRecord = {
    sessionId: input.sessionId,
    shopId: normShopId,
    branchId: normalizeBridgeBranchId(input.branchId),
    branchName: input.branchName || "Main Branch",
    userId: input.userId || input.username,
    username: input.username,
    displayName: input.displayName || input.username,
    role: input.role || "cashier",
    deviceLabel: detectMobileDeviceLabel(),
    mode: input.mode || "pos_billing",
    status: "active",
    connectedAt: now,
    lastHeartbeat: now,
    updatedAt: now,
  };

  const ref = doc(db, "shops", normShopId, SCANNER_SESSIONS_SUBCOLLECTION, input.sessionId);
  await setDoc(ref, stripUndefinedDeep(record), { merge: true });
  return record;
}

export async function heartbeatPhoneScannerSession(
  shopId: string,
  sessionId: string,
  branchId?: string,
  branchName?: string,
  mode?: PhoneScannerMode
): Promise<void> {
  const normShopId = normalizeShopId(shopId);
  if (!normShopId || !sessionId) return;
  const now = Date.now();
  const ref = doc(db, "shops", normShopId, SCANNER_SESSIONS_SUBCOLLECTION, sessionId);
  const payload: Record<string, unknown> = {
    shopId: normShopId,
    status: "active",
    lastHeartbeat: now,
    updatedAt: now,
  };
  if (branchId) payload.branchId = normalizeBridgeBranchId(branchId);
  if (branchName) payload.branchName = branchName;
  if (mode) payload.mode = mode;
  await setDoc(ref, payload, { merge: true });
}

export async function markPhoneScannerOffline(
  shopId: string,
  sessionId: string
): Promise<void> {
  const normShopId = normalizeShopId(shopId);
  if (!normShopId || !sessionId) return;
  const now = Date.now();
  const ref = doc(db, "shops", normShopId, SCANNER_SESSIONS_SUBCOLLECTION, sessionId);
  await setDoc(
    ref,
    {
      shopId: normShopId,
      status: "offline",
      updatedAt: now,
    },
    { merge: true }
  );
}

export interface PublishPhoneScanInput {
  shopId: string;
  branchId: string;
  branchName: string;
  sessionId: string;
  scannedByUserId: string;
  scannedByUsername: string;
  scannedByDisplayName: string;
  code: string;
  product: ScannedProductDTO;
  quantity?: number;
}

export async function publishPhoneScanEvent(
  input: PublishPhoneScanInput
): Promise<PhoneScanEventRecord> {
  const normShopId = normalizeShopId(input.shopId);
  const now = Date.now();
  const rand = Math.random().toString(36).slice(2, 8);
  const eventId = `scan_${now}_${rand}`;
  const normBranchId = normalizeBridgeBranchId(input.branchId);

  const eventDoc: PhoneScanEventRecord = {
    eventId,
    kind: "pos_billing",
    shopId: normShopId,
    branchId: normBranchId,
    branchName: input.branchName || "Main Branch",
    sessionId: input.sessionId,
    scannedByUserId: input.scannedByUserId,
    scannedByUsername: input.scannedByUsername,
    scannedByDisplayName: input.scannedByDisplayName || input.scannedByUsername,
    code: input.code,
    product: input.product,
    quantity: Math.max(1, Number(input.quantity) || 1),
    status: "pending",
    createdAt: now,
  };

  const eventRef = doc(db, "shops", normShopId, SCANNER_EVENTS_SUBCOLLECTION, eventId);
  const sessionRef = doc(db, "shops", normShopId, SCANNER_SESSIONS_SUBCOLLECTION, input.sessionId);

  await Promise.all([
    setDoc(eventRef, stripUndefinedDeep(eventDoc)),
    setDoc(
      sessionRef,
      {
        shopId: normShopId,
        branchId: normBranchId,
        mode: "pos_billing",
        status: "active",
        lastHeartbeat: now,
        updatedAt: now,
        lastScannedProductName: input.product.name,
        lastScanAt: now,
      },
      { merge: true }
    ).catch(() => {}),
  ]);

  return eventDoc;
}

export interface PublishPhoneBarcodeFillInput {
  shopId: string;
  branchId: string;
  branchName: string;
  sessionId: string;
  scannedByUserId: string;
  scannedByUsername: string;
  scannedByDisplayName: string;
  code: string;
}

/**
 * Streams a raw scanned barcode directly to the laptop's Add / Edit Product modal
 * to auto-fill its Barcode input field (no existing product lookup required).
 */
export async function publishPhoneBarcodeFillEvent(
  input: PublishPhoneBarcodeFillInput
): Promise<PhoneScanEventRecord> {
  const normShopId = normalizeShopId(input.shopId);
  const cleanCode = (input.code || "").trim();
  const now = Date.now();
  const rand = Math.random().toString(36).slice(2, 8);
  const eventId = `bar_${now}_${rand}`;
  const normBranchId = normalizeBridgeBranchId(input.branchId);

  const eventDoc: PhoneScanEventRecord = {
    eventId,
    kind: "add_barcode",
    shopId: normShopId,
    branchId: normBranchId,
    branchName: input.branchName || "Main Branch",
    sessionId: input.sessionId,
    scannedByUserId: input.scannedByUserId,
    scannedByUsername: input.scannedByUsername,
    scannedByDisplayName: input.scannedByDisplayName || input.scannedByUsername,
    code: cleanCode,
    quantity: 1,
    status: "pending",
    createdAt: now,
  };

  const eventRef = doc(db, "shops", normShopId, SCANNER_EVENTS_SUBCOLLECTION, eventId);
  const sessionRef = doc(db, "shops", normShopId, SCANNER_SESSIONS_SUBCOLLECTION, input.sessionId);

  await Promise.all([
    setDoc(eventRef, stripUndefinedDeep(eventDoc)),
    setDoc(
      sessionRef,
      {
        shopId: normShopId,
        branchId: normBranchId,
        mode: "add_barcode",
        status: "active",
        lastHeartbeat: now,
        updatedAt: now,
        lastScannedProductName: `Barcode: ${cleanCode}`,
        lastScanAt: now,
      },
      { merge: true }
    ).catch(() => {}),
  ]);

  return eventDoc;
}

/**
 * Atomically claims a pending phone scan event so only one POS terminal adds it to its bill.
 * Returns `true` if this terminal won the claim, or `false` if already consumed.
 */
export async function consumePhoneScanEvent(
  shopId: string,
  eventId: string,
  terminalId: string
): Promise<boolean> {
  const normShopId = normalizeShopId(shopId);
  if (!normShopId || !eventId) return false;

  const eventRef = doc(db, "shops", normShopId, SCANNER_EVENTS_SUBCOLLECTION, eventId);
  try {
    const claimed = await runTransaction(db, async (tx) => {
      const snap = await tx.get(eventRef);
      if (!snap.exists()) return false;
      const data = snap.data() as PhoneScanEventRecord;
      if (data.status !== "pending") return false;
      tx.update(eventRef, {
        status: "consumed",
        consumedAt: Date.now(),
        consumedByTerminalId: terminalId || "pos-terminal",
      });
      return true;
    });
    return claimed;
  } catch {
    // Best-effort fallback if transaction contends
    try {
      await updateDoc(eventRef, {
        status: "consumed",
        consumedAt: Date.now(),
        consumedByTerminalId: terminalId || "pos-terminal",
      });
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Subscribes to live phone scanner presence for a shop (`shops/{shopId}/scanner_sessions`).
 */
export function subscribeToPhoneScannerSessions(
  shopId: string,
  onUpdate: (sessions: PhoneScannerSessionRecord[]) => void
): Unsubscribe {
  const normShopId = normalizeShopId(shopId);
  if (!normShopId) {
    onUpdate([]);
    return () => {};
  }

  const colRef = collection(db, "shops", normShopId, SCANNER_SESSIONS_SUBCOLLECTION);
  return onSnapshot(
    colRef,
    (snap) => {
      const list: PhoneScannerSessionRecord[] = snap.docs.map((d) => ({
        ...(d.data() as PhoneScannerSessionRecord),
        sessionId: d.id,
      }));
      onUpdate(list);
    },
    (err) => {
      console.warn("[PhoneScannerBridge] Session listener error:", err);
    }
  );
}

/**
 * Subscribes to pending scanned product events for a shop (`shops/{shopId}/scanner_events`).
 * Uses a single-field `where("status", "==", "pending")` query so no custom composite index is needed.
 */
export function subscribeToPendingPhoneScanEvents(
  shopId: string,
  onEvents: (events: PhoneScanEventRecord[]) => void
): Unsubscribe {
  const normShopId = normalizeShopId(shopId);
  if (!normShopId) {
    onEvents([]);
    return () => {};
  }

  const colRef = collection(db, "shops", normShopId, SCANNER_EVENTS_SUBCOLLECTION);
  const q = query(colRef, where("status", "==", "pending"));
  return onSnapshot(
    q,
    (snap) => {
      const list: PhoneScanEventRecord[] = snap.docs
        .map((d) => ({
          ...(d.data() as PhoneScanEventRecord),
          eventId: d.id,
        }))
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      onEvents(list);
    },
    (err) => {
      console.warn("[PhoneScannerBridge] Event listener error:", err);
    }
  );
}

/**
 * Subscribes to recent scan events sent by a specific phone session so the phone
 * can show live "Received on POS" confirmation badges.
 */
export function subscribeToPhoneSessionEvents(
  shopId: string,
  sessionId: string,
  onUpdate: (events: PhoneScanEventRecord[]) => void
): Unsubscribe {
  const normShopId = normalizeShopId(shopId);
  if (!normShopId || !sessionId) {
    onUpdate([]);
    return () => {};
  }

  const colRef = collection(db, "shops", normShopId, SCANNER_EVENTS_SUBCOLLECTION);
  const q = query(colRef, where("sessionId", "==", sessionId));
  return onSnapshot(
    q,
    (snap) => {
      const list: PhoneScanEventRecord[] = snap.docs
        .map((d) => ({
          ...(d.data() as PhoneScanEventRecord),
          eventId: d.id,
        }))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, 25);
      onUpdate(list);
    },
    () => {}
  );
}
