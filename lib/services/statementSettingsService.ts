/**
 * lib/services/statementSettingsService.ts
 *
 * Multi-tenant Financial Statements & Pro Statements settings persistence.
 * Stored under `shops/{shopId}/settings/statements` with localStorage instant cache.
 */

import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "../firebase";
import { normalizeShopId } from "./shopAuthService";
import {
  createDefaultStatementSettings,
  normalizeStatementSettings,
  type ShopStatementSettings,
} from "../types/statementSettings";

const STORAGE_KEY_PREFIX = "skyfox_statement_settings_";

function getLocalKey(shopId: string): string {
  return `${STORAGE_KEY_PREFIX}${normalizeShopId(shopId) || "DEFAULT"}`;
}

export function getStoredStatementSettings(shopId: string): ShopStatementSettings {
  const normShop = normalizeShopId(shopId);
  if (typeof window === "undefined" || !normShop) {
    return createDefaultStatementSettings(normShop);
  }
  try {
    const raw = window.localStorage.getItem(getLocalKey(normShop));
    if (!raw) return createDefaultStatementSettings(normShop);
    return normalizeStatementSettings(normShop, JSON.parse(raw));
  } catch {
    return createDefaultStatementSettings(normShop);
  }
}

function cacheLocal(settings: ShopStatementSettings): void {
  if (typeof window === "undefined" || !settings.shopId) return;
  try {
    window.localStorage.setItem(getLocalKey(settings.shopId), JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

export async function fetchShopStatementSettings(
  shopId: string
): Promise<ShopStatementSettings> {
  const normShop = normalizeShopId(shopId);
  if (!normShop) return createDefaultStatementSettings("");

  try {
    const ref = doc(db, "shops", normShop, "settings", "statements");
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const normalized = normalizeStatementSettings(
        normShop,
        snap.data() as Partial<ShopStatementSettings>
      );
      cacheLocal(normalized);
      return normalized;
    }
  } catch (err) {
    console.warn("[StatementSettings] Could not fetch statement settings:", err);
  }

  return getStoredStatementSettings(normShop);
}

export async function saveShopStatementSettings(
  shopId: string,
  updates: Partial<ShopStatementSettings>,
  updatedBy?: string
): Promise<ShopStatementSettings> {
  const normShop = normalizeShopId(shopId);
  if (!normShop) throw new Error("Active shop session is required.");

  const current = await fetchShopStatementSettings(normShop);
  const merged = normalizeStatementSettings(normShop, {
    ...current,
    ...updates,
    lockedStatements: {
      ...current.lockedStatements,
      ...(updates.lockedStatements || {}),
    },
    shopId: normShop,
    updatedAt: Date.now(),
    ...(updatedBy ? { updatedBy } : {}),
  });

  cacheLocal(merged);

  const ref = doc(db, "shops", normShop, "settings", "statements");
  await setDoc(ref, merged, { merge: true });

  return merged;
}
