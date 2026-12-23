/**
 * lib/services/repairReservationService.ts
 *
 * Transactional Repair Job & Parts Reservation Engine for the unified POS Terminal.
 *
 * Multi-tenancy & transactional guarantees:
 * - Every document carries `shopId`, `branchId`, `createdBy`, `createdAt`, `updatedAt`.
 * - Sequential job numbers per shop & branch (`RP-0001`, `RP-0002`, ...) generated via
 *   a Firestore transaction on `shops/{shopId}/branches/{branchId}/counters/repair_jobs`.
 * - Adding a part to a repair job runs a Firestore `runTransaction` that checks available
 *   stock (`stockQuantity - reservedQuantity`), blocks 0/short stock unless `allowNegativeStock`
 *   or explicit manager override, and increments `reservedQuantity` atomically.
 * - Removing a part atomically decrements `reservedQuantity` and marks the part released.
 * - Role checks enforce RBAC: technicians can update status & parts; only managers/admins
 *   can cancel jobs, edit prices, override negative-stock reservations, or reopen locked jobs.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  onSnapshot,
  runTransaction,
  orderBy,
  query,
  Unsubscribe,
} from "firebase/firestore";
import { db } from "../firebase";
import { normalizeShopId } from "./shopAuthService";
import { fetchEffectiveStockSettings } from "./stockSettingsService";
import { getSellableStock } from "../stock/oversellPolicy";
import {
  isRepairManagerRole,
  evaluateRepairJobAlerts,
  getRepairRowState,
  formatLkr,
} from "../repair/repairHelpers";
export { isRepairManagerRole, evaluateRepairJobAlerts, getRepairRowState, formatLkr };
import type { AuditUser, ProductItem } from "../types/catalog";
import type {
  DeviceAccessories,
  DeviceType,
  PhysicalConditionAssessment,
  RepairAttachment,
  RepairPartUsage,
  RepairPayment,
  RepairPriority,
  RepairServiceLine,
  RepairStatus,
  RepairStatusEvent,
  RepairTicket,
} from "../types/repair";

const SHOPS_COLLECTION = "shops";
const REPAIRS_COLLECTION = "repairs";

function cleanObj<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

/**
 * Generates sequential per-shop, per-branch repair job numbers: RP-0001, RP-0002, ...
 */
export async function generateSequentialRepairJobNumber(
  shopId: string,
  branchId = "main"
): Promise<string> {
  const normShop = normalizeShopId(shopId);
  const bId = branchId && branchId !== "ALL" ? branchId : "main";
  const counterRef = doc(
    db,
    SHOPS_COLLECTION,
    normShop,
    "branches",
    bId,
    "counters",
    "repair_jobs"
  );

  const nextSeq = await runTransaction(db, async (tx) => {
    const snap = await tx.get(counterRef);
    const current = snap.exists() ? Number(snap.data()?.seq) || 0 : 0;
    const next = current + 1;
    tx.set(
      counterRef,
      {
        shopId: normShop,
        branchId: bId,
        seq: next,
        updatedAt: Date.now(),
      },
      { merge: true }
    );
    return next;
  });

  return `RP-${String(nextSeq).padStart(4, "0")}`;
}

/**
 * Real-time subscription to repair jobs strictly scoped by `shopId` and `branchId`.
 */
export function subscribeToBranchRepairJobs(
  shopId: string,
  branchId: string | undefined,
  onChange: (jobs: RepairTicket[]) => void
): Unsubscribe {
  const normShop = normalizeShopId(shopId);
  if (!normShop) {
    onChange([]);
    return () => {};
  }

  const colRef = collection(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION);
  const q = query(colRef, orderBy("createdAt", "desc"));

  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ ...(d.data() as RepairTicket), id: d.id }))
        .filter((j) => normalizeShopId(j.shopId) === normShop)
        .filter((j) => {
          if (!branchId || branchId === "ALL") return true;
          return (j.branchId || "main") === branchId;
        });
      onChange(list);
    },
    () => onChange([])
  );
}

export interface CreateTerminalRepairJobInput {
  branchId: string;
  branchName: string;
  customerId?: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  deviceType?: DeviceType;
  brand: string;
  model: string;
  color?: string;
  imei1?: string;
  serialNumber?: string;
  passcodeProtected?: boolean;
  passcodeMasked?: string;
  reportedFaults: string[];
  intakeNotes?: string;
  diagnosisNotes?: string;
  condition?: Partial<PhysicalConditionAssessment>;
  accessories?: Partial<DeviceAccessories>;
  intakePhotoUrls?: string[];
  priority?: RepairPriority;
  assignedTechnicianId?: string;
  assignedTechnicianName?: string;
  estimatedCompletionDate?: string;
  expectedPartsDate?: string;
  serviceLines?: RepairServiceLine[];
  initialDepositAmount?: number;
  depositPaymentMethod?: "cash" | "card" | "bank_transfer" | "qr";
  warrantyPeriodDays?: number;
  isWarrantyRework?: boolean;
  originalTicketId?: string;
  originalTicketNumber?: string;
}

/**
 * Creates a new branch-scoped repair job with sequential `RP-XXXX` job number,
 * initial status_history log, optional advance deposit, and optional photo attachments.
 */
