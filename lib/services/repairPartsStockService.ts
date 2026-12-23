/**
 * lib/services/repairPartsStockService.ts
 *
 * Multi-tenant Repair Parts Stock inventory stored directly under Repair
 * (`shops/{shopId}/repair_parts/{partId}`).
 *
 * Tracks unit cost (`costPrice`), selling price (`sellingPrice`), physical
 * stock quantity (`stockQuantity`), reserved quantity (`reservedQuantity`),
 * low-stock threshold, SKU, compatible model, and supplier.
 *
 * Strictly Firestore-backed — zero mock or seeded items.
 */

import {
  collection,
  doc,
  onSnapshot,
  setDoc,
  updateDoc,
  deleteDoc,
  runTransaction,
  Unsubscribe,
} from "firebase/firestore";
import { db } from "../firebase";
import { normalizeShopId } from "./shopAuthService";
import type { AuditUser } from "../types/catalog";

export const REPAIR_PARTS_COLLECTION = "repair_parts";

export const REPAIR_PARTS_CATEGORIES = [
  "Displays & Screens",
  "Batteries",
  "Charging Ports & Flex",
  "Cameras & Lenses",
  "Back Glass & Housing",
  "Motherboard & ICs",
  "Speakers, Mic & Audio",
  "Consumables & Other",
] as const;

export interface RepairPartStockItem {
  id: string;
  shopId: string;
  /** "ALL" or specific branchId */
  branchId: string;
  name: string;
  sku: string;
  category: string;
  compatibleModel?: string;
  /** Purchase / unit cost price (LKR) */
  costPrice: number;
  /** Default billing / selling price (LKR) */
  sellingPrice: number;
  /** Physical units currently in stock */
  stockQuantity: number;
  /** Units currently reserved on open repair jobs */
  reservedQuantity: number;
  /** Low-stock alert threshold */
  minStockLevel: number;
  supplierName?: string;
  notes?: string;
  createdBy?: {
    userId: string;
    username: string;
    role: string;
    displayName?: string;
  };
  createdAt: number;
  updatedAt: number;
}

export interface CreateRepairPartStockInput {
  name: string;
  sku?: string;
  category: string;
  compatibleModel?: string;
  costPrice: number;
  sellingPrice: number;
  stockQuantity: number;
  minStockLevel?: number;
  supplierName?: string;
  notes?: string;
  branchId?: string;
}

export interface UpdateRepairPartStockInput {
  name?: string;
  sku?: string;
  category?: string;
  compatibleModel?: string;
  costPrice?: number;
  sellingPrice?: number;
  stockQuantity?: number;
  minStockLevel?: number;
  supplierName?: string;
  notes?: string;
  branchId?: string;
}

function normalizeRepairPartDoc(
  id: string,
  shopId: string,
  raw: Record<string, unknown>
): RepairPartStockItem {
  const costPrice = Math.max(
    0,
    Number(raw.costPrice ?? raw.costPriceLKR ?? 0) || 0
  );
  const sellingPrice = Math.max(
    0,
    Number(raw.sellingPrice ?? raw.sellingPriceLKR ?? 0) || 0
  );
  const stockQuantity = Number(raw.stockQuantity ?? raw.inStockQty ?? 0) || 0;
  const reservedQuantity = Math.max(0, Number(raw.reservedQuantity ?? 0) || 0);
  const minStockLevel = Math.max(0, Number(raw.minStockLevel ?? 2) || 0);

  return {
    id,
    shopId: normalizeShopId(String(raw.shopId || shopId)),
    branchId: String(raw.branchId || "ALL"),
    name: String(raw.name || "Unnamed Part"),
    sku: String(raw.sku || ""),
    category: String(raw.category || "Consumables & Other"),
    compatibleModel: raw.compatibleModel ? String(raw.compatibleModel) : undefined,
    costPrice,
    sellingPrice,
    stockQuantity,
    reservedQuantity,
    minStockLevel,
    supplierName: raw.supplierName ? String(raw.supplierName) : undefined,
    notes: raw.notes ? String(raw.notes) : undefined,
    createdBy: raw.createdBy as RepairPartStockItem["createdBy"],
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || Date.now(),
  };
}

/**
 * Real-time subscription to Repair Parts Stock scoped to shopId & active branch.
 * Filters out any legacy `part_init_` mock entries.
 */
