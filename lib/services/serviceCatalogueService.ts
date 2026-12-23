/**
 * lib/services/serviceCatalogueService.ts
 *
 * Multi-tenant Service Catalogue Firestore service.
 * Collection: `shops/{shopId}/services/{serviceId}`
 * Every document carries `shopId`, `branchId`, `createdBy`, `createdAt`, `updatedAt`.
 */

import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  setDoc,
  updateDoc,
  deleteDoc,
  Unsubscribe,
} from "firebase/firestore";
import { db } from "../firebase";
import { normalizeShopId } from "./shopAuthService";
import type { AuditUser } from "../types/catalog";
import {
  type CreateServiceCatalogueInput,
  type ServiceCatalogueItem,
} from "../types/serviceCatalogue";

export const SERVICES_COLLECTION = "services";

function getServicesCol(shopId: string) {
  const normShop = normalizeShopId(shopId);
  if (!normShop) throw new Error("[ServiceCatalogue] Authenticated shopId is required.");
  return collection(db, "shops", normShop, SERVICES_COLLECTION);
}

function matchesBranch(itemBranchId: string | undefined, activeBranchId?: string): boolean {
  if (!activeBranchId || activeBranchId === "ALL") return true;
  const b = (itemBranchId || "ALL").trim();
  return b === "ALL" || b === activeBranchId;
}

export function subscribeToShopServices(
  shopId: string,
  branchId: string | undefined,
  onChange: (services: ServiceCatalogueItem[]) => void,
  includeInactive = false
): Unsubscribe {
  const normShop = normalizeShopId(shopId);
  if (!normShop) {
    onChange([]);
    return () => {};
  }

  return onSnapshot(
    getServicesCol(normShop),
    (snap) => {
      const list: ServiceCatalogueItem[] = snap.docs
        .map((d) => ({
          ...(d.data() as ServiceCatalogueItem),
          id: d.id,
        }))
        .filter((s) => normalizeShopId(s.shopId) === normShop)
        .filter((s) => includeInactive || s.active !== false)
        .filter((s) => matchesBranch(s.branchId, branchId))
        .sort((a, b) => a.name.localeCompare(b.name));
      onChange(list);
    },
    () => onChange([])
  );
}

export async function getShopServices(
  shopId: string,
  branchId?: string,
  includeInactive = false
): Promise<ServiceCatalogueItem[]> {
  const normShop = normalizeShopId(shopId);
  if (!normShop) return [];
  const snap = await getDocs(getServicesCol(normShop));
  return snap.docs
    .map((d) => ({ ...(d.data() as ServiceCatalogueItem), id: d.id }))
    .filter((s) => normalizeShopId(s.shopId) === normShop)
    .filter((s) => includeInactive || s.active !== false)
    .filter((s) => matchesBranch(s.branchId, branchId))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function createShopService(
  shopId: string,
  user: AuditUser,
  input: CreateServiceCatalogueInput
): Promise<ServiceCatalogueItem> {
  const normShop = normalizeShopId(shopId);
  if (!normShop) throw new Error("Shop ID is required.");
  const name = (input.name || "").trim();
  if (!name) throw new Error("Service name is required.");

  const defaultPrice = Math.max(0, Number(input.defaultPrice) || 0);
  const parsedPartsCost =
    typeof input.partsCost === "number" && Number.isFinite(input.partsCost) && input.partsCost > 0
      ? Math.round(input.partsCost * 100) / 100
      : 0;
  const cleanRepairPartId = (input.repairPartId || "").trim();
  const cleanRepairPartQty = cleanRepairPartId
    ? Math.max(1, Math.floor(Number(input.repairPartQty) || 1))
    : undefined;
  const now = Date.now();
  const id = `svc_cat_${now}_${Math.random().toString(36).substring(2, 7)}`;

  const record: ServiceCatalogueItem = {
    id,
    shopId: normShop,
    branchId: (input.branchId && input.branchId !== "ALL" ? input.branchId : "ALL").trim(),
    ...(input.branchName ? { branchName: input.branchName } : {}),
    name,
    description: (input.description || "").trim(),
    category: (input.category || "General Labour").trim(),
    defaultPrice,
    ...(parsedPartsCost > 0 ? { partsCost: parsedPartsCost } : {}),
    ...(cleanRepairPartId
      ? {
          repairPartId: cleanRepairPartId,
          repairPartName: (input.repairPartName || "").trim(),
          repairPartSku: (input.repairPartSku || "").trim(),
          repairPartQty: cleanRepairPartQty,
        }
      : {}),
    taxable: input.taxable !== false,
    ...(typeof input.estimatedDurationMinutes === "number" &&
    input.estimatedDurationMinutes > 0
      ? { estimatedDurationMinutes: Math.round(input.estimatedDurationMinutes) }
      : {}),
    active: input.active !== false,
    createdBy: {
      userId: user.userId,
      username: user.username,
      role: user.role,
      displayName: user.displayName || user.username,
    },
    createdAt: now,
    updatedAt: now,
  };

  await setDoc(doc(db, "shops", normShop, SERVICES_COLLECTION, id), record);
  return record;
}

export async function updateShopService(
  shopId: string,
  serviceId: string,
  user: AuditUser,
  updates: Partial<CreateServiceCatalogueInput>
): Promise<void> {
  const normShop = normalizeShopId(shopId);
  if (!normShop || !serviceId) throw new Error("Shop ID and Service ID are required.");

  const patch: Record<string, unknown> = {
    updatedAt: Date.now(),
    updatedBy: {
      userId: user.userId,
      username: user.username,
      role: user.role,
      displayName: user.displayName || user.username,
    },
  };

  if (updates.name !== undefined) patch.name = updates.name.trim();
  if (updates.description !== undefined) patch.description = updates.description.trim();
  if (updates.category !== undefined) patch.category = updates.category.trim();
  if (updates.defaultPrice !== undefined)
    patch.defaultPrice = Math.max(0, Number(updates.defaultPrice) || 0);
  if (updates.partsCost !== undefined) {
    const cleanCost = Math.max(0, Number(updates.partsCost) || 0);
    patch.partsCost = cleanCost > 0 ? Math.round(cleanCost * 100) / 100 : 0;
  }
  if (updates.repairPartId !== undefined) {
    const cleanPartId = (updates.repairPartId || "").trim();
    if (cleanPartId) {
      patch.repairPartId = cleanPartId;
      patch.repairPartName = (updates.repairPartName || "").trim();
      patch.repairPartSku = (updates.repairPartSku || "").trim();
      patch.repairPartQty = Math.max(1, Math.floor(Number(updates.repairPartQty) || 1));
    } else {
      patch.repairPartId = null;
      patch.repairPartName = null;
      patch.repairPartSku = null;
      patch.repairPartQty = null;
    }
  }
  if (updates.taxable !== undefined) patch.taxable = Boolean(updates.taxable);
  if (updates.estimatedDurationMinutes !== undefined) {
    patch.estimatedDurationMinutes =
      updates.estimatedDurationMinutes > 0
        ? Math.round(updates.estimatedDurationMinutes)
        : null;
  }
  if (updates.active !== undefined) patch.active = Boolean(updates.active);
  if (updates.branchId !== undefined) {
    patch.branchId = updates.branchId || "ALL";
  }

  await updateDoc(doc(db, "shops", normShop, SERVICES_COLLECTION, serviceId), patch);
}

export async function deleteShopService(shopId: string, serviceId: string): Promise<void> {
  const normShop = normalizeShopId(shopId);
  if (!normShop || !serviceId) return;
  await deleteDoc(doc(db, "shops", normShop, SERVICES_COLLECTION, serviceId));
}