export async function createTerminalRepairJob(
  shopId: string,
  shopName: string,
  user: AuditUser,
  input: CreateTerminalRepairJobInput
): Promise<RepairTicket> {
  const normShop = normalizeShopId(shopId);
  if (!normShop) throw new Error("Shop session required.");
  if (!input.customerName.trim()) throw new Error("Customer name is required.");
  if (!input.model.trim()) throw new Error("Device model is required.");

  const branchId = input.branchId && input.branchId !== "ALL" ? input.branchId : "main";
  const branchName = input.branchName || "Main Branch";
  const now = Date.now();
  const ticketId = `rep_${now}_${Math.random().toString(36).substring(2, 7)}`;
  const ticketNumber = await generateSequentialRepairJobNumber(normShop, branchId);

  const serviceLines: RepairServiceLine[] = (input.serviceLines || []).map((sl) => ({
    ...sl,
    unitPrice: input.isWarrantyRework ? 0 : Math.max(0, Number(sl.unitPrice) || 0),
    quantity: Math.max(1, Number(sl.quantity) || 1),
    isWarrantyZero: Boolean(input.isWarrantyRework || sl.isWarrantyZero),
  }));

  const estimatedCost = input.isWarrantyRework
    ? 0
    : serviceLines.reduce((acc, s) => acc + s.unitPrice * s.quantity, 0);
  const depositPaid = Math.max(0, Number(input.initialDepositAmount) || 0);
  const balanceDue = Math.max(0, estimatedCost - depositPaid);

  const warrantyDays = Math.max(0, Number(input.warrantyPeriodDays) || 0);
  const warrantyExpiryDate =
    warrantyDays > 0
      ? new Date(now + warrantyDays * 86_400_000).toISOString().slice(0, 10)
      : undefined;

  const auditUser: AuditUser = {
    userId: user.userId,
    username: user.username,
    role: user.role,
    displayName: user.displayName || user.username,
  };

  const ticket: RepairTicket = cleanObj({
    id: ticketId,
    ticketNumber,
    shopId: normShop,
    shopName,
    branchId,
    branchName,
    ...(input.customerId ? { customerId: input.customerId } : {}),
    customerName: input.customerName.trim(),
    customerPhone: (input.customerPhone || "").trim(),
    ...(input.customerEmail ? { customerEmail: input.customerEmail.trim() } : {}),
    deviceType: input.deviceType || "phone",
    brand: (input.brand || "").trim() || "Unknown",
    model: input.model.trim(),
    ...(input.color ? { color: input.color.trim() } : {}),
    ...(input.serialNumber ? { serialNumber: input.serialNumber.trim() } : {}),
    ...(input.imei1 ? { imei1: input.imei1.trim() } : {}),
    passcodeProtected: Boolean(input.passcodeProtected || input.passcodeMasked),
    ...(input.passcodeMasked ? { passcodeMasked: input.passcodeMasked.trim() } : {}),
    passcodeClearedOnDelivery: false,
    reportedFaults:
      input.reportedFaults.length > 0 ? input.reportedFaults : ["General Inspection"],
    intakeNotes: (input.intakeNotes || "").trim(),
    ...(input.diagnosisNotes ? { diagnosisNotes: input.diagnosisNotes.trim() } : {}),
    condition: {
      screenCondition: input.condition?.screenCondition || "mint",
      frameCondition: input.condition?.frameCondition || "mint",
      backGlassCondition: input.condition?.backGlassCondition || "mint",
      liquidDamageIndicator: input.condition?.liquidDamageIndicator || "intact",
      cameraLenses: input.condition?.cameraLenses || "clean",
      buttonsFeel: input.condition?.buttonsFeel || "responsive",
      chargePortCondition: input.condition?.chargePortCondition || "clean",
      ...(input.condition?.notes ? { notes: input.condition.notes } : {}),
    },
    accessories: {
      simTray: Boolean(input.accessories?.simTray),
      simCard: Boolean(input.accessories?.simCard),
      sdCard: Boolean(input.accessories?.sdCard),
      protectiveCase: Boolean(input.accessories?.protectiveCase),
      chargerAdapter: Boolean(input.accessories?.chargerAdapter),
      chargingCable: Boolean(input.accessories?.chargingCable),
      originalBox: Boolean(input.accessories?.originalBox),
      ...(input.accessories?.otherItems ? { otherItems: input.accessories.otherItems } : {}),
    },
    intakePhotoUrls: input.intakePhotoUrls || [],
    status: "received" as RepairStatus,
    priority: input.priority || "normal",
    isWarrantyRework: Boolean(input.isWarrantyRework),
    ...(input.originalTicketId ? { originalTicketId: input.originalTicketId } : {}),
    ...(input.originalTicketNumber
      ? { originalTicketNumber: input.originalTicketNumber }
      : {}),
    ...(input.assignedTechnicianId
      ? { assignedTechnicianId: input.assignedTechnicianId }
      : {}),
    ...(input.assignedTechnicianName
      ? { assignedTechnicianName: input.assignedTechnicianName }
      : {}),
    serviceLines,
    estimateApproved: false,
    ...(input.expectedPartsDate ? { expectedPartsDate: input.expectedPartsDate } : {}),
    unclaimedAfterDays: 30,
    ...(warrantyDays > 0 ? { warrantyPeriodDays: warrantyDays, warrantyExpiryDate } : {}),
    isLocked: false,
    estimatedCost,
    depositPaid,
    totalPaid: depositPaid,
    balanceDue,
    ...(input.estimatedCompletionDate
      ? { estimatedCompletionDate: input.estimatedCompletionDate }
      : {}),
    createdAt: now,
    createdAtISO: new Date(now).toISOString(),
    updatedAt: now,
    intakeOperator: auditUser,
  });

  const ticketRef = doc(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId);
  await setDoc(ticketRef, ticket);

  // Initial status history entry
  const histId = `hist_${now}_${Math.random().toString(36).substring(2, 6)}`;
  const histEvent: RepairStatusEvent = {
    id: histId,
    ticketId,
    shopId: normShop,
    fromStatus: "NONE",
    toStatus: "received",
    reason: input.isWarrantyRework
      ? `Warranty return linked to ${input.originalTicketNumber || input.originalTicketId || "previous job"}`
      : "Repair job checked in",
    performedBy: auditUser,
    timestamp: now,
  };
  await setDoc(
    doc(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId, "status_history", histId),
    { ...histEvent, branchId, createdAt: now, updatedAt: now }
  );

  // Save intake photos to `repair_attachments` subcollection
  if (input.intakePhotoUrls && input.intakePhotoUrls.length > 0) {
    await Promise.all(
      input.intakePhotoUrls.map((url, idx) =>
        addRepairAttachment(normShop, branchId, ticketId, auditUser, {
          url,
          label: `Intake Photo #${idx + 1}`,
        })
      )
    );
  }

  // Record initial advance deposit if provided
  if (depositPaid > 0) {
    await recordRepairAdvancePayment(normShop, branchId, ticketId, auditUser, {
      amount: depositPaid,
      paymentMethod: input.depositPaymentMethod || "cash",
      notes: "Initial advance deposit at check-in",
      skipTicketIncrement: true,
    });
  }

  return ticket;
}