export function subscribeToRepairPartsStock(
  shopId: string,
  branchId: string | undefined,
  onUpdate: (parts: RepairPartStockItem[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const normShop = normalizeShopId(shopId);
  if (!normShop) {
    onUpdate([]);
    return () => {};
  }

  const colRef = collection(db, "shops", normShop, REPAIR_PARTS_COLLECTION);
  return onSnapshot(
    colRef,
    (snap) => {
      let list = snap.docs
        .filter((d) => !d.id.startsWith("part_init_"))
        .map((d) =>
          normalizeRepairPartDoc(d.id, normShop, d.data() as Record<string, unknown>)
        );

      if (branchId && branchId !== "ALL") {
        list = list.filter((p) => !p.branchId || p.branchId === "ALL" || p.branchId === branchId);
      }

      list.sort((a, b) => b.updatedAt - a.updatedAt);
      onUpdate(list);
    },
    (err) => {
      console.error("[RepairPartsStockService] Snapshot error:", err);
      onError?.(err);
    }
  );
}

/**
 * Creates a new repair part stock entry with cost price & stock quantity.
 */
export async function createRepairPartStock(
  shopId: string,
  branchId: string,
  user: AuditUser,
  input: CreateRepairPartStockInput
): Promise<RepairPartStockItem> {
  const normShop = normalizeShopId(shopId);
  if (!normShop) throw new Error("Active shop session required.");
  const cleanName = input.name.trim();
  if (!cleanName) throw new Error("Part name is required.");

  const now = Date.now();
  const id = `rpart_${now}_${Math.random().toString(36).substring(2, 7)}`;
  const sku =
    input.sku?.trim() ||
    `PRT-${Math.floor(1000 + Math.random() * 9000)}`;
  const costPrice = Math.max(0, Number(input.costPrice) || 0);
  const sellingPrice = Math.max(0, Number(input.sellingPrice) || 0);
  const stockQuantity = Math.max(0, Math.round(Number(input.stockQuantity) || 0));
  const minStockLevel = Math.max(0, Math.round(Number(input.minStockLevel ?? 2) || 0));
  const targetBranch = input.branchId || branchId || "ALL";

  const record: RepairPartStockItem = {
    id,
    shopId: normShop,
    branchId: targetBranch,
    name: cleanName,
    sku,
    category: input.category?.trim() || "Consumables & Other",
    ...(input.compatibleModel?.trim()
      ? { compatibleModel: input.compatibleModel.trim() }
      : {}),
    costPrice,
    sellingPrice,
    stockQuantity,
    reservedQuantity: 0,
    minStockLevel,
    ...(input.supplierName?.trim() ? { supplierName: input.supplierName.trim() } : {}),
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    createdBy: {
      userId: user.userId,
      username: user.username,
      role: user.role,
      displayName: user.displayName || user.username,
    },
    createdAt: now,
    updatedAt: now,
  };

  await setDoc(doc(db, "shops", normShop, REPAIR_PARTS_COLLECTION, id), {
    ...record,
    // Legacy mirror fields for backward compatibility
    costPriceLKR: costPrice,
    sellingPriceLKR: sellingPrice,
    inStockQty: stockQuantity,
  });

  if (stockQuantity > 0) {
    try {
      const txId = `stk_rp_in_${now}_${Math.random().toString(36).substring(2, 6)}`;
      await setDoc(doc(db, "shops", normShop, "stock_transactions", txId), {
        id: txId,
        shopId: normShop,
        branchId: targetBranch === "ALL" ? "main" : targetBranch,
        productId: id,
        productName: cleanName,
        sku,
        type: "PURCHASE",
        quantityDelta: stockQuantity,
        previousStock: 0,
        newStock: stockQuantity,
        reason: "Repair Part Stock Initialized",
        unitCost: costPrice,
        unitSellingPrice: sellingPrice,
        totalValueChange: stockQuantity * costPrice,
        performedBy: record.createdBy,
        createdAt: now,
      });
    } catch {
      // Non-fatal audit log
    }
  }

  return record;
}

/**
 * Updates metadata, cost, price, or stock quantity of an existing repair part.
 */
export async function updateRepairPartStock(
  shopId: string,
  partId: string,
  user: AuditUser,
  updates: UpdateRepairPartStockInput
): Promise<void> {
  const normShop = normalizeShopId(shopId);
  if (!normShop || !partId) throw new Error("Shop and Part ID required.");

  const now = Date.now();
  const patch: Record<string, unknown> = {
    updatedAt: now,
    updatedBy: {
      userId: user.userId,
      username: user.username,
      role: user.role,
      displayName: user.displayName || user.username,
    },
  };

  if (updates.name !== undefined) patch.name = updates.name.trim();
  if (updates.sku !== undefined) patch.sku = updates.sku.trim();
  if (updates.category !== undefined) patch.category = updates.category.trim();
  if (updates.compatibleModel !== undefined)
    patch.compatibleModel = updates.compatibleModel.trim();
  if (updates.costPrice !== undefined) {
    const c = Math.max(0, Number(updates.costPrice) || 0);
    patch.costPrice = c;
    patch.costPriceLKR = c;
  }
  if (updates.sellingPrice !== undefined) {
    const s = Math.max(0, Number(updates.sellingPrice) || 0);
    patch.sellingPrice = s;
    patch.sellingPriceLKR = s;
  }
  if (updates.stockQuantity !== undefined) {
    const q = Math.round(Number(updates.stockQuantity) || 0);
    patch.stockQuantity = q;
    patch.inStockQty = q;
  }
  if (updates.minStockLevel !== undefined) {
    patch.minStockLevel = Math.max(0, Math.round(Number(updates.minStockLevel) || 0));
  }
  if (updates.supplierName !== undefined) patch.supplierName = updates.supplierName.trim();
  if (updates.notes !== undefined) patch.notes = updates.notes.trim();
  if (updates.branchId !== undefined) patch.branchId = updates.branchId || "ALL";

  await updateDoc(doc(db, "shops", normShop, REPAIR_PARTS_COLLECTION, partId), patch);
}

/**
 * Atomically restocks (adds delta) or reconciles (sets exact count) a repair part's quantity
 * and optionally updates its unit cost price.
 */
export async function adjustRepairPartStockQuantity(
  shopId: string,
  branchId: string,
  partId: string,
  user: AuditUser,
  params: {
    mode: "add" | "set";
    quantity: number;
    newCostPrice?: number;
    reason?: string;
  }
): Promise<{ previousStock: number; newStock: number }> {
  const normShop = normalizeShopId(shopId);
  if (!normShop || !partId) throw new Error("Shop and Part ID required.");

  const partRef = doc(db, "shops", normShop, REPAIR_PARTS_COLLECTION, partId);
  const now = Date.now();
  let previousStock = 0;
  let newStock = 0;

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(partRef);
    if (!snap.exists()) {
      throw new Error("Repair part not found.");
    }
    const current = normalizeRepairPartDoc(
      snap.id,
      normShop,
      snap.data() as Record<string, unknown>
    );
    previousStock = current.stockQuantity;
    const rawQty = Math.round(Number(params.quantity) || 0);
    newStock = params.mode === "add" ? previousStock + rawQty : Math.max(0, rawQty);
    const delta = newStock - previousStock;

    const nextCost =
      params.newCostPrice !== undefined && Number.isFinite(params.newCostPrice)
        ? Math.max(0, Number(params.newCostPrice))
        : current.costPrice;

    tx.update(partRef, {
      stockQuantity: newStock,
      inStockQty: newStock,
      costPrice: nextCost,
      costPriceLKR: nextCost,
      updatedAt: now,
    });

    if (delta !== 0) {
      const txId = `stk_rp_adj_${now}_${Math.random().toString(36).substring(2, 6)}`;
      tx.set(doc(db, "shops", normShop, "stock_transactions", txId), {
        id: txId,
        shopId: normShop,
        branchId: branchId && branchId !== "ALL" ? branchId : "main",
        productId: partId,
        productName: current.name,
        sku: current.sku,
        type: delta > 0 ? "PURCHASE" : "ADJUSTMENT",
        quantityDelta: delta,
        previousStock,
        newStock,
        reason:
          params.reason?.trim() ||
          (params.mode === "add" ? "Repair Part Restocked" : "Repair Part Stock Count Adjusted"),
        unitCost: nextCost,
        unitSellingPrice: current.sellingPrice,
        totalValueChange: delta * nextCost,
        performedBy: {
          userId: user.userId,
          username: user.username,
          role: user.role,
          displayName: user.displayName || user.username,
        },
        createdAt: now,
      });
    }
  });

  return { previousStock, newStock };
}

export async function deleteRepairPartStock(shopId: string, partId: string): Promise<void> {
  const normShop = normalizeShopId(shopId);
  if (!normShop || !partId) return;
  await deleteDoc(doc(db, "shops", normShop, REPAIR_PARTS_COLLECTION, partId));
}
