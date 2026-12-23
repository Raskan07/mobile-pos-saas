/**
 * lib/services/offlineSyncQueue.ts
 *
 * Per-shop, per-branch offline mutation queue stored in localStorage.
 * When the POS terminal is switched to Offline mode (or loses connectivity),
 * repair updates and bill operations are queued locally and automatically flushed
 * in chronological order once the terminal returns Online.
 */

import { normalizeShopId } from "./shopAuthService";

export type OfflineQueueActionType =
  | "REPAIR_STATUS_UPDATE"
  | "REPAIR_DIAGNOSIS_SAVE"
  | "REPAIR_PAYMENT_RECORD"
  | "SALE_CHECKOUT";

export interface OfflineQueuedAction {
  id: string;
  shopId: string;
  branchId: string;
  type: OfflineQueueActionType;
  label: string;
  payload: Record<string, unknown>;
  createdAt: number;
  retries: number;
  lastError?: string;
}

const QUEUE_KEY_PREFIX = "skyfox_offline_queue_";

function getQueueKey(shopId: string, branchId: string): string {
  return `${QUEUE_KEY_PREFIX}${normalizeShopId(shopId)}_${branchId || "main"}`;
}

export function getOfflineQueue(shopId: string, branchId = "main"): OfflineQueuedAction[] {
  if (typeof window === "undefined" || !shopId) return [];
  try {
    const raw = localStorage.getItem(getQueueKey(shopId, branchId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineQueuedAction[]) : [];
  } catch {
    return [];
  }
}

function saveOfflineQueue(
  shopId: string,
  branchId: string,
  items: OfflineQueuedAction[]
): void {
  if (typeof window === "undefined" || !shopId) return;
  try {
    localStorage.setItem(getQueueKey(shopId, branchId), JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

export function enqueueOfflineAction(params: {
  shopId: string;
  branchId?: string;
  type: OfflineQueueActionType;
  label: string;
  payload: Record<string, unknown>;
}): OfflineQueuedAction {
  const normShop = normalizeShopId(params.shopId);
  const branchId = params.branchId && params.branchId !== "ALL" ? params.branchId : "main";
  const action: OfflineQueuedAction = {
    id: `off_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    shopId: normShop,
    branchId,
    type: params.type,
    label: params.label,
    payload: params.payload,
    createdAt: Date.now(),
    retries: 0,
  };
  const current = getOfflineQueue(normShop, branchId);
  saveOfflineQueue(normShop, branchId, [...current, action]);
  return action;
}

export async function flushOfflineQueue(
  shopId: string,
  branchId: string,
  executor: (action: OfflineQueuedAction) => Promise<void>
): Promise<{ syncedCount: number; failedCount: number; remaining: OfflineQueuedAction[] }> {
  const normShop = normalizeShopId(shopId);
  const bId = branchId && branchId !== "ALL" ? branchId : "main";
  const items = getOfflineQueue(normShop, bId);
  if (items.length === 0) {
    return { syncedCount: 0, failedCount: 0, remaining: [] };
  }

  let syncedCount = 0;
  let failedCount = 0;
  const remaining: OfflineQueuedAction[] = [];

  for (const item of items) {
    try {
      await executor(item);
      syncedCount += 1;
    } catch (err: unknown) {
      failedCount += 1;
      remaining.push({
        ...item,
        retries: (item.retries || 0) + 1,
        lastError: err instanceof Error ? err.message : "Sync failed",
      });
    }
  }

  saveOfflineQueue(normShop, bId, remaining);
  return { syncedCount, failedCount, remaining };
}