/**
 * Adds a photo/file attachment under `shops/{shopId}/repairs/{ticketId}/repair_attachments`.
 */
export async function addRepairAttachment(
  shopId: string,
  branchId: string,
  ticketId: string,
  user: AuditUser,
  input: { url: string; label?: string }
): Promise<RepairAttachment> {
  const normShop = normalizeShopId(shopId);
  const now = Date.now();
  const id = `att_${now}_${Math.random().toString(36).substring(2, 7)}`;
  const record: RepairAttachment = {
    id,
    ticketId,
    shopId: normShop,
    branchId: branchId || "main",
    url: input.url,
    ...(input.label ? { label: input.label } : {}),
    uploadedBy: {
      userId: user.userId,
      username: user.username,
      role: user.role,
      displayName: user.displayName || user.username,
    },
    createdAt: now,
  };
  await setDoc(
    doc(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId, "repair_attachments", id),
    { ...record, updatedAt: now }
  );
  return record;
}

export async function getRepairAttachments(
  shopId: string,
  ticketId: string
): Promise<RepairAttachment[]> {
  const normShop = normalizeShopId(shopId);
  const snap = await getDocs(
    collection(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId, "repair_attachments")
  );
  return snap.docs
    .map((d) => ({ ...(d.data() as RepairAttachment), id: d.id }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Atomically reserves product stock for a repair job inside a Firestore transaction.
 * - Checks `available = stockQuantity - reservedQuantity`.
 * - Blocks if `available < quantity` unless `allowNegativeStock` is on OR an authorized
 *   manager/admin explicitly sets `allowManagerOverride: true`.
 * - Increments `reservedQuantity` on the product (and variant if specified).
 * - Creates `parts_usage` record with `status: "reserved"` and recalculates job totals.
 */
export async function reservePartForRepairJob(
  shopId: string,
  branchId: string,
  ticketId: string,
  user: AuditUser,
  input: {
    productId: string;
    variantId?: string;
    variantLabel?: string;
    productName: string;
    sku: string;
    quantity: number;
    unitCost: number;
    unitSellingPrice: number;
    notes?: string;
  },
  options: { allowManagerOverride?: boolean } = {}
): Promise<{ partUsage: RepairPartUsage; remainingAvailable: number }> {
  const normShop = normalizeShopId(shopId);
  const bId = branchId && branchId !== "ALL" ? branchId : "main";
  const qty = Math.floor(Number(input.quantity) || 0);
  if (qty <= 0) throw new Error("Part quantity must be at least 1.");

  const { effective: stockSettings } = await fetchEffectiveStockSettings(normShop, bId);
  const canBypass =
    Boolean(stockSettings.allowNegativeStock) ||
    (Boolean(options.allowManagerOverride) && isRepairManagerRole(user.role));

  const now = Date.now();
  const partUsageId = `part_${now}_${Math.random().toString(36).substring(2, 7)}`;

  const ticketRef = doc(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId);
  const repairPartRef = doc(db, SHOPS_COLLECTION, normShop, "repair_parts", input.productId);
  const shopProdRef = doc(db, SHOPS_COLLECTION, normShop, "products", input.productId);
  const branchProdRef = doc(
    db,
    SHOPS_COLLECTION,
    normShop,
    "branches",
    bId,
    "products",
    input.productId
  );
  const rootProdRef = doc(db, "products", input.productId);
  const partRef = doc(
    db,
    SHOPS_COLLECTION,
    normShop,
    REPAIRS_COLLECTION,
    ticketId,
    "parts_usage",
    partUsageId
  );

  // Pre-read existing parts to recalculate estimate cost cleanly
  const existingPartsSnap = await getDocs(
    collection(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId, "parts_usage")
  );
  const existingParts = existingPartsSnap.docs
    .map((d) => ({ ...(d.data() as RepairPartUsage), id: d.id }))
    .filter((p) => p.status === "reserved" || p.status === "consumed");

  let remainingAvailable = 0;
  let createdUsage: RepairPartUsage | null = null;

  await runTransaction(db, async (tx) => {
    const [ticketSnap, repairPartSnap, shopSnap, branchSnap, rootSnap] = await Promise.all([
      tx.get(ticketRef),
      tx.get(repairPartRef),
      tx.get(shopProdRef),
      tx.get(branchProdRef),
      tx.get(rootProdRef),
    ]);

    if (!ticketSnap.exists()) {
      throw new Error("Repair job not found.");
    }
    const ticket = ticketSnap.data() as RepairTicket;
    if (ticket.isLocked && !isRepairManagerRole(user.role)) {
      throw new Error("This repair job is locked after collection. Only a manager can edit it.");
    }

    const isDedicatedRepairPart = repairPartSnap.exists();
    const rawRp = isDedicatedRepairPart
      ? (repairPartSnap.data() as Record<string, unknown>)
      : null;

    const prodData: ProductItem | null = isDedicatedRepairPart && rawRp
      ? ({
          id: repairPartSnap.id,
          shopId: normShop,
          name: String(rawRp.name || input.productName),
          sku: String(rawRp.sku || input.sku || ""),
          costPrice: Number(rawRp.costPrice ?? rawRp.costPriceLKR ?? 0) || 0,
          sellingPrice: Number(rawRp.sellingPrice ?? rawRp.sellingPriceLKR ?? 0) || 0,
          stockQuantity: Number(rawRp.stockQuantity ?? rawRp.inStockQty ?? 0) || 0,
          reservedQuantity: Math.max(0, Number(rawRp.reservedQuantity ?? 0) || 0),
        } as ProductItem)
      : branchSnap.exists()
      ? ({ id: branchSnap.id, ...(branchSnap.data() as Omit<ProductItem, "id">) } as ProductItem)
      : shopSnap.exists()
      ? ({ id: shopSnap.id, ...(shopSnap.data() as Omit<ProductItem, "id">) } as ProductItem)
      : rootSnap.exists() &&
        normalizeShopId((rootSnap.data() as Partial<ProductItem>)?.shopId || "") === normShop
      ? ({ id: rootSnap.id, ...(rootSnap.data() as Omit<ProductItem, "id">) } as ProductItem)
      : null;

    if (!prodData) {
      throw new Error(`Part "${input.productName}" not found in shop inventory.`);
    }

    let nextVariants = Array.isArray(prodData.variants)
      ? prodData.variants.map((v) => ({ ...v }))
      : undefined;
    let nextParentReserved = Math.max(0, Number(prodData.reservedQuantity ?? 0));

    if (input.variantId && nextVariants && nextVariants.length > 0) {
      const idx = nextVariants.findIndex((v) => v.id === input.variantId);
      if (idx < 0) throw new Error("Selected product variant not found.");
      const vStock = Number(nextVariants[idx].stockQuantity ?? 0);
      const vReserved = Math.max(0, Number(nextVariants[idx].reservedQuantity ?? 0));
      const available = getSellableStock(vStock, vReserved);

      if (!canBypass && available < qty) {
        throw new Error(
          available <= 0
            ? `"${prodData.name}" (${input.variantLabel || nextVariants[idx].sku}) has 0 available stock and cannot be reserved.`
            : `Only ${available} unit(s) available to reserve for "${prodData.name}" (${input.variantLabel || nextVariants[idx].sku}).`
        );
      }

      nextVariants[idx].reservedQuantity = vReserved + qty;
      nextParentReserved = nextVariants.reduce(
        (sum, v) => sum + Math.max(0, Number(v.reservedQuantity ?? 0)),
        0
      );
      remainingAvailable = available - qty;
    } else {
      const pStock = Number(prodData.stockQuantity ?? 0);
      const available = getSellableStock(pStock, nextParentReserved);

      if (!canBypass && available < qty) {
        throw new Error(
          available <= 0
            ? `"${prodData.name}" has 0 available stock and cannot be reserved.`
            : `Only ${available} unit(s) available to reserve for "${prodData.name}".`
        );
      }

      nextParentReserved += qty;
      remainingAvailable = available - qty;
    }

    const sellingPrice = ticket.isWarrantyRework
      ? 0
      : Math.max(0, Number(input.unitSellingPrice) || 0);

    const partUsage: RepairPartUsage = cleanObj({
      id: partUsageId,
      ticketId,
      shopId: normShop,
      branchId: bId,
      productId: input.productId,
      ...(input.variantId ? { variantId: input.variantId } : {}),
      ...(input.variantLabel ? { variantLabel: input.variantLabel } : {}),
      productName: prodData.name || input.productName,
      sku: input.sku || prodData.sku || "",
      quantity: qty,
      unitCost: Number(input.unitCost ?? prodData.costPrice ?? 0),
      unitSellingPrice: sellingPrice,
      status: "reserved",
      ...(input.notes ? { notes: input.notes } : {}),
      recordedBy: {
        userId: user.userId,
        username: user.username,
        role: user.role,
        displayName: user.displayName || user.username,
      },
      recordedAt: now,
    });
    createdUsage = partUsage;

    const prodPatch: Record<string, unknown> = {
      reservedQuantity: nextParentReserved,
      updatedAt: now,
      ...(nextVariants ? { variants: nextVariants } : {}),
    };

    if (isDedicatedRepairPart) {
      tx.update(repairPartRef, {
        reservedQuantity: nextParentReserved,
        updatedAt: now,
      });
    }
    if (shopSnap.exists()) tx.update(shopProdRef, prodPatch);
    if (branchSnap.exists()) tx.update(branchProdRef, prodPatch);
    if (
      rootSnap.exists() &&
      normalizeShopId((rootSnap.data() as Partial<ProductItem>)?.shopId || "") === normShop
    ) {
      tx.update(rootProdRef, prodPatch);
    }

    tx.set(partRef, { ...partUsage, createdAt: now, updatedAt: now });

    // Recompute repair ticket estimated cost & balance
    const serviceTotal = (ticket.serviceLines || []).reduce(
      (sum, sl) => sum + (sl.isWarrantyZero ? 0 : sl.unitPrice * sl.quantity),
      0
    );
    const partsTotal =
      existingParts.reduce((sum, p) => sum + p.unitSellingPrice * p.quantity, 0) +
      sellingPrice * qty;
    const nextEstimated = ticket.isWarrantyRework ? 0 : serviceTotal + partsTotal;
    const nextBalance = Math.max(0, nextEstimated - (ticket.totalPaid || 0));
    const nextPartsSummary = [...existingParts, partUsage].map((p) => ({
      id: p.id,
      productId: p.productId,
      productName: p.productName,
      sku: p.sku || "",
      quantity: p.quantity,
      unitCost: p.unitCost || 0,
      unitSellingPrice: p.unitSellingPrice || 0,
      status: (p.status === "consumed" ? "consumed" : "reserved") as "reserved" | "consumed",
    }));
    const servicePartsCost = (ticket.serviceLines || []).reduce(
      (sum, sl) => sum + Math.max(0, Number(sl.partsCost) || 0) * Math.max(1, Number(sl.quantity) || 1),
      0
    );
    const reservedPartsCost = nextPartsSummary.reduce(
      (sum, p) => sum + Math.max(0, Number(p.unitCost) || 0) * Math.max(1, Number(p.quantity) || 1),
      0
    );

    tx.update(ticketRef, {
      estimatedCost: nextEstimated,
      balanceDue: nextBalance,
      internalPartsCost: Math.round((servicePartsCost + reservedPartsCost) * 100) / 100,
      reservedPartsSummary: nextPartsSummary,
      updatedAt: now,
    });
  });

  return { partUsage: createdUsage!, remainingAvailable };
}

/**
 * Atomically releases a reserved repair part back to branch available stock.
 */
export async function releaseReservedPartFromRepairJob(
  shopId: string,
  branchId: string,
  ticketId: string,
  partUsageId: string,
  user: AuditUser
): Promise<void> {
  const normShop = normalizeShopId(shopId);
  const bId = branchId && branchId !== "ALL" ? branchId : "main";
  const now = Date.now();

  const ticketRef = doc(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId);
  const partRef = doc(
    db,
    SHOPS_COLLECTION,
    normShop,
    REPAIRS_COLLECTION,
    ticketId,
    "parts_usage",
    partUsageId
  );

  // Pre-read sibling parts to recompute total cleanly
  const allPartsSnap = await getDocs(
    collection(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId, "parts_usage")
  );
  const otherActiveParts = allPartsSnap.docs
    .map((d) => ({ ...(d.data() as RepairPartUsage), id: d.id }))
    .filter(
      (p) => p.id !== partUsageId && (p.status === "reserved" || p.status === "consumed")
    );

  // Peek partUsage doc to find productId before entering transaction
  const prePartSnap = await getDoc(partRef);
  if (!prePartSnap.exists()) throw new Error("Repair part entry not found.");
  const prePart = prePartSnap.data() as RepairPartUsage;

  const repairPartRef = doc(db, SHOPS_COLLECTION, normShop, "repair_parts", prePart.productId);
  const shopProdRef = doc(db, SHOPS_COLLECTION, normShop, "products", prePart.productId);
  const branchProdRef = doc(
    db,
    SHOPS_COLLECTION,
    normShop,
    "branches",
    prePart.branchId || bId,
    "products",
    prePart.productId
  );
  const rootProdRef = doc(db, "products", prePart.productId);

  await runTransaction(db, async (tx) => {
    const [ticketSnap, partSnap, repairPartSnap, shopSnap, branchSnap, rootSnap] = await Promise.all([
      tx.get(ticketRef),
      tx.get(partRef),
      tx.get(repairPartRef),
      tx.get(shopProdRef),
      tx.get(branchProdRef),
      tx.get(rootProdRef),
    ]);

    if (!ticketSnap.exists() || !partSnap.exists()) {
      throw new Error("Repair job or part record no longer exists.");
    }
    const ticket = ticketSnap.data() as RepairTicket;
    const part = partSnap.data() as RepairPartUsage;

    if (ticket.isLocked && !isRepairManagerRole(user.role)) {
      throw new Error("Repair job is locked. Only a manager can modify parts.");
    }
    if (part.status !== "reserved") {
      return; // Already released or consumed
    }

    if (repairPartSnap.exists()) {
      const rpRaw = repairPartSnap.data() as Record<string, unknown>;
      const prevRes = Math.max(0, Number(rpRaw.reservedQuantity ?? 0) || 0);
      tx.update(repairPartRef, {
        reservedQuantity: Math.max(0, prevRes - part.quantity),
        updatedAt: now,
      });
    }

    const prodData: ProductItem | null = branchSnap.exists()
      ? ({ id: branchSnap.id, ...(branchSnap.data() as Omit<ProductItem, "id">) } as ProductItem)
      : shopSnap.exists()
      ? ({ id: shopSnap.id, ...(shopSnap.data() as Omit<ProductItem, "id">) } as ProductItem)
      : null;

    if (prodData) {
      let nextVariants = Array.isArray(prodData.variants)
        ? prodData.variants.map((v) => ({ ...v }))
        : undefined;
      let nextParentReserved = Math.max(0, Number(prodData.reservedQuantity ?? 0));

      if (part.variantId && nextVariants && nextVariants.length > 0) {
        const idx = nextVariants.findIndex((v) => v.id === part.variantId);
        if (idx >= 0) {
          const prevRes = Math.max(0, Number(nextVariants[idx].reservedQuantity ?? 0));
          nextVariants[idx].reservedQuantity = Math.max(0, prevRes - part.quantity);
        }
        nextParentReserved = nextVariants.reduce(
          (sum, v) => sum + Math.max(0, Number(v.reservedQuantity ?? 0)),
          0
        );
      } else {
        nextParentReserved = Math.max(0, nextParentReserved - part.quantity);
      }

      const prodPatch: Record<string, unknown> = {
        reservedQuantity: nextParentReserved,
        updatedAt: now,
        ...(nextVariants ? { variants: nextVariants } : {}),
      };
      if (shopSnap.exists()) tx.update(shopProdRef, prodPatch);
      if (branchSnap.exists()) tx.update(branchProdRef, prodPatch);
      if (
        rootSnap.exists() &&
        normalizeShopId((rootSnap.data() as Partial<ProductItem>)?.shopId || "") === normShop
      ) {
        tx.update(rootProdRef, prodPatch);
      }
    }

    tx.update(partRef, {
      status: "returned_to_stock",
      updatedAt: now,
    });

    const serviceTotal = (ticket.serviceLines || []).reduce(
      (sum, sl) => sum + (sl.isWarrantyZero ? 0 : sl.unitPrice * sl.quantity),
      0
    );
    const partsTotal = otherActiveParts.reduce(
      (sum, p) => sum + p.unitSellingPrice * p.quantity,
      0
    );
    const nextEstimated = ticket.isWarrantyRework ? 0 : serviceTotal + partsTotal;
    const nextBalance = Math.max(0, nextEstimated - (ticket.totalPaid || 0));
    const nextPartsSummary = otherActiveParts.map((p) => ({
      id: p.id,
      productId: p.productId,
      productName: p.productName,
      sku: p.sku || "",
      quantity: p.quantity,
      unitCost: p.unitCost || 0,
      unitSellingPrice: p.unitSellingPrice || 0,
      status: (p.status === "consumed" ? "consumed" : "reserved") as "reserved" | "consumed",
    }));
    const servicePartsCost = (ticket.serviceLines || []).reduce(
      (sum, sl) => sum + Math.max(0, Number(sl.partsCost) || 0) * Math.max(1, Number(sl.quantity) || 1),
      0
    );
    const reservedPartsCost = nextPartsSummary.reduce(
      (sum, p) => sum + Math.max(0, Number(p.unitCost) || 0) * Math.max(1, Number(p.quantity) || 1),
      0
    );

    tx.update(ticketRef, {
      estimatedCost: nextEstimated,
      balanceDue: nextBalance,
      internalPartsCost: Math.round((servicePartsCost + reservedPartsCost) * 100) / 100,
      reservedPartsSummary: nextPartsSummary,
      updatedAt: now,
    });
  });
}

/**
 * Records an advance/deposit payment on a repair job (deducted automatically when billed).
 */
export async function recordRepairAdvancePayment(
  shopId: string,
  branchId: string,
  ticketId: string,
  user: AuditUser,
  input: {
    amount: number;
    paymentMethod: "cash" | "card" | "bank_transfer" | "qr";
    type?: RepairPayment["type"];
    notes?: string;
    skipTicketIncrement?: boolean;
  }
): Promise<RepairPayment> {
  const normShop = normalizeShopId(shopId);
  const amount = Math.max(0, Number(input.amount) || 0);
  if (amount <= 0) throw new Error("Advance payment amount must be greater than zero.");

  const now = Date.now();
  const payId = `rpay_${now}_${Math.random().toString(36).substring(2, 7)}`;
  const receiptNumber = `ADV-${now.toString().slice(-6)}`;

  const payment: RepairPayment = cleanObj({
    id: payId,
    ticketId,
    shopId: normShop,
    type: input.type || "deposit",
    amount,
    paymentMethod: input.paymentMethod,
    receiptNumber,
    ...(input.notes ? { notes: input.notes } : {}),
    cashier: {
      userId: user.userId,
      username: user.username,
      role: user.role,
      displayName: user.displayName || user.username,
    },
    recordedAt: now,
  });

  const ticketRef = doc(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId);
  const payRef = doc(
    db,
    SHOPS_COLLECTION,
    normShop,
    REPAIRS_COLLECTION,
    ticketId,
    "payments",
    payId
  );

  await runTransaction(db, async (tx) => {
    const tSnap = await tx.get(ticketRef);
    if (!tSnap.exists()) throw new Error("Repair job not found.");
    const ticket = tSnap.data() as RepairTicket;
    if (ticket.isLocked && !isRepairManagerRole(user.role)) {
      throw new Error("Repair job is locked after collection.");
    }

    tx.set(payRef, { ...payment, branchId: branchId || "main", createdAt: now, updatedAt: now });

    if (!input.skipTicketIncrement) {
      const nextDeposit = (ticket.depositPaid || 0) + amount;
      const nextTotalPaid = (ticket.totalPaid || 0) + amount;
      const nextBalance = Math.max(0, (ticket.estimatedCost || 0) - nextTotalPaid);
      tx.update(ticketRef, {
        depositPaid: nextDeposit,
        totalPaid: nextTotalPaid,
        balanceDue: nextBalance,
        updatedAt: now,
      });
    }
  });

  return payment;
}

/**
 * Updates repair job details, service lines, status, estimate approval, technician,
 * warranty, or unlocks a collected job (with strict RBAC checks).
 */
export async function updateTerminalRepairJob(
  shopId: string,
  ticketId: string,
  user: AuditUser,
  updates: {
    status?: RepairStatus;
    statusReason?: string;
    customerId?: string;
    customerName?: string;
    customerPhone?: string;
    customerEmail?: string;
    brand?: string;
    model?: string;
    color?: string;
    imei1?: string;
    serialNumber?: string;
    passcodeMasked?: string;
    reportedFaults?: string[];
    intakeNotes?: string;
    diagnosisNotes?: string;
    accessories?: DeviceAccessories;
    serviceLines?: RepairServiceLine[];
    estimateApproved?: boolean;
    expectedPartsDate?: string;
    estimatedCompletionDate?: string;
    assignedTechnicianId?: string;
    assignedTechnicianName?: string;
    warrantyPeriodDays?: number;
    diagnosisFee?: number;
    reopenLocked?: boolean;
    activePartsTotal?: number;
  }
): Promise<void> {
  const normShop = normalizeShopId(shopId);
  const ticketRef = doc(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId);
  const snap = await getDoc(ticketRef);
  if (!snap.exists()) throw new Error("Repair job not found.");
  const current = snap.data() as RepairTicket;

  const isManager = isRepairManagerRole(user.role);

  if (current.isLocked && !updates.reopenLocked && !isManager) {
    throw new Error("This collected repair job is locked. Only a manager can edit or reopen it.");
  }
  if (updates.reopenLocked && !isManager) {
    throw new Error("Only managers or administrators can reopen a collected repair job.");
  }
  if (updates.status === "cancelled" && !isManager) {
    throw new Error("Only managers or administrators can cancel repair jobs.");
  }
  if (updates.serviceLines !== undefined && !isManager) {
    // Check if any existing line price was modified
    const prevMap = new Map((current.serviceLines || []).map((s) => [s.id, s.unitPrice]));
    const changedExistingPrice = updates.serviceLines.some(
      (s) => prevMap.has(s.id) && prevMap.get(s.id) !== s.unitPrice
    );
    if (changedExistingPrice) {
      throw new Error("Only managers or administrators can change repair service prices.");
    }
  }

  const now = Date.now();
  const patch: Record<string, unknown> = { updatedAt: now };

  if (updates.reopenLocked) {
    patch.isLocked = false;
    patch.status = updates.status || "ready_for_collection";
  } else if (updates.status && updates.status !== current.status) {
    patch.status = updates.status;
    if (updates.status === "ready_for_collection" && !current.readyAt) {
      patch.readyAt = now;
    }
    if (updates.status === "collected") {
      patch.closedAt = now;
    }
  }

  if (updates.customerId !== undefined) patch.customerId = updates.customerId;
  if (updates.customerName !== undefined) patch.customerName = updates.customerName.trim();
  if (updates.customerPhone !== undefined) patch.customerPhone = updates.customerPhone.trim();
  if (updates.customerEmail !== undefined) patch.customerEmail = updates.customerEmail.trim();
  if (updates.brand !== undefined) patch.brand = updates.brand.trim();
  if (updates.model !== undefined) patch.model = updates.model.trim();
  if (updates.color !== undefined) patch.color = updates.color.trim();
  if (updates.imei1 !== undefined) patch.imei1 = updates.imei1.trim();
  if (updates.serialNumber !== undefined) patch.serialNumber = updates.serialNumber.trim();
  if (updates.passcodeMasked !== undefined) {
    patch.passcodeMasked = updates.passcodeMasked.trim();
    patch.passcodeProtected = Boolean(updates.passcodeMasked.trim());
  }
  if (updates.reportedFaults !== undefined) patch.reportedFaults = updates.reportedFaults;
  if (updates.intakeNotes !== undefined) patch.intakeNotes = updates.intakeNotes;
  if (updates.diagnosisNotes !== undefined) patch.diagnosisNotes = updates.diagnosisNotes;
  if (updates.accessories !== undefined) patch.accessories = updates.accessories;
  if (updates.expectedPartsDate !== undefined) patch.expectedPartsDate = updates.expectedPartsDate;
  if (updates.estimatedCompletionDate !== undefined)
    patch.estimatedCompletionDate = updates.estimatedCompletionDate;
  if (updates.assignedTechnicianId !== undefined)
    patch.assignedTechnicianId = updates.assignedTechnicianId;
  if (updates.assignedTechnicianName !== undefined)
    patch.assignedTechnicianName = updates.assignedTechnicianName;
  if (updates.diagnosisFee !== undefined)
    patch.diagnosisFee = Math.max(0, Number(updates.diagnosisFee) || 0);

  if (updates.estimateApproved !== undefined) {
    patch.estimateApproved = updates.estimateApproved;
    patch.estimateApprovedAt = updates.estimateApproved ? now : null;
  }

  if (updates.warrantyPeriodDays !== undefined) {
    const days = Math.max(0, Math.floor(Number(updates.warrantyPeriodDays) || 0));
    patch.warrantyPeriodDays = days;
    patch.warrantyExpiryDate =
      days > 0 ? new Date(now + days * 86_400_000).toISOString().slice(0, 10) : "";
  }

  if (updates.serviceLines !== undefined) {
    const cleanedLines = updates.serviceLines.map((sl) => {
      const cleanPartsCost = Math.max(0, Number(sl.partsCost) || 0);
      return {
        ...sl,
        unitPrice: current.isWarrantyRework ? 0 : Math.max(0, Number(sl.unitPrice) || 0),
        ...(cleanPartsCost > 0 ? { partsCost: Math.round(cleanPartsCost * 100) / 100 } : { partsCost: 0 }),
        quantity: Math.max(1, Number(sl.quantity) || 1),
      };
    });
    patch.serviceLines = cleanedLines;

    let partsTotal = updates.activePartsTotal;
    let activePartsCost = 0;
    if (partsTotal === undefined || !current.reservedPartsSummary) {
      const pSnap = await getDocs(
        collection(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId, "parts_usage")
      );
      const activeParts = pSnap.docs
        .map((d) => d.data() as RepairPartUsage)
        .filter((p) => p.status === "reserved" || p.status === "consumed");
      if (partsTotal === undefined) {
        partsTotal = activeParts.reduce((sum, p) => sum + p.unitSellingPrice * p.quantity, 0);
      }
      activePartsCost = activeParts.reduce(
        (sum, p) => sum + Math.max(0, Number(p.unitCost) || 0) * Math.max(1, Number(p.quantity) || 1),
        0
      );
    } else {
      activePartsCost = (current.reservedPartsSummary || [])
        .filter((p) => p.status === "reserved" || p.status === "consumed")
        .reduce(
          (sum, p) => sum + Math.max(0, Number(p.unitCost) || 0) * Math.max(1, Number(p.quantity) || 1),
          0
        );
    }
    const svcTotal = cleanedLines.reduce(
      (sum, sl) => sum + (sl.isWarrantyZero ? 0 : sl.unitPrice * sl.quantity),
      0
    );
    const svcPartsCost = cleanedLines.reduce(
      (sum, sl) => sum + Math.max(0, Number(sl.partsCost) || 0) * sl.quantity,
      0
    );
    const nextEst = current.isWarrantyRework ? 0 : svcTotal + partsTotal;
    patch.estimatedCost = nextEst;
    patch.balanceDue = Math.max(0, nextEst - (current.totalPaid || 0));
    patch.internalPartsCost = Math.round((activePartsCost + svcPartsCost) * 100) / 100;
  }

  await updateDoc(ticketRef, patch);

  // Append status transition to timestamped status_history
  const nextStatus = patch.status as RepairStatus | undefined;
  if (nextStatus && nextStatus !== current.status) {
    const histId = `hist_${now}_${Math.random().toString(36).substring(2, 6)}`;
    const histEvent: RepairStatusEvent = {
      id: histId,
      ticketId,
      shopId: normShop,
      fromStatus: current.status,
      toStatus: nextStatus,
      reason:
        updates.statusReason ||
        (updates.reopenLocked
          ? "Job reopened by manager"
          : `Status changed to ${nextStatus.replace(/_/g, " ")}`),
      performedBy: {
        userId: user.userId,
        username: user.username,
        role: user.role,
        displayName: user.displayName || user.username,
      },
      timestamp: now,
    };
    await setDoc(
      doc(db, SHOPS_COLLECTION, normShop, REPAIRS_COLLECTION, ticketId, "status_history", histId),
      { ...histEvent, branchId: current.branchId || "main", createdAt: now, updatedAt: now }
    );
  }
}
