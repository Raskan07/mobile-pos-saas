"use client";

/**
 * components/repair/TerminalRepairWorkspace.tsx
 *
 * Full-Width Spreadsheet-Style Repair Jobs Table inside the Skyfox POS Terminal.
 *
 * Design & Functional Architecture:
 * - Fonts: Inter for UI text, JetBrains Mono for job numbers, phone numbers, and LKR prices.
 * - Layout: One full-width sticky-header Excel-style table (13 columns, horizontal scroll on small viewports).
 * - Editing: No inline cell inputs. Every editable cell is a real button (>= 44px tall) that opens
 *   a centered accessible pop-up modal with Cancel and Save buttons.
 * - Row States: Dark green + green left stripe + Done pill; dark yellow + yellow left stripe + Pending pill;
 *   dark red + red left stripe + Overdue pill. Legend shown above the table.
 * - Actions column: Done / Reopen button + Three-dot menu (Take advance payment, Take cash payment,
 *   Print receipt, Notify customer, and Add to POS bill).
 * - Top sub-tabs preserve Repair Jobs, Repair & Service Billing, and Repair Parts Stock (cost & quantity).
 * - Strictly zero mock data, zero emojis, zero gradients, >= 4.5:1 text contrast.
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Wrench,
  Search,
  Plus,
  Package,
  Trash2,
  Printer,
  MessageCircle,
  ShoppingCart,
  Lock,
  Camera,
  X,
  Banknote,
  MoreVertical,
  Check,
  RotateCcw,
  UserPlus,
  AlertTriangle,
  Pencil,
} from "lucide-react";
import type { Product } from "@/app/shop/dashboard/posData";
import type { ServiceCatalogueItem } from "@/lib/types/serviceCatalogue";
import {
  subscribeToRepairPartsStock,
  type RepairPartStockItem,
} from "@/lib/services/repairPartsStockService";
import RepairPartsStockTab from "./RepairPartsStockTab";
import type {
  RepairAttachment,
  RepairPartUsage,
  RepairPayment,
  RepairServiceLine,
  RepairStatus,
  RepairStatusEvent,
  RepairTicket,
} from "@/lib/types/repair";
import type { ShopUser } from "@/lib/types/user";
import { subscribeToUsersByShop } from "@/lib/services/userService";
import { getRepairTicketDetails } from "@/lib/services/repairService";
import {
  subscribeToBranchRepairJobs,
  createTerminalRepairJob,
  updateTerminalRepairJob,
  reservePartForRepairJob,
  releaseReservedPartFromRepairJob,
  recordRepairAdvancePayment,
  addRepairAttachment,
  getRepairAttachments,
  evaluateRepairJobAlerts,
  getRepairRowState,
  formatLkr,
  isRepairManagerRole,
} from "@/lib/services/repairReservationService";
import { sendShopNotification } from "@/lib/services/notificationService";
import { getSellableStock } from "@/lib/stock/oversellPolicy";
import { enqueueOfflineAction } from "@/lib/services/offlineSyncQueue";
import CustomerPickerModal, {
  type SelectedCustomerSummary,
} from "@/app/shop/customers/CustomerPickerModal";
import { RepairReceiptModal } from "./RepairReceiptModal";

export interface AddRepairJobToBillPayload {
  job: RepairTicket;
  serviceLines: RepairServiceLine[];
  reservedParts: RepairPartUsage[];
  diagnosisFeeLine?: { name: string; amount: number };
}

interface TerminalRepairWorkspaceProps {
  shopId: string;
  shopName: string;
  branchId: string;
  branchName: string;
  user: {
    uid: string;
    username: string;
    displayName?: string;
    role: string;
  };
  currency: string;
  products: Product[];
  services: ServiceCatalogueItem[];
  isOnline: boolean;
  allowNegativeStock: boolean;
  billedJobIdsInCurrentCart: string[];
  onProductsStockRefresh: () => void;
  onAddJobToBill: (payload: AddRepairJobToBillPayload) => void;
  onToast: (message: string) => void;
}

type TableFilterChip = "all" | "undone" | "pending" | "overdue" | "done";

type CellModalKind =
  | "customer"
  | "device"
  | "condition"
  | "warranty"
  | "technician"
  | "status"
  | "labour"
  | "parts"
  | "due_date"
  | "advance_payment"
  | "cash_payment"
  | "notify";

interface ActiveCellModal {
  jobId: string;
  kind: CellModalKind;
}

const WORKFLOW_STATUS_OPTIONS: { value: RepairStatus; label: string }[] = [
  { value: "received", label: "Received" },
  { value: "diagnosing", label: "Diagnosing" },
  { value: "awaiting_approval", label: "Waiting for Approval" },
  { value: "awaiting_parts", label: "Waiting for Parts" },
  { value: "in_repair", label: "In Repair" },
  { value: "ready_for_collection", label: "Ready" },
  { value: "collected", label: "Collected" },
  { value: "cancelled", label: "Cancelled" },
];

function formatWorkflowLabel(status: RepairStatus): string {
  switch (status) {
    case "pending":
    case "received":
      return "Received";
    case "warranty_rework":
      return "Warranty Return";
    case "diagnosing":
      return "Diagnosing";
    case "awaiting_approval":
      return "Waiting for Approval";
    case "awaiting_parts":
      return "Waiting for Parts";
    case "in_repair":
    case "quality_check":
      return "In Repair";
    case "ready_for_collection":
      return "Ready";
    case "collected":
    case "delivered":
      return "Collected";
    case "customer_declined":
      return "Declined";
    case "cancelled":
    case "irreparable":
      return "Cancelled";
    default:
      return status;
  }
}

const INTER_FONT_STYLE: React.CSSProperties = {
  fontFamily: "var(--font-inter), Inter, -apple-system, BlinkMacSystemFont, sans-serif",
};

const MONO_FONT_STYLE: React.CSSProperties = {
  fontFamily: "var(--font-jetbrains-mono), 'JetBrains Mono', ui-monospace, monospace",
};

export default function TerminalRepairWorkspace({
  shopId,
  shopName,
  branchId,
  branchName,
  user,
  currency,
  products,
  services,
  isOnline,
  allowNegativeStock,
  billedJobIdsInCurrentCart,
  onProductsStockRefresh,
  onAddJobToBill,
  onToast,
}: TerminalRepairWorkspaceProps) {
  const isManager = isRepairManagerRole(user.role);
  const auditUser = useMemo(
    () => ({
      userId: user.uid,
      username: user.username,
      role: user.role,
      displayName: user.displayName || user.username,
    }),
    [user]
  );

  // Top workspace sub-tabs: Repair Jobs | Repair Parts Stock
  const [workspaceTab, setWorkspaceTab] = useState<"jobs" | "parts">("jobs");

  // Live Repair Parts Stock stored under Repair (`shops/{shopId}/repair_parts`)
  const [repairParts, setRepairParts] = useState<RepairPartStockItem[]>([]);
  const [loadingRepairParts, setLoadingRepairParts] = useState(true);

  // Live Repair Jobs list
  const [jobs, setJobs] = useState<RepairTicket[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<TableFilterChip>("all");

  // Staff list for technician modal
  const [staffList, setStaffList] = useState<ShopUser[]>([]);

  // Per-job cached parts for legacy tickets lacking `reservedPartsSummary`
  const [partsByJobId, setPartsByJobId] = useState<Record<string, RepairPartUsage[]>>({});
  const fetchedLegacyPartsRef = useRef<Set<string>>(new Set());

  // Currently open cell edit modal & loaded subcollections for that job
  const [activeModal, setActiveModal] = useState<ActiveCellModal | null>(null);
  const [modalPartsUsage, setModalPartsUsage] = useState<RepairPartUsage[]>([]);
  const [modalPayments, setModalPayments] = useState<RepairPayment[]>([]);
  const [modalStatusHistory, setModalStatusHistory] = useState<RepairStatusEvent[]>([]);
  const [modalAttachments, setModalAttachments] = useState<RepairAttachment[]>([]);
  const [loadingModalDetails, setLoadingModalDetails] = useState(false);
  const [modalSaving, setModalSaving] = useState(false);

  // Open row three-dot dropdown menu
  const [openMenuJobId, setOpenMenuJobId] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // Receipt modal & Customer Picker modal & New Repair Job modal
  const [receiptJob, setReceiptJob] = useState<RepairTicket | null>(null);
  const [customerPickerTarget, setCustomerPickerTarget] = useState<
    "new_job" | "edit_customer_modal" | null
  >(null);
  const [isNewJobOpen, setIsNewJobOpen] = useState(false);

  // ── Cell-Modal Draft States ────────────────────────────────────────────────
  // Customer modal
  const [editCustId, setEditCustId] = useState<string | undefined>(undefined);
  const [editCustName, setEditCustName] = useState("");
  const [editCustPhone, setEditCustPhone] = useState("");
  const [editCustEmail, setEditCustEmail] = useState("");

  // Device modal
  const [editBrand, setEditBrand] = useState("");
  const [editModel, setEditModel] = useState("");
  const [editColor, setEditColor] = useState("");
  const [editImei, setEditImei] = useState("");
  const [editPasscode, setEditPasscode] = useState("");

  // Condition modal
  const [editFaultsText, setEditFaultsText] = useState("");
  const [editConditionNotes, setEditConditionNotes] = useState("");
  const [editDiagnosisNotes, setEditDiagnosisNotes] = useState("");
  const [editAccessories, setEditAccessories] = useState({
    simCard: false,
    protectiveCase: false,
    chargerAdapter: false,
    chargingCable: false,
  });

  // Warranty modal
  const [editWarrantyDays, setEditWarrantyDays] = useState("0");

  // Technician modal
  const [editTechId, setEditTechId] = useState("");

  // Workflow Status modal
  const [editStatus, setEditStatus] = useState<RepairStatus>("received");
  const [editExpectedPartsDate, setEditExpectedPartsDate] = useState("");
  const [editStatusReason, setEditStatusReason] = useState("");

  // Labour & Service Lines modal
  const [editServiceLines, setEditServiceLines] = useState<RepairServiceLine[]>([]);
  const [editEstimateApproved, setEditEstimateApproved] = useState(false);
  const [newSvcName, setNewSvcName] = useState("");
  const [newSvcPrice, setNewSvcPrice] = useState("");
  const [newSvcPartsCost, setNewSvcPartsCost] = useState("");
  const [newSvcTaxable, setNewSvcTaxable] = useState(true);

  // Parts Used modal
  const [partSearch, setPartSearch] = useState("");
  const [partQty, setPartQty] = useState("1");
  const [managerStockOverride, setManagerStockOverride] = useState(false);
  const [partBusy, setPartBusy] = useState(false);
  const [partError, setPartError] = useState<string | null>(null);

  // Due Date modal
  const [editDueDate, setEditDueDate] = useState("");

  // Advance Payment & Cash Payment modal
  const [paymentAmountInput, setPaymentAmountInput] = useState("");
  const [paymentMethodInput, setPaymentMethodInput] = useState<
    "cash" | "card" | "bank_transfer" | "qr"
  >("cash");
  const [paymentNoteInput, setPaymentNoteInput] = useState("");

  // Notify Customer modal
  const [notifyMessage, setNotifyMessage] = useState("");

  // New Repair Job Modal Form state
  const [newCustomer, setNewCustomer] = useState<SelectedCustomerSummary | null>(null);
  const [newCustomerName, setNewCustomerName] = useState("");
  const [newCustomerPhone, setNewCustomerPhone] = useState("");
  const [newBrand, setNewBrand] = useState("");
  const [newModel, setNewModel] = useState("");
  const [newColor, setNewColor] = useState("");
  const [newImei, setNewImei] = useState("");
  const [newPasscode, setNewPasscode] = useState("");
  const [newFaultsText, setNewFaultsText] = useState("");
  const [newConditionNotes, setNewConditionNotes] = useState("");
  const [newAccessories, setNewAccessories] = useState({
    simCard: false,
    protectiveCase: false,
    chargerAdapter: false,
    chargingCable: false,
  });
  const [newPhotoUrls, setNewPhotoUrls] = useState<string[]>([]);
  const [newTechId, setNewTechId] = useState("");
  const [newEstDate, setNewEstDate] = useState("");
  const [newWarrantyDays, setNewWarrantyDays] = useState("30");
  const [newDeposit, setNewDeposit] = useState("");
  const [newDepositMethod, setNewDepositMethod] = useState<
    "cash" | "card" | "bank_transfer" | "qr"
  >("cash");
  const [newIsWarrantyReturn, setNewIsWarrantyReturn] = useState(false);
  const [newLinkedPrevJobId, setNewLinkedPrevJobId] = useState("");
  const [creatingJob, setCreatingJob] = useState(false);

  // ── Live Subscriptions ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!shopId) return;
    setLoadingJobs(true);
    const unsub = subscribeToBranchRepairJobs(shopId, branchId, (list) => {
      setJobs(list);
      setLoadingJobs(false);
    });
    return () => unsub();
  }, [shopId, branchId]);

  useEffect(() => {
    if (!shopId) return;
    const unsub = subscribeToUsersByShop(
      shopId,
      (list) => setStaffList(list.filter((u) => u.status !== "suspended")),
      () => setStaffList([])
    );
    return () => unsub();
  }, [shopId]);

  useEffect(() => {
    if (!shopId) return;
    setLoadingRepairParts(true);
    const unsub = subscribeToRepairPartsStock(
      shopId,
      branchId,
      (list) => {
        setRepairParts(list);
        setLoadingRepairParts(false);
      },
      () => setLoadingRepairParts(false)
    );
    return () => unsub();
  }, [shopId, branchId]);

  // Lazily hydrate parts_usage for any legacy tickets that don't yet store reservedPartsSummary
  useEffect(() => {
    if (!shopId || jobs.length === 0) return;
    const missing = jobs.filter(
      (j) =>
        j.reservedPartsSummary === undefined && !fetchedLegacyPartsRef.current.has(j.id)
    );
    if (missing.length === 0) return;

    missing.forEach((j) => fetchedLegacyPartsRef.current.add(j.id));

    void Promise.all(
      missing.slice(0, 30).map(async (j) => {
        try {
          const bundle = await getRepairTicketDetails(shopId, j.id);
          const active = (bundle?.partsUsage || []).filter(
            (p) => p.status === "reserved" || p.status === "consumed"
          );
          return [j.id, active] as const;
        } catch {
          return [j.id, [] as RepairPartUsage[]] as const;
        }
      })
    ).then((entries) => {
      setPartsByJobId((prev) => {
        const next = { ...prev };
        for (const [id, list] of entries) {
          next[id] = list;
        }
        return next;
      });
    });
  }, [shopId, jobs]);

  // Close open three-dot menu on outside click or Escape; close active modal on Escape
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (customerPickerTarget) {
          setCustomerPickerTarget(null);
        } else if (openMenuJobId) {
          setOpenMenuJobId(null);
        } else if (activeModal) {
          setActiveModal(null);
        } else if (isNewJobOpen) {
          setIsNewJobOpen(false);
        }
      }
    };
    const handleClickOutside = (e: MouseEvent) => {
      if (
        openMenuJobId &&
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenuJobId(null);
      }
    };
    window.addEventListener("keydown", handleKey);
    window.addEventListener("mousedown", handleClickOutside);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("mousedown", handleClickOutside);
    };
  }, [activeModal, openMenuJobId, isNewJobOpen, customerPickerTarget]);

  const activeModalJob = useMemo(
    () => (activeModal ? jobs.find((j) => j.id === activeModal.jobId) || null : null),
    [activeModal, jobs]
  );

  // Load subcollections when opening Status, Parts, Condition, or Payment modals
  const reloadModalDetails = async (ticketId: string) => {
    setLoadingModalDetails(true);
    try {
      const [bundle, atts] = await Promise.all([
        getRepairTicketDetails(shopId, ticketId),
        getRepairAttachments(shopId, ticketId),
      ]);
      const parts = bundle?.partsUsage || [];
      setModalPartsUsage(parts);
      setPartsByJobId((prev) => ({
        ...prev,
        [ticketId]: parts.filter((p) => p.status === "reserved" || p.status === "consumed"),
      }));
      setModalPayments(bundle?.payments || []);
      setModalStatusHistory(bundle?.statusHistory || []);
      setModalAttachments(atts);
    } catch {
      // ignore
    } finally {
      setLoadingModalDetails(false);
    }
  };

  // Helper to get live parts list for a row
  const getPartsForRow = (job: RepairTicket) => {
    if (job.reservedPartsSummary && job.reservedPartsSummary.length > 0) {
      return job.reservedPartsSummary;
    }
    const cached = partsByJobId[job.id];
    if (cached && cached.length > 0) {
      return cached.map((p) => ({
        id: p.id,
        productId: p.productId,
        productName: p.productName,
        sku: p.sku || "",
        quantity: p.quantity,
        unitCost: p.unitCost || 0,
        unitSellingPrice: p.unitSellingPrice || 0,
        status: (p.status === "consumed" ? "consumed" : "reserved") as "reserved" | "consumed",
      }));
    }
    return [];
  };

  // ── Filter Counts & Filtered Rows ──────────────────────────────────────────
  const counts = useMemo(() => {
    let done = 0;
    let overdue = 0;
    let pending = 0;

    for (const j of jobs) {
      const state = getRepairRowState(j);
      if (state === "done") done += 1;
      else if (state === "overdue") overdue += 1;
      else pending += 1;
    }

    return {
      all: jobs.length,
      undone: pending + overdue,
      pending,
      overdue,
      done,
    };
  }, [jobs]);

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return jobs.filter((j) => {
      const state = getRepairRowState(j);
      if (activeFilter === "undone" && state === "done") return false;
      if (activeFilter === "done" && state !== "done") return false;
      if (activeFilter === "overdue" && state !== "overdue") return false;
      if (activeFilter === "pending" && state !== "pending") return false;

      if (!q) return true;
      return (
        j.ticketNumber.toLowerCase().includes(q) ||
        j.customerName.toLowerCase().includes(q) ||
        (j.customerPhone && j.customerPhone.toLowerCase().includes(q)) ||
        (j.imei1 && j.imei1.toLowerCase().includes(q)) ||
        (j.serialNumber && j.serialNumber.toLowerCase().includes(q)) ||
        `${j.brand} ${j.model}`.toLowerCase().includes(q)
      );
    });
  }, [jobs, activeFilter, searchQuery]);

  // Candidate parts for the Parts Used modal (Repair Parts Stock first, then branch Products)
  const candidatePartsForModal = useMemo(() => {
    const repairStockCandidates: (Product & { isRepairPartStock?: boolean })[] = repairParts.map(
      (rp) => ({
        id: rp.id,
        name: rp.name,
        specs: [rp.compatibleModel, rp.category].filter(Boolean).join(" / "),
        price: rp.sellingPrice,
        category: rp.category,
        categoryName: rp.category,
        barcode: rp.sku,
        sku: rp.sku,
        costPrice: rp.costPrice,
        stock: rp.stockQuantity,
        reservedStock: rp.reservedQuantity,
        unit: "pcs",
        isRepairPartStock: true,
      })
    );
    const merged: (Product & { isRepairPartStock?: boolean })[] = [
      ...repairStockCandidates,
      ...products,
    ];
    const q = partSearch.trim().toLowerCase();
    if (!q) return merged.slice(0, 10);
    return merged
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.sku && p.sku.toLowerCase().includes(q)) ||
          (p.barcode && p.barcode.toLowerCase().includes(q)) ||
          (p.specs && p.specs.toLowerCase().includes(q))
      )
      .slice(0, 12);
  }, [repairParts, products, partSearch]);

  // ── Open Cell Modal Helper ─────────────────────────────────────────────────
  const openCellModal = (job: RepairTicket, kind: CellModalKind) => {
    setOpenMenuJobId(null);
    setPartError(null);

    if (kind === "customer") {
      setEditCustId(job.customerId);
      setEditCustName(job.customerName || "");
      setEditCustPhone(job.customerPhone || "");
      setEditCustEmail(job.customerEmail || "");
    } else if (kind === "device") {
      setEditBrand(job.brand || "");
      setEditModel(job.model || "");
      setEditColor(job.color || "");
      setEditImei(job.imei1 || job.serialNumber || "");
      setEditPasscode(job.passcodeMasked || "");
    } else if (kind === "condition") {
      setEditFaultsText((job.reportedFaults || []).join(", "));
      setEditConditionNotes(job.intakeNotes || "");
      setEditDiagnosisNotes(job.diagnosisNotes || "");
      setEditAccessories({
        simCard: Boolean(job.accessories?.simCard),
        protectiveCase: Boolean(job.accessories?.protectiveCase),
        chargerAdapter: Boolean(job.accessories?.chargerAdapter),
        chargingCable: Boolean(job.accessories?.chargingCable),
      });
      void reloadModalDetails(job.id);
    } else if (kind === "warranty") {
      setEditWarrantyDays(String(job.warrantyPeriodDays ?? 0));
    } else if (kind === "technician") {
      setEditTechId(job.assignedTechnicianId || "");
    } else if (kind === "status") {
      setEditStatus(job.status);
      setEditExpectedPartsDate(job.expectedPartsDate || "");
      setEditStatusReason("");
      void reloadModalDetails(job.id);
    } else if (kind === "labour") {
      setEditServiceLines((job.serviceLines || []).map((s) => ({ ...s })));
      setEditEstimateApproved(Boolean(job.estimateApproved));
      setNewSvcName("");
      setNewSvcPrice("");
      setNewSvcPartsCost("");
      setNewSvcTaxable(true);
    } else if (kind === "parts") {
      setPartSearch("");
      setPartQty("1");
      setManagerStockOverride(false);
      void reloadModalDetails(job.id);
    } else if (kind === "due_date") {
      setEditDueDate(job.estimatedCompletionDate || "");
    } else if (kind === "advance_payment") {
      setPaymentAmountInput("");
      setPaymentMethodInput("cash");
      setPaymentNoteInput("");
      void reloadModalDetails(job.id);
    } else if (kind === "cash_payment") {
      const remaining = Math.max(0, (job.estimatedCost || 0) - (job.totalPaid || 0));
      setPaymentAmountInput(remaining > 0 ? String(remaining) : "");
      setPaymentMethodInput("cash");
      setPaymentNoteInput("");
      void reloadModalDetails(job.id);
    } else if (kind === "notify") {
      setNotifyMessage(
        `Hello ${job.customerName}, update on your repair ${job.ticketNumber} (${job.brand} ${
          job.model
        }): Status is ${formatWorkflowLabel(job.status)}. Estimated total: ${formatLkr(
          job.estimatedCost || 0,
          currency
        )}. - ${shopName}`
      );
    }

    setActiveModal({ jobId: job.id, kind });
  };

  // ── Row Done / Reopen Toggle ───────────────────────────────────────────────
  const handleToggleDone = async (job: RepairTicket) => {
    const state = getRepairRowState(job);
    const markingDone = state !== "done";

    if (!markingDone && job.isLocked && !isManager) {
      onToast("This repair job is locked after collection. Only a manager can reopen it.");
      return;
    }

    const targetStatus: RepairStatus = markingDone ? "ready_for_collection" : "in_repair";
    const reason = markingDone
      ? "Marked Done from Repair Jobs table"
      : "Reopened from Repair Jobs table";

    if (!isOnline) {
      enqueueOfflineAction({
        shopId,
        branchId,
        type: "REPAIR_STATUS_UPDATE",
        label: `${job.ticketNumber} -> ${targetStatus}`,
        payload: { ticketId: job.id, status: targetStatus, reason },
      });
      onToast(`Offline: queued ${markingDone ? "Done" : "Reopen"} for ${job.ticketNumber}.`);
      return;
    }

    try {
      await updateTerminalRepairJob(shopId, job.id, auditUser, {
        status: targetStatus,
        statusReason: reason,
        reopenLocked: !markingDone && Boolean(job.isLocked),
      });
      onToast(
        markingDone
          ? `${job.ticketNumber} marked Done.`
          : `${job.ticketNumber} reopened to In Repair.`
      );
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to update job state.");
    }
  };

  // ── Send Job to Unified POS Bill ───────────────────────────────────────────
  const handleSendJobToPosBill = async (job: RepairTicket) => {
    setOpenMenuJobId(null);
    if (job.finalSaleId) {
      onToast(`${job.ticketNumber} has already been billed on ${job.finalInvoiceNumber || "a sale"}.`);
      return;
    }
    if (billedJobIdsInCurrentCart.includes(job.id)) {
      onToast(`${job.ticketNumber} is already in the Current Bill.`);
      return;
    }
    try {
      const bundle = await getRepairTicketDetails(shopId, job.id);
      const reservedParts = (bundle?.partsUsage || []).filter((p) => p.status === "reserved");
      onAddJobToBill({
        job,
        serviceLines: job.serviceLines || [],
        reservedParts,
      });
      setActiveModal(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to load job details for billing.");
    }
  };

  // ── Photo Upload Helper ────────────────────────────────────────────────────
  const handlePhotoFileSelect = (
    e: React.ChangeEvent<HTMLInputElement>,
    target: "new_job" | "condition_modal"
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 1.5 * 1024 * 1024) {
      onToast("Please choose an image smaller than 1.5 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || "");
      if (!dataUrl) return;
      if (target === "new_job") {
        setNewPhotoUrls((prev) => [...prev, dataUrl]);
      } else if (activeModalJob) {
        try {
          const att = await addRepairAttachment(shopId, branchId, activeModalJob.id, auditUser, {
            url: dataUrl,
            label: file.name,
          });
          setModalAttachments((prev) => [att, ...prev]);
          onToast("Condition photo uploaded.");
        } catch (err: unknown) {
          onToast(err instanceof Error ? err.message : "Failed to upload photo.");
        }
      }
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  // ── Reserve / Release Parts inside Parts Modal ─────────────────────────────
  const handleReservePart = async (prod: Product) => {
    if (!activeModalJob) return;
    const qty = Math.max(1, Math.floor(Number(partQty) || 1));
    const sellable = getSellableStock(prod.stock, prod.reservedStock);

    if (!allowNegativeStock && !(managerStockOverride && isManager) && sellable < qty) {
      const msg =
        sellable <= 0
          ? `${prod.name} has 0 available stock and cannot be added to this repair job.`
          : `Only ${sellable} unit(s) of ${prod.name} available to reserve.`;
      setPartError(msg);
      onToast(msg);
      return;
    }

    setPartError(null);
    setPartBusy(true);
    try {
      const apiRes = await fetch("/api/repairs/parts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopId,
          branchId,
          ticketId: activeModalJob.id,
          productId: prod.id,
          productName: prod.name,
          sku: prod.sku || prod.barcode || "",
          quantity: qty,
          unitCost: prod.costPrice || 0,
          unitSellingPrice: prod.price,
          allowManagerOverride: managerStockOverride && isManager,
        }),
      }).catch(() => null);

      if (apiRes && !apiRes.ok) {
        const j = (await apiRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error || "Failed to reserve part.");
      }
      if (!apiRes) {
        await reservePartForRepairJob(
          shopId,
          branchId,
          activeModalJob.id,
          auditUser,
          {
            productId: prod.id,
            productName: prod.name,
            sku: prod.sku || prod.barcode || "",
            quantity: qty,
            unitCost: prod.costPrice || 0,
            unitSellingPrice: prod.price,
          },
          { allowManagerOverride: managerStockOverride && isManager }
        );
      }

      setPartSearch("");
      setPartQty("1");
      await reloadModalDetails(activeModalJob.id);
      onProductsStockRefresh();
      onToast(`Reserved ${qty} x ${prod.name} for ${activeModalJob.ticketNumber}.`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to reserve part.";
      setPartError(msg);
      onToast(msg);
    } finally {
      setPartBusy(false);
    }
  };

  const handleReleasePart = async (part: RepairPartUsage) => {
    if (!activeModalJob) return;
    setPartBusy(true);
    try {
      const apiRes = await fetch("/api/repairs/parts", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopId,
          branchId,
          ticketId: activeModalJob.id,
          partUsageId: part.id,
        }),
      }).catch(() => null);

      if (apiRes && !apiRes.ok) {
        const j = (await apiRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error || "Failed to release part.");
      }
      if (!apiRes) {
        await releaseReservedPartFromRepairJob(
          shopId,
          branchId,
          activeModalJob.id,
          part.id,
          auditUser
        );
      }

      await reloadModalDetails(activeModalJob.id);
      onProductsStockRefresh();
      onToast(`Released ${part.quantity} x ${part.productName} back to stock.`);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to release part.");
    } finally {
      setPartBusy(false);
    }
  };

  // ── Save Cell Modal Handlers ───────────────────────────────────────────────
  const handleSaveCustomerModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeModalJob || !editCustName.trim()) return;
    setModalSaving(true);
    try {
      await updateTerminalRepairJob(shopId, activeModalJob.id, auditUser, {
        ...(editCustId ? { customerId: editCustId } : {}),
        customerName: editCustName.trim(),
        customerPhone: editCustPhone.trim(),
        customerEmail: editCustEmail.trim(),
      });
      onToast(`Updated customer on ${activeModalJob.ticketNumber}.`);
      setActiveModal(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to save customer.");
    } finally {
      setModalSaving(false);
    }
  };

  const handleSaveDeviceModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeModalJob || !editModel.trim()) return;
    setModalSaving(true);
    try {
      await updateTerminalRepairJob(shopId, activeModalJob.id, auditUser, {
        brand: editBrand.trim() || "Mobile",
        model: editModel.trim(),
        color: editColor.trim(),
        imei1: editImei.trim(),
        passcodeMasked: editPasscode.trim(),
      });
      onToast(`Updated device details on ${activeModalJob.ticketNumber}.`);
      setActiveModal(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to save device details.");
    } finally {
      setModalSaving(false);
    }
  };

  const handleSaveConditionModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeModalJob) return;
    const faults = editFaultsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    setModalSaving(true);
    try {
      await updateTerminalRepairJob(shopId, activeModalJob.id, auditUser, {
        reportedFaults: faults.length > 0 ? faults : activeModalJob.reportedFaults,
        intakeNotes: editConditionNotes.trim(),
        diagnosisNotes: editDiagnosisNotes.trim(),
        accessories: {
          simCard: editAccessories.simCard,
          simTray: Boolean(activeModalJob.accessories?.simTray),
          sdCard: Boolean(activeModalJob.accessories?.sdCard),
          protectiveCase: editAccessories.protectiveCase,
          chargerAdapter: editAccessories.chargerAdapter,
          chargingCable: editAccessories.chargingCable,
          originalBox: Boolean(activeModalJob.accessories?.originalBox),
          ...(activeModalJob.accessories?.otherItems
            ? { otherItems: activeModalJob.accessories.otherItems }
            : {}),
        },
      });
      onToast(`Updated condition notes on ${activeModalJob.ticketNumber}.`);
      setActiveModal(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to save condition details.");
    } finally {
      setModalSaving(false);
    }
  };

  const handleSaveWarrantyModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeModalJob) return;
    setModalSaving(true);
    try {
      await updateTerminalRepairJob(shopId, activeModalJob.id, auditUser, {
        warrantyPeriodDays: Math.max(0, Math.floor(Number(editWarrantyDays) || 0)),
      });
      onToast(`Updated warranty on ${activeModalJob.ticketNumber}.`);
      setActiveModal(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to save warranty.");
    } finally {
      setModalSaving(false);
    }
  };

  const handleSaveTechnicianModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeModalJob) return;
    const tech = staffList.find((s) => s.uid === editTechId);
    setModalSaving(true);
    try {
      await updateTerminalRepairJob(shopId, activeModalJob.id, auditUser, {
        assignedTechnicianId: tech?.uid || "",
        assignedTechnicianName: tech ? tech.displayName || tech.username : "",
      });
      onToast(
        tech
          ? `Assigned ${tech.displayName || tech.username} to ${activeModalJob.ticketNumber}.`
          : `Cleared technician on ${activeModalJob.ticketNumber}.`
      );
      setActiveModal(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to assign technician.");
    } finally {
      setModalSaving(false);
    }
  };

  const handleSaveStatusModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeModalJob) return;
    setModalSaving(true);
    try {
      if (!isOnline) {
        enqueueOfflineAction({
          shopId,
          branchId,
          type: "REPAIR_STATUS_UPDATE",
          label: `${activeModalJob.ticketNumber} -> ${editStatus}`,
          payload: {
            ticketId: activeModalJob.id,
            status: editStatus,
            reason: editStatusReason.trim() || undefined,
          },
        });
        onToast(`Offline: queued status update for ${activeModalJob.ticketNumber}.`);
        setActiveModal(null);
        return;
      }

      await updateTerminalRepairJob(shopId, activeModalJob.id, auditUser, {
        status: editStatus,
        expectedPartsDate: editExpectedPartsDate,
        statusReason: editStatusReason.trim() || undefined,
        reopenLocked:
          Boolean(activeModalJob.isLocked) &&
          editStatus !== "collected" &&
          editStatus !== "delivered",
      });
      onToast(`Status updated to ${formatWorkflowLabel(editStatus)}.`);
      setActiveModal(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to update workflow status.");
    } finally {
      setModalSaving(false);
    }
  };

  const handleSaveLabourModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeModalJob) return;
    setModalSaving(true);
    try {
      const rowParts = getPartsForRow(activeModalJob);
      const activePartsTotal = rowParts.reduce(
        (sum, p) => sum + (Number(p.unitSellingPrice) || 0) * (Number(p.quantity) || 1),
        0
      );
      await updateTerminalRepairJob(shopId, activeModalJob.id, auditUser, {
        serviceLines: editServiceLines,
        estimateApproved: editEstimateApproved,
        activePartsTotal,
      });
      onToast(`Saved labour and service lines on ${activeModalJob.ticketNumber}.`);
      setActiveModal(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to save labour lines.");
    } finally {
      setModalSaving(false);
    }
  };

  const handleSaveDueDateModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeModalJob) return;
    setModalSaving(true);
    try {
      await updateTerminalRepairJob(shopId, activeModalJob.id, auditUser, {
        estimatedCompletionDate: editDueDate.trim(),
      });
      onToast(`Updated due date on ${activeModalJob.ticketNumber}.`);
      setActiveModal(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to save due date.");
    } finally {
      setModalSaving(false);
    }
  };

  const handleSavePaymentModal = async (e: React.FormEvent, isCashSettlement: boolean) => {
    e.preventDefault();
    if (!activeModalJob) return;
    const amount = Number(paymentAmountInput) || 0;
    if (amount <= 0) {
      onToast("Enter a payment amount greater than 0.");
      return;
    }

    const methodToUse = isCashSettlement ? "cash" : paymentMethodInput;
    if (!isOnline) {
      enqueueOfflineAction({
        shopId,
        branchId,
        type: "REPAIR_PAYMENT_RECORD",
        label: `${isCashSettlement ? "Cash" : "Advance"} ${formatLkr(amount, currency)} on ${
          activeModalJob.ticketNumber
        }`,
        payload: {
          ticketId: activeModalJob.id,
          amount,
          paymentMethod: methodToUse,
        },
      });
      onToast("Offline: payment queued to sync when online.");
      setActiveModal(null);
      return;
    }

    setModalSaving(true);
    try {
      await recordRepairAdvancePayment(shopId, branchId, activeModalJob.id, auditUser, {
        amount,
        paymentMethod: methodToUse,
        type: isCashSettlement ? "final_balance" : "deposit",
        notes:
          paymentNoteInput.trim() ||
          (isCashSettlement ? "Cash payment recorded from Repair Jobs table" : "Advance deposit"),
      });
      onToast(
        `Recorded ${formatLkr(amount, currency)} ${
          isCashSettlement ? "cash payment" : "advance payment"
        } on ${activeModalJob.ticketNumber}.`
      );
      setActiveModal(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to record payment.");
    } finally {
      setModalSaving(false);
    }
  };

  const handleSendCustomerNotification = async (channel: "whatsapp" | "sms") => {
    if (!activeModalJob) return;
    const rawDigits = (activeModalJob.customerPhone || "").replace(/\D/g, "");
    const normalizedPhone =
      rawDigits.length === 10 && rawDigits.startsWith("0")
        ? `94${rawDigits.slice(1)}`
        : rawDigits;
    const msg = notifyMessage.trim();
    if (!msg) return;

    void sendShopNotification({
      title: `Customer Alert (${activeModalJob.ticketNumber})`,
      message: `${channel.toUpperCase()} sent to ${activeModalJob.customerName} (${activeModalJob.customerPhone}): ${msg}`,
      category: "direct_message",
      priority: "normal",
      targetType: "single_shop",
      targetShopIds: [shopId],
      targetShopNames: [shopName],
      sentBy: {
        name: user.displayName || user.username,
        role: user.role,
      },
    }).catch(() => {});

    if (channel === "whatsapp" && normalizedPhone) {
      window.open(
        `https://wa.me/${normalizedPhone}?text=${encodeURIComponent(msg)}`,
        "_blank",
        "noopener,noreferrer"
      );
    } else if (channel === "sms" && activeModalJob.customerPhone) {
      window.open(
        `sms:${activeModalJob.customerPhone}?body=${encodeURIComponent(msg)}`,
        "_self"
      );
    }
    setActiveModal(null);
    onToast(`Opened ${channel.toUpperCase()} notification and logged to Messages.`);
  };

  // ── Create New Repair Job ──────────────────────────────────────────────────
  const handleCreateRepairJob = async (e: React.FormEvent) => {
    e.preventDefault();
    const cName = (newCustomer?.name || newCustomerName).trim();
    const cPhone = (newCustomer?.phone || newCustomerPhone).trim();
    if (!cName || !newModel.trim()) {
      onToast("Customer name and device model are required.");
      return;
    }
    setCreatingJob(true);
    try {
      const tech = staffList.find((s) => s.uid === newTechId);
      const prevJob = jobs.find((j) => j.id === newLinkedPrevJobId);
      const faults = newFaultsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const created = await createTerminalRepairJob(shopId, shopName, auditUser, {
        branchId,
        branchName,
        customerId: newCustomer?.customerId,
        customerName: cName,
        customerPhone: cPhone,
        customerEmail: newCustomer?.email,
        brand: newBrand.trim() || "Mobile",
        model: newModel.trim(),
        color: newColor.trim(),
        imei1: newImei.trim(),
        passcodeMasked: newPasscode.trim(),
        reportedFaults: faults.length > 0 ? faults : ["General Inspection"],
        intakeNotes: newConditionNotes.trim(),
        condition: { notes: newConditionNotes.trim() },
        accessories: newAccessories,
        intakePhotoUrls: newPhotoUrls,
        assignedTechnicianId: tech?.uid,
        assignedTechnicianName: tech ? tech.displayName || tech.username : undefined,
        estimatedCompletionDate: newEstDate || undefined,
        warrantyPeriodDays: Number(newWarrantyDays) || 0,
        initialDepositAmount: Number(newDeposit) || 0,
        depositPaymentMethod: newDepositMethod,
        isWarrantyRework: newIsWarrantyReturn,
        originalTicketId: prevJob?.id,
        originalTicketNumber: prevJob?.ticketNumber,
      });

      setIsNewJobOpen(false);
      setNewCustomer(null);
      setNewCustomerName("");
      setNewCustomerPhone("");
      setNewBrand("");
      setNewModel("");
      setNewColor("");
      setNewImei("");
      setNewPasscode("");
      setNewFaultsText("");
      setNewConditionNotes("");
      setNewPhotoUrls([]);
      setNewDeposit("");
      setNewEstDate("");
      setNewIsWarrantyReturn(false);
      setNewLinkedPrevJobId("");
      onToast(`Created repair job ${created.ticketNumber}.`);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to create repair job.");
    } finally {
      setCreatingJob(false);
    }
  };

  const activeModalReservedParts = useMemo(
    () => modalPartsUsage.filter((p) => p.status === "reserved" || p.status === "consumed"),
    [modalPartsUsage]
  );

  const isActiveModalLocked = Boolean(activeModalJob?.isLocked);

  return (
    <div
      style={INTER_FONT_STYLE}
      className="flex flex-1 flex-col overflow-hidden bg-[#090a0f] text-zinc-100"
    >
      {/* ── Top Repair Sub-Navigation Tabs ── */}
      <div className="px-4 py-1.5 border-b border-zinc-800 bg-[#10121a] flex items-center justify-between gap-3 shrink-0">
        <div
          role="tablist"
          aria-label="Repair workspace sections"
          className="inline-flex items-center p-0.5 rounded-lg bg-[#090a0f] border border-zinc-800 gap-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={workspaceTab === "jobs"}
            onClick={() => setWorkspaceTab("jobs")}
            className={`h-7 flex items-center gap-1.5 px-2.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
              workspaceTab === "jobs"
                ? "bg-orange-500 text-zinc-950 font-bold"
                : "text-zinc-300 hover:text-white hover:bg-zinc-800"
            }`}
          >
            <Wrench className="w-3.5 h-3.5" />
            <span>Repair Jobs</span>
            <span
              style={MONO_FONT_STYLE}
              className={`text-[10px] px-1.5 py-0.2 rounded ${
                workspaceTab === "jobs"
                  ? "bg-zinc-950/20 text-zinc-950"
                  : "bg-zinc-800 text-zinc-200"
              }`}
            >
              {jobs.length}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={workspaceTab === "parts"}
            onClick={() => setWorkspaceTab("parts")}
            className={`h-7 flex items-center gap-1.5 px-2.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
              workspaceTab === "parts"
                ? "bg-orange-500 text-zinc-950 font-bold"
                : "text-zinc-300 hover:text-white hover:bg-zinc-800"
            }`}
          >
            <Package className="w-3.5 h-3.5" />
            <span>Repair Parts Stock</span>
            <span
              style={MONO_FONT_STYLE}
              className={`text-[10px] px-1.5 py-0.2 rounded ${
                workspaceTab === "parts"
                  ? "bg-zinc-950/20 text-zinc-950"
                  : "bg-zinc-800 text-zinc-200"
              }`}
            >
              {repairParts.length}
            </span>
          </button>
        </div>

        <div
          style={MONO_FONT_STYLE}
          className="hidden md:flex items-center gap-2 text-[11px] text-zinc-400"
        >
          <span>Branch: {branchName}</span>
        </div>
      </div>

      {/* ── Secondary Tab: Repair Parts Stock ── */}
      {workspaceTab === "parts" ? (
        <RepairPartsStockTab
          shopId={shopId}
          branchId={branchId}
          user={auditUser}
          currency={currency}
          parts={repairParts}
          loading={loadingRepairParts}
          isManager={isManager}
          onToast={onToast}
        />
      ) : (
        /* ====================================================================
           PRIMARY VIEW: FULL-WIDTH SPREADSHEET-STYLE REPAIR JOBS TABLE
           ==================================================================== */
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[#090a0f]">
          {/* ── Toolbar Above the Table ── */}
          <div className="px-4 py-2.5 border-b border-zinc-800 bg-[#12141d] space-y-2 shrink-0">
            {/* Row 1: Title + Hint + Legend + Primary Orange New Repair Job Button */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-baseline gap-2.5 flex-wrap">
                <h1 className="text-sm font-bold text-zinc-100 tracking-tight">Repair jobs</h1>
                <p className="text-[11px] text-zinc-400">
                  Click any cell to edit details in a modal.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {/* Row State Legend */}
                <div
                  aria-label="Row status color legend"
                  className="flex items-center gap-3 px-2.5 py-1 rounded-md bg-[#090a0f] border border-zinc-800 text-[11px] text-zinc-200"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-sm bg-emerald-500 border border-emerald-300"
                    />
                    <span>Done</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-sm bg-amber-400 border border-amber-200"
                    />
                    <span>Pending</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-sm bg-rose-500 border border-rose-300"
                    />
                    <span>Overdue</span>
                  </span>
                </div>

                {/* Primary Orange New Repair Job Button */}
                <button
                  type="button"
                  onClick={() => setIsNewJobOpen(true)}
                  className="h-8 px-3 rounded-lg bg-orange-500 hover:bg-orange-400 active:bg-orange-600 text-zinc-950 font-bold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>New repair job</span>
                </button>
              </div>
            </div>

            {/* Row 2: Search Box + Filter Chips with Live Counts */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="relative flex-1 min-w-[240px] max-w-sm">
                <label htmlFor="repair-jobs-search" className="sr-only">
                  Search repair jobs by job number, customer, phone, or IMEI
                </label>
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="repair-jobs-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search job number, customer, phone or IMEI..."
                  className="w-full h-8 pl-8 pr-3 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:border-orange-500"
                />
              </div>

              <div
                role="group"
                aria-label="Filter repair jobs by state"
                className="flex items-center gap-1.5 flex-wrap"
              >
                {(
                  [
                    { id: "all", label: "All", count: counts.all },
                    { id: "undone", label: "Undone", count: counts.undone },
                    { id: "pending", label: "Pending", count: counts.pending },
                    { id: "overdue", label: "Overdue", count: counts.overdue },
                    { id: "done", label: "Done", count: counts.done },
                  ] as const
                ).map((chip) => {
                  const isActive = activeFilter === chip.id;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => setActiveFilter(chip.id)}
                      className={`h-7 px-2.5 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                        isActive
                          ? "bg-orange-500 text-zinc-950 border-orange-400 font-bold"
                          : "bg-[#191c27] text-zinc-200 border-zinc-700 hover:bg-zinc-800 hover:text-white"
                      }`}
                    >
                      <span>{chip.label}</span>
                      <span
                        style={MONO_FONT_STYLE}
                        className={`text-[10px] px-1 py-0.2 rounded ${
                          isActive
                            ? "bg-zinc-950/20 text-zinc-950"
                            : "bg-zinc-900 text-zinc-300"
                        }`}
                      >
                        {chip.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* ── Full-Width Spreadsheet Table Container ── */}
          <div className="flex-1 min-h-0 overflow-auto bg-[#090a0f]">
            {loadingJobs ? (
              <div className="py-20 text-center text-sm text-zinc-300">
                Loading repair jobs...
              </div>
            ) : filteredJobs.length === 0 ? (
              <div className="py-20 text-center max-w-md mx-auto space-y-3 px-4">
                <Wrench className="w-8 h-8 text-zinc-400 mx-auto" />
                <p className="text-base font-bold text-zinc-100">
                  {jobs.length === 0 ? "No repair jobs recorded yet" : "No repair jobs match this filter"}
                </p>
                <p className="text-xs text-zinc-400">
                  {jobs.length === 0
                    ? "Create your first repair job using the New repair job button above."
                    : "Try clearing the search query or choosing another filter chip."}
                </p>
                {jobs.length === 0 && (
                  <button
                    type="button"
                    onClick={() => setIsNewJobOpen(true)}
                    className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs cursor-pointer"
                  >
                    New repair job
                  </button>
                )}
              </div>
            ) : (
              <table className="w-full min-w-[1280px] border-collapse text-left text-[11.5px]">
                <thead className="sticky top-0 z-20 bg-[#141722] border-b border-zinc-700 text-[10.5px] font-bold uppercase tracking-wider text-zinc-200">
                  <tr>
                    <th scope="col" className="py-2 pl-3 pr-2 border-r border-zinc-800 whitespace-nowrap w-[112px]">
                      Job number
                    </th>
                    <th scope="col" className="py-2 px-2.5 border-r border-zinc-800 whitespace-nowrap min-w-[125px]">
                      Customer name
                    </th>
                    <th scope="col" className="py-2 px-2.5 border-r border-zinc-800 whitespace-nowrap w-[118px]">
                      Customer phone
                    </th>
                    <th scope="col" className="py-2 px-2.5 border-r border-zinc-800 whitespace-nowrap min-w-[155px]">
                      Device
                    </th>
                    <th scope="col" className="py-2 px-2.5 border-r border-zinc-800 whitespace-nowrap min-w-[150px]">
                      Device condition
                    </th>
                    <th scope="col" className="py-2 px-2.5 border-r border-zinc-800 whitespace-nowrap w-[108px]">
                      Repair warranty
                    </th>
                    <th scope="col" className="py-2 px-2.5 border-r border-zinc-800 whitespace-nowrap w-[118px]">
                      Assigned technician
                    </th>
                    <th scope="col" className="py-2 px-2.5 border-r border-zinc-800 whitespace-nowrap w-[126px]">
                      Workflow status
                    </th>
                    <th scope="col" className="py-2 px-2.5 border-r border-zinc-800 whitespace-nowrap min-w-[150px]">
                      Labour and service lines
                    </th>
                    <th scope="col" className="py-2 px-2.5 border-r border-zinc-800 whitespace-nowrap min-w-[140px]">
                      Parts used
                    </th>
                    <th scope="col" className="py-2 px-2.5 border-r border-zinc-800 whitespace-nowrap text-right w-[108px]">
                      Total ({currency})
                    </th>
                    <th scope="col" className="py-2 px-2.5 border-r border-zinc-800 whitespace-nowrap w-[104px]">
                      Due date
                    </th>
                    <th scope="col" className="py-2 px-2.5 whitespace-nowrap text-right w-[124px]">
                      Actions
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-zinc-800">
                  {filteredJobs.map((job, rowIdx) => {
                    const rowState = getRepairRowState(job);
                    const alerts = evaluateRepairJobAlerts(job);
                    const rowParts = getPartsForRow(job);
                    const svcLines = job.serviceLines || [];
                    const isDone = rowState === "done";
                    const inBill = billedJobIdsInCurrentCart.includes(job.id);
                    const isMenuOpen = openMenuJobId === job.id;
                    const openMenuUpwards =
                      filteredJobs.length >= 4 && rowIdx >= filteredJobs.length - 2;

                    // Full-row state color + thick left stripe + high-contrast status pill
                    const rowSurfaceCls =
                      rowState === "done"
                        ? "bg-[#0d2218] hover:bg-[#112c1f] border-l-[5px] border-l-emerald-500"
                        : rowState === "overdue"
                        ? "bg-[#261115] hover:bg-[#31161b] border-l-[5px] border-l-rose-500"
                        : "bg-[#221b0c] hover:bg-[#2c2310] border-l-[5px] border-l-amber-400";

                    const statePillCls =
                      rowState === "done"
                        ? "bg-emerald-500/20 text-emerald-200 border border-emerald-400/60"
                        : rowState === "overdue"
                        ? "bg-rose-500/20 text-rose-200 border border-rose-400/60"
                        : "bg-amber-400/20 text-amber-200 border border-amber-400/60";

                    const statePillText =
                      rowState === "done"
                        ? "Done"
                        : rowState === "overdue"
                        ? "Overdue"
                        : "Pending";

                    const cellBtnCls =
                      "w-full min-h-[30px] px-2 py-1 rounded text-left hover:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-orange-500 transition-colors cursor-pointer flex flex-col justify-center";

                    const conditionSummary =
                      (job.reportedFaults || []).join(", ") ||
                      job.intakeNotes ||
                      job.diagnosisNotes ||
                      "Add condition";

                    return (
                      <tr key={job.id} className={`${rowSurfaceCls} transition-colors`}>
                        {/* 1. Job number */}
                        <td className="py-2 pl-3 pr-2 border-r border-zinc-800/80 align-middle">
                          <div className="flex flex-col gap-1">
                            <span
                              style={MONO_FONT_STYLE}
                              className="text-xs font-bold text-zinc-100 whitespace-nowrap"
                            >
                              {job.ticketNumber}
                            </span>
                            <div className="flex items-center gap-1 flex-wrap">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide ${statePillCls}`}
                              >
                                {statePillText}
                              </span>
                              {job.isLocked && (
                                <span
                                  title="Locked after billing"
                                  className="inline-flex items-center text-zinc-300"
                                >
                                  <Lock className="w-3 h-3" />
                                </span>
                              )}
                              {inBill && (
                                <span className="px-1.5 py-0.5 rounded bg-orange-500 text-zinc-950 text-[9.5px] font-bold uppercase">
                                  In bill
                                </span>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* 2. Customer name */}
                        <td className="p-1 border-r border-zinc-800/80 align-middle">
                          <button
                            type="button"
                            onClick={() => openCellModal(job, "customer")}
                            aria-label={`Edit customer name for ${job.ticketNumber}: ${job.customerName}`}
                            className={cellBtnCls}
                          >
                            <span className="font-semibold text-zinc-100 truncate">
                              {job.customerName || "Add customer"}
                            </span>
                            {job.customerEmail && (
                              <span className="text-[11px] text-zinc-400 truncate">
                                {job.customerEmail}
                              </span>
                            )}
                          </button>
                        </td>

                        {/* 3. Customer phone */}
                        <td className="p-1 border-r border-zinc-800/80 align-middle">
                          <button
                            type="button"
                            onClick={() => openCellModal(job, "customer")}
                            aria-label={`Edit customer phone for ${job.ticketNumber}: ${job.customerPhone || "none"}`}
                            className={cellBtnCls}
                          >
                            <span
                              style={MONO_FONT_STYLE}
                              className="text-xs font-medium text-zinc-100 whitespace-nowrap"
                            >
                              {job.customerPhone || "Add phone"}
                            </span>
                          </button>
                        </td>

                        {/* 4. Device */}
                        <td className="p-1 border-r border-zinc-800/80 align-middle">
                          <button
                            type="button"
                            onClick={() => openCellModal(job, "device")}
                            aria-label={`Edit device for ${job.ticketNumber}: ${job.brand} ${job.model}`}
                            className={cellBtnCls}
                          >
                            <span className="font-semibold text-zinc-100 truncate">
                              {[job.brand, job.model].filter(Boolean).join(" ") || "Set device"}
                            </span>
                            {(job.imei1 || job.color) && (
                              <span
                                style={MONO_FONT_STYLE}
                                className="text-[11px] text-zinc-400 truncate"
                              >
                                {[job.color, job.imei1].filter(Boolean).join(" / ")}
                              </span>
                            )}
                          </button>
                        </td>

                        {/* 5. Device condition */}
                        <td className="p-1 border-r border-zinc-800/80 align-middle">
                          <button
                            type="button"
                            onClick={() => openCellModal(job, "condition")}
                            aria-label={`Edit device condition for ${job.ticketNumber}`}
                            className={cellBtnCls}
                          >
                            <span className="text-zinc-100 line-clamp-2 leading-snug">
                              {conditionSummary}
                            </span>
                            {job.diagnosisNotes && (
                              <span className="text-[11px] text-zinc-400 truncate mt-0.5">
                                Diag: {job.diagnosisNotes}
                              </span>
                            )}
                          </button>
                        </td>

                        {/* 6. Repair warranty */}
                        <td className="p-1 border-r border-zinc-800/80 align-middle">
                          <button
                            type="button"
                            onClick={() => openCellModal(job, "warranty")}
                            aria-label={`Edit repair warranty for ${job.ticketNumber}`}
                            className={cellBtnCls}
                          >
                            {job.warrantyPeriodDays && job.warrantyPeriodDays > 0 ? (
                              <>
                                <span className="font-semibold text-zinc-100">
                                  {job.warrantyPeriodDays} days
                                </span>
                                {job.warrantyExpiryDate && (
                                  <span
                                    style={MONO_FONT_STYLE}
                                    className="text-[10.5px] text-zinc-400"
                                  >
                                    Exp {job.warrantyExpiryDate}
                                  </span>
                                )}
                              </>
                            ) : (
                              <span className="text-zinc-400">No warranty</span>
                            )}
                          </button>
                        </td>

                        {/* 7. Assigned technician */}
                        <td className="p-1 border-r border-zinc-800/80 align-middle">
                          <button
                            type="button"
                            onClick={() => openCellModal(job, "technician")}
                            aria-label={`Assign technician for ${job.ticketNumber}`}
                            className={cellBtnCls}
                          >
                            <span
                              className={
                                job.assignedTechnicianName
                                  ? "font-medium text-zinc-100 truncate"
                                  : "text-zinc-400"
                              }
                            >
                              {job.assignedTechnicianName || "Unassigned"}
                            </span>
                          </button>
                        </td>

                        {/* 8. Workflow status */}
                        <td className="p-1 border-r border-zinc-800/80 align-middle">
                          <button
                            type="button"
                            onClick={() => openCellModal(job, "status")}
                            aria-label={`Change workflow status for ${job.ticketNumber}: ${formatWorkflowLabel(job.status)}`}
                            className={cellBtnCls}
                          >
                            <span className="font-semibold text-zinc-100 whitespace-nowrap">
                              {formatWorkflowLabel(job.status)}
                            </span>
                            {job.status === "awaiting_parts" && job.expectedPartsDate && (
                              <span
                                style={MONO_FONT_STYLE}
                                className="text-[10.5px] text-amber-200"
                              >
                                ETA {job.expectedPartsDate}
                              </span>
                            )}
                            {alerts.isUnclaimed && (
                              <span className="text-[10px] font-bold text-amber-200">
                                Unclaimed {alerts.readyDays}d
                              </span>
                            )}
                          </button>
                        </td>

                        {/* 9. Labour and service lines */}
                        <td className="p-1 border-r border-zinc-800/80 align-middle">
                          <button
                            type="button"
                            onClick={() => openCellModal(job, "labour")}
                            aria-label={`Edit labour and service lines for ${job.ticketNumber}`}
                            className={cellBtnCls}
                          >
                            {svcLines.length === 0 ? (
                              <span className="text-zinc-400 inline-flex items-center gap-1">
                                <Pencil className="w-3 h-3" />
                                <span>Add labour</span>
                              </span>
                            ) : (
                              <>
                                <span className="font-medium text-zinc-100 truncate">
                                  {svcLines[0].name}
                                  {svcLines.length > 1 ? ` (+${svcLines.length - 1})` : ""}
                                </span>
                                <span
                                  style={MONO_FONT_STYLE}
                                  className="text-[11px] text-zinc-300"
                                >
                                  {formatLkr(
                                    svcLines.reduce(
                                      (s, l) => s + (l.isWarrantyZero ? 0 : l.unitPrice * l.quantity),
                                      0
                                    ),
                                    currency
                                  )}
                                  {job.estimateApproved ? " / Approved" : ""}
                                </span>
                              </>
                            )}
                          </button>
                        </td>

                        {/* 10. Parts used */}
                        <td className="p-1 border-r border-zinc-800/80 align-middle">
                          <button
                            type="button"
                            onClick={() => openCellModal(job, "parts")}
                            aria-label={`Edit parts used for ${job.ticketNumber}`}
                            className={cellBtnCls}
                          >
                            {rowParts.length === 0 ? (
                              <span className="text-zinc-400 inline-flex items-center gap-1">
                                <Package className="w-3 h-3" />
                                <span>Add parts</span>
                              </span>
                            ) : (
                              <>
                                <span className="font-medium text-zinc-100 truncate">
                                  {rowParts[0].quantity}x {rowParts[0].productName}
                                  {rowParts.length > 1 ? ` (+${rowParts.length - 1})` : ""}
                                </span>
                                <span
                                  style={MONO_FONT_STYLE}
                                  className="text-[11px] text-zinc-300"
                                >
                                  {formatLkr(
                                    rowParts.reduce(
                                      (s, p) => s + p.unitSellingPrice * p.quantity,
                                      0
                                    ),
                                    currency
                                  )}
                                </span>
                              </>
                            )}
                          </button>
                        </td>

                        {/* 11. Total (LKR) */}
                        <td className="p-1 border-r border-zinc-800/80 align-middle">
                          <button
                            type="button"
                            onClick={() => openCellModal(job, "cash_payment")}
                            aria-label={`View total and record payment for ${job.ticketNumber}: ${formatLkr(job.estimatedCost || 0, currency)}`}
                            className={`${cellBtnCls} items-end text-right`}
                          >
                            <span
                              style={MONO_FONT_STYLE}
                              className="text-xs font-bold text-zinc-100 whitespace-nowrap"
                            >
                              {formatLkr(job.estimatedCost || 0, currency)}
                            </span>
                            {(job.totalPaid || 0) > 0 && (
                              <span
                                style={MONO_FONT_STYLE}
                                className="text-[10.5px] text-zinc-300 whitespace-nowrap"
                              >
                                Paid {formatLkr(job.totalPaid || 0, currency)}
                              </span>
                            )}
                          </button>
                        </td>

                        {/* 12. Due date */}
                        <td className="p-1 border-r border-zinc-800/80 align-middle">
                          <button
                            type="button"
                            onClick={() => openCellModal(job, "due_date")}
                            aria-label={`Edit due date for ${job.ticketNumber}`}
                            className={cellBtnCls}
                          >
                            <span
                              style={MONO_FONT_STYLE}
                              className={
                                job.estimatedCompletionDate
                                  ? rowState === "overdue"
                                    ? "text-xs font-bold text-rose-200 whitespace-nowrap"
                                    : "text-xs font-medium text-zinc-100 whitespace-nowrap"
                                  : "text-zinc-400"
                              }
                            >
                              {job.estimatedCompletionDate || "Set date"}
                            </span>
                            <span
                              style={MONO_FONT_STYLE}
                              className="text-[10.5px] text-zinc-400"
                            >
                              {alerts.daysSinceReceived}d open
                            </span>
                          </button>
                        </td>

                        {/* 13. Actions: Done/Reopen + Three-Dot Menu */}
                        <td className="py-1 px-2 align-middle">
                          <div className="flex items-center justify-end gap-1 relative">
                            <button
                              type="button"
                              onClick={() => handleToggleDone(job)}
                              className={`h-7 px-2.5 rounded-md text-[11px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0 ${
                                isDone
                                  ? "bg-[#1b1f2c] hover:bg-zinc-700 text-zinc-100 border border-zinc-600"
                                  : "bg-orange-500 hover:bg-orange-400 text-zinc-950"
                              }`}
                            >
                              {isDone ? (
                                <>
                                  <RotateCcw className="w-3 h-3" />
                                  <span>Reopen</span>
                                </>
                              ) : (
                                <>
                                  <Check className="w-3 h-3 stroke-[2.5]" />
                                  <span>Done</span>
                                </>
                              )}
                            </button>

                            <div
                              className="relative"
                              ref={isMenuOpen ? menuContainerRef : undefined}
                            >
                              <button
                                type="button"
                                aria-label={`More actions for ${job.ticketNumber}`}
                                aria-haspopup="menu"
                                aria-expanded={isMenuOpen}
                                onClick={() =>
                                  setOpenMenuJobId(isMenuOpen ? null : job.id)
                                }
                                className="w-7 h-7 rounded-md bg-[#191c27] hover:bg-zinc-700 border border-zinc-700 text-zinc-100 flex items-center justify-center transition-colors cursor-pointer"
                              >
                                <MoreVertical className="w-3.5 h-3.5" />
                              </button>

                              {isMenuOpen && (
                                <div
                                  role="menu"
                                  aria-label={`Actions for ${job.ticketNumber}`}
                                  className={`absolute right-0 z-40 w-48 rounded-lg bg-[#181b26] border border-zinc-600 shadow-2xl py-1 text-left ${
                                    openMenuUpwards ? "bottom-8" : "top-8"
                                  }`}
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => openCellModal(job, "advance_payment")}
                                    className="w-full px-3 py-1.5 text-[11.5px] font-medium text-zinc-100 hover:bg-zinc-700 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Banknote className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                                    <span>Take advance payment</span>
                                  </button>

                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => openCellModal(job, "cash_payment")}
                                    className="w-full px-3 py-1.5 text-[11.5px] font-medium text-zinc-100 hover:bg-zinc-700 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Banknote className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                    <span>Take cash payment</span>
                                  </button>

                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenMenuJobId(null);
                                      setReceiptJob(job);
                                    }}
                                    className="w-full px-3 py-1.5 text-[11.5px] font-medium text-zinc-100 hover:bg-zinc-700 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Printer className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                                    <span>Print receipt</span>
                                  </button>

                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => openCellModal(job, "notify")}
                                    className="w-full px-3 py-1.5 text-[11.5px] font-medium text-zinc-100 hover:bg-zinc-700 flex items-center gap-2 cursor-pointer"
                                  >
                                    <MessageCircle className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                                    <span>Notify customer</span>
                                  </button>

                                  <div className="my-1 border-t border-zinc-700" />

                                  <button
                                    type="button"
                                    role="menuitem"
                                    disabled={Boolean(job.finalSaleId) || inBill}
                                    onClick={() => handleSendJobToPosBill(job)}
                                    className="w-full px-3 py-1.5 text-[11.5px] font-semibold text-orange-400 hover:bg-zinc-700 disabled:opacity-45 disabled:cursor-not-allowed flex items-center gap-2 cursor-pointer"
                                  >
                                    <ShoppingCart className="w-3.5 h-3.5 shrink-0" />
                                    <span>
                                      {job.finalSaleId
                                        ? "Already billed"
                                        : inBill
                                        ? "Already in POS bill"
                                        : "Add to POS bill"}
                                    </span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* ======================================================================
          CENTERED CELL-EDIT MODALS (Cancel + Save)
         ====================================================================== */}
      {activeModal && activeModalJob && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="repair-cell-modal-title"
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setActiveModal(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl bg-[#141722] border border-zinc-700 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            {/* Modal Header */}
            <div className="px-4 py-3 border-b border-zinc-700 flex items-center justify-between gap-3 bg-[#10121b]">
              <div>
                <h2
                  id="repair-cell-modal-title"
                  className="text-sm font-bold text-zinc-100"
                >
                  {activeModal.kind === "customer" && "Edit customer"}
                  {activeModal.kind === "device" && "Edit device details"}
                  {activeModal.kind === "condition" && "Edit device condition"}
                  {activeModal.kind === "warranty" && "Edit repair warranty"}
                  {activeModal.kind === "technician" && "Assign technician"}
                  {activeModal.kind === "status" && "Update workflow status"}
                  {activeModal.kind === "labour" && "Labour and service lines"}
                  {activeModal.kind === "parts" && "Parts used"}
                  {activeModal.kind === "due_date" && "Edit due date"}
                  {activeModal.kind === "advance_payment" && "Take advance payment"}
                  {activeModal.kind === "cash_payment" && "Take cash payment"}
                  {activeModal.kind === "notify" && "Notify customer"}
                </h2>
                <p style={MONO_FONT_STYLE} className="text-xs text-zinc-400 mt-0.5">
                  {activeModalJob.ticketNumber} / {activeModalJob.brand} {activeModalJob.model}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setActiveModal(null)}
                className="w-7 h-7 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* ── 1. CUSTOMER MODAL ── */}
            {activeModal.kind === "customer" && (
              <form onSubmit={handleSaveCustomerModal} className="flex flex-col flex-1 min-h-0">
                <div className="p-4 space-y-3 overflow-y-auto">
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => setCustomerPickerTarget("edit_customer_modal")}
                      className="h-7 px-2.5 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-[11px] font-semibold text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <UserPlus className="w-4 h-4 text-orange-400" />
                      <span>Pick from saved customers</span>
                    </button>
                  </div>

                  <div>
                    <label
                      htmlFor="edit-cust-name"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Customer name
                    </label>
                    <input
                      id="edit-cust-name"
                      type="text"
                      required
                      value={editCustName}
                      onChange={(e) => setEditCustName(e.target.value)}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                      autoFocus
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="edit-cust-phone"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Customer phone
                    </label>
                    <input
                      id="edit-cust-phone"
                      type="tel"
                      style={MONO_FONT_STYLE}
                      value={editCustPhone}
                      onChange={(e) => setEditCustPhone(e.target.value)}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="edit-cust-email"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Customer email (optional)
                    </label>
                    <input
                      id="edit-cust-email"
                      type="email"
                      value={editCustEmail}
                      onChange={(e) => setEditCustEmail(e.target.value)}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>
                </div>

                <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={modalSaving || (isActiveModalLocked && !isManager)}
                    className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {modalSaving ? "Saving..." : "Save"}
                  </button>
                </div>
              </form>
            )}

            {/* ── 2. DEVICE MODAL ── */}
            {activeModal.kind === "device" && (
              <form onSubmit={handleSaveDeviceModal} className="flex flex-col flex-1 min-h-0">
                <div className="p-4 space-y-3 overflow-y-auto">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label
                        htmlFor="edit-dev-brand"
                        className="block text-xs font-semibold text-zinc-200 mb-1.5"
                      >
                        Brand
                      </label>
                      <input
                        id="edit-dev-brand"
                        type="text"
                        value={editBrand}
                        onChange={(e) => setEditBrand(e.target.value)}
                        placeholder="Apple, Samsung, Xiaomi"
                        className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="edit-dev-model"
                        className="block text-xs font-semibold text-zinc-200 mb-1.5"
                      >
                        Model
                      </label>
                      <input
                        id="edit-dev-model"
                        type="text"
                        required
                        value={editModel}
                        onChange={(e) => setEditModel(e.target.value)}
                        placeholder="iPhone 14 Pro Max"
                        className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                        autoFocus
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="edit-dev-color"
                        className="block text-xs font-semibold text-zinc-200 mb-1.5"
                      >
                        Color
                      </label>
                      <input
                        id="edit-dev-color"
                        type="text"
                        value={editColor}
                        onChange={(e) => setEditColor(e.target.value)}
                        className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="edit-dev-passcode"
                        className="block text-xs font-semibold text-zinc-200 mb-1.5"
                      >
                        Passcode (optional)
                      </label>
                      <input
                        id="edit-dev-passcode"
                        type="text"
                        style={MONO_FONT_STYLE}
                        value={editPasscode}
                        onChange={(e) => setEditPasscode(e.target.value)}
                        className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                      />
                    </div>
                  </div>
                  <div>
                    <label
                      htmlFor="edit-dev-imei"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      IMEI or serial number
                    </label>
                    <input
                      id="edit-dev-imei"
                      type="text"
                      style={MONO_FONT_STYLE}
                      value={editImei}
                      onChange={(e) => setEditImei(e.target.value)}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>
                </div>

                <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={modalSaving || (isActiveModalLocked && !isManager)}
                    className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {modalSaving ? "Saving..." : "Save"}
                  </button>
                </div>
              </form>
            )}

            {/* ── 3. DEVICE CONDITION MODAL ── */}
            {activeModal.kind === "condition" && (
              <form onSubmit={handleSaveConditionModal} className="flex flex-col flex-1 min-h-0">
                <div className="p-4 space-y-3 overflow-y-auto">
                  <div>
                    <label
                      htmlFor="edit-cond-faults"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Reported faults (comma separated)
                    </label>
                    <input
                      id="edit-cond-faults"
                      type="text"
                      value={editFaultsText}
                      onChange={(e) => setEditFaultsText(e.target.value)}
                      placeholder="Cracked screen, battery drains quickly"
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                      autoFocus
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="edit-cond-notes"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Physical condition notes
                    </label>
                    <textarea
                      id="edit-cond-notes"
                      rows={2}
                      value={editConditionNotes}
                      onChange={(e) => setEditConditionNotes(e.target.value)}
                      placeholder="Scratches on frame, back glass intact..."
                      className="w-full px-2.5 py-2 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="edit-diag-notes"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Technician diagnosis notes
                    </label>
                    <textarea
                      id="edit-diag-notes"
                      rows={2}
                      value={editDiagnosisNotes}
                      onChange={(e) => setEditDiagnosisNotes(e.target.value)}
                      placeholder="Bench findings and test results..."
                      className="w-full px-2.5 py-2 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>

                  <fieldset>
                    <legend className="text-xs font-semibold text-zinc-200 mb-2">
                      Accessories left with device
                    </legend>
                    <div className="grid grid-cols-2 gap-2">
                      {(
                        [
                          { key: "simCard", label: "SIM card" },
                          { key: "protectiveCase", label: "Protective case" },
                          { key: "chargerAdapter", label: "Charger adapter" },
                          { key: "chargingCable", label: "Charging cable" },
                        ] as const
                      ).map((acc) => (
                        <label
                          key={acc.key}
                          className="px-2.5 py-1.5 rounded-md bg-[#090a0f] border border-zinc-700 text-[11.5px] text-zinc-200 flex items-center gap-2 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={editAccessories[acc.key]}
                            onChange={(e) =>
                              setEditAccessories((prev) => ({
                                ...prev,
                                [acc.key]: e.target.checked,
                              }))
                            }
                            className="w-4 h-4 accent-orange-500"
                          />
                          <span>{acc.label}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-zinc-200">Condition photos</span>
                      <label className="h-7 px-2.5 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-[11px] font-semibold text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer">
                        <Camera className="w-4 h-4" />
                        <span>Upload photo</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => handlePhotoFileSelect(e, "condition_modal")}
                        />
                      </label>
                    </div>
                    {modalAttachments.length > 0 && (
                      <div className="flex items-center gap-2 overflow-x-auto pb-1">
                        {modalAttachments.map((att) => (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            key={att.id}
                            src={att.url}
                            alt={att.label || "Device condition photo"}
                            className="w-14 h-14 rounded-lg object-cover border border-zinc-600 shrink-0"
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={modalSaving || (isActiveModalLocked && !isManager)}
                    className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {modalSaving ? "Saving..." : "Save"}
                  </button>
                </div>
              </form>
            )}

            {/* ── 4. REPAIR WARRANTY MODAL ── */}
            {activeModal.kind === "warranty" && (
              <form onSubmit={handleSaveWarrantyModal} className="flex flex-col flex-1 min-h-0">
                <div className="p-4 space-y-3">
                  <div>
                    <label
                      htmlFor="edit-warranty-days"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Repair warranty period (days)
                    </label>
                    <input
                      id="edit-warranty-days"
                      type="number"
                      min={0}
                      style={MONO_FONT_STYLE}
                      value={editWarrantyDays}
                      onChange={(e) => setEditWarrantyDays(e.target.value)}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                      autoFocus
                    />
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {[0, 7, 14, 30, 90, 180].map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setEditWarrantyDays(String(d))}
                        className={`h-7 px-2.5 rounded-md text-[11px] font-semibold border cursor-pointer ${
                          Number(editWarrantyDays) === d
                            ? "bg-orange-500 text-zinc-950 border-orange-400 font-bold"
                            : "bg-zinc-800 text-zinc-200 border-zinc-700 hover:bg-zinc-700"
                        }`}
                      >
                        {d === 0 ? "No warranty" : `${d} days`}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={modalSaving || (isActiveModalLocked && !isManager)}
                    className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {modalSaving ? "Saving..." : "Save"}
                  </button>
                </div>
              </form>
            )}

            {/* ── 5. ASSIGNED TECHNICIAN MODAL ── */}
            {activeModal.kind === "technician" && (
              <form onSubmit={handleSaveTechnicianModal} className="flex flex-col flex-1 min-h-0">
                <div className="p-5 space-y-3 overflow-y-auto">
                  <label
                    htmlFor="edit-tech-select"
                    className="block text-xs font-semibold text-zinc-200"
                  >
                    Select technician
                  </label>
                  <select
                    id="edit-tech-select"
                    value={editTechId}
                    onChange={(e) => setEditTechId(e.target.value)}
                    className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                  >
                    <option value="">Unassigned</option>
                    {staffList.map((s) => (
                      <option key={s.uid} value={s.uid}>
                        {s.displayName || s.username} ({s.role})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={modalSaving || (isActiveModalLocked && !isManager)}
                    className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {modalSaving ? "Saving..." : "Save"}
                  </button>
                </div>
              </form>
            )}

            {/* ── 6. WORKFLOW STATUS MODAL ── */}
            {activeModal.kind === "status" && (
              <form onSubmit={handleSaveStatusModal} className="flex flex-col flex-1 min-h-0">
                <div className="p-4 space-y-3 overflow-y-auto">
                  <div>
                    <label
                      htmlFor="edit-workflow-status"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Workflow status
                    </label>
                    <select
                      id="edit-workflow-status"
                      value={editStatus}
                      onChange={(e) => setEditStatus(e.target.value as RepairStatus)}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    >
                      {WORKFLOW_STATUS_OPTIONS.map((opt) => (
                        <option
                          key={opt.value}
                          value={opt.value}
                          disabled={opt.value === "cancelled" && !isManager}
                        >
                          {opt.label}
                          {opt.value === "cancelled" && !isManager ? " (Manager only)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>

                  {editStatus === "awaiting_parts" && (
                    <div>
                      <label
                        htmlFor="edit-expected-parts-date"
                        className="block text-xs font-semibold text-zinc-200 mb-1.5"
                      >
                        Expected parts arrival date
                      </label>
                      <input
                        id="edit-expected-parts-date"
                        type="date"
                        value={editExpectedPartsDate}
                        onChange={(e) => setEditExpectedPartsDate(e.target.value)}
                        className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                      />
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="edit-status-reason"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Status note (optional)
                    </label>
                    <input
                      id="edit-status-reason"
                      type="text"
                      value={editStatusReason}
                      onChange={(e) => setEditStatusReason(e.target.value)}
                      placeholder="Reason for status update..."
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>

                  <div className="space-y-2 pt-2 border-t border-zinc-800">
                    <div className="text-xs font-semibold text-zinc-300">Status history</div>
                    {loadingModalDetails ? (
                      <div className="text-xs text-zinc-400">Loading history...</div>
                    ) : modalStatusHistory.length === 0 ? (
                      <div className="text-xs text-zinc-400">No status changes recorded yet.</div>
                    ) : (
                      <div className="max-h-36 overflow-y-auto space-y-1.5">
                        {modalStatusHistory.map((ev) => (
                          <div
                            key={ev.id}
                            className="px-3 py-2 rounded-lg bg-[#090a0f] border border-zinc-800 flex items-start justify-between gap-2 text-xs"
                          >
                            <div>
                              <div className="font-semibold text-zinc-100">
                                {formatWorkflowLabel(ev.toStatus)}
                              </div>
                              {ev.reason && <div className="text-zinc-400">{ev.reason}</div>}
                              <div className="text-[11px] text-zinc-400">
                                By {ev.performedBy?.displayName || ev.performedBy?.username}
                              </div>
                            </div>
                            <span
                              style={MONO_FONT_STYLE}
                              className="text-[11px] text-zinc-400 shrink-0"
                            >
                              {new Date(ev.timestamp).toLocaleDateString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={modalSaving || (isActiveModalLocked && !isManager)}
                    className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {modalSaving ? "Saving..." : "Save"}
                  </button>
                </div>
              </form>
            )}

            {/* ── 7. LABOUR & SERVICE LINES MODAL ── */}
            {activeModal.kind === "labour" && (
              <form onSubmit={handleSaveLabourModal} className="flex flex-col flex-1 min-h-0">
                <div className="p-4 space-y-3 overflow-y-auto">
                  {services.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-zinc-200">
                        Quick add from Service Catalogue
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {services.filter((s) => s.active !== false).slice(0, 8).map((svc) => {
                          const livePart = svc.repairPartId
                            ? repairParts.find((p) => p.id === svc.repairPartId)
                            : undefined;
                          const partQty = Math.max(1, svc.repairPartQty || 1);
                          const resolvedPartsCost = livePart
                            ? Math.round(livePart.costPrice * partQty * 100) / 100
                            : Math.max(0, Number(svc.partsCost) || 0);
                          return (
                          <button
                            key={svc.id}
                            type="button"
                            onClick={() =>
                              setEditServiceLines((prev) => [
                                ...prev,
                                {
                                  id: `rsvc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                  serviceId: svc.id,
                                  name: svc.name,
                                  unitPrice: activeModalJob.isWarrantyRework
                                    ? 0
                                    : svc.defaultPrice,
                                  ...(resolvedPartsCost > 0
                                    ? { partsCost: resolvedPartsCost }
                                    : {}),
                                  ...(svc.repairPartId
                                    ? {
                                        linkedRepairPartId: svc.repairPartId,
                                        linkedRepairPartName: livePart?.name || svc.repairPartName,
                                        linkedRepairPartSku: livePart?.sku || svc.repairPartSku,
                                        linkedRepairPartQty: partQty,
                                      }
                                    : {}),
                                  quantity: 1,
                                  taxable: svc.taxable !== false,
                                  estimatedDurationMinutes: svc.estimatedDurationMinutes,
                                  isWarrantyZero: activeModalJob.isWarrantyRework,
                                },
                              ])
                            }
                            className="px-2.5 py-1 rounded-md bg-[#090a0f] hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-100 cursor-pointer"
                          >
                            + {svc.name} ({formatLkr(svc.defaultPrice, currency)})
                          </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="p-3.5 rounded-lg bg-[#090a0f] border border-zinc-800 space-y-3">
                    <div className="text-xs font-semibold text-zinc-200">Add service line</div>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                      <div className="sm:col-span-2">
                        <label
                          htmlFor="new-labour-name"
                          className="block text-[11px] text-zinc-400 mb-1"
                        >
                          Service name
                        </label>
                        <input
                          id="new-labour-name"
                          type="text"
                          value={newSvcName}
                          onChange={(e) => setNewSvcName(e.target.value)}
                          placeholder="Battery replacement labour"
                          className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="new-labour-price"
                          className="block text-[11px] text-zinc-400 mb-1"
                        >
                          Price ({currency})
                        </label>
                        <input
                          id="new-labour-price"
                          type="number"
                          min={0}
                          style={MONO_FONT_STYLE}
                          value={newSvcPrice}
                          onChange={(e) => setNewSvcPrice(e.target.value)}
                          placeholder="0"
                          className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="new-labour-parts-cost"
                          className="block text-[11px] text-zinc-400 mb-1"
                        >
                          Parts cost (opt.)
                        </label>
                        <input
                          id="new-labour-parts-cost"
                          type="number"
                          min={0}
                          style={MONO_FONT_STYLE}
                          value={newSvcPartsCost}
                          onChange={(e) => setNewSvcPartsCost(e.target.value)}
                          placeholder="0"
                          className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2 text-xs text-zinc-200 cursor-pointer py-1">
                        <input
                          type="checkbox"
                          checked={newSvcTaxable}
                          onChange={(e) => setNewSvcTaxable(e.target.checked)}
                          className="w-4 h-4 accent-orange-500"
                        />
                        <span>Taxable</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          if (!newSvcName.trim()) return;
                          const parsedPartsCost = Math.max(0, Number(newSvcPartsCost) || 0);
                          setEditServiceLines((prev) => [
                            ...prev,
                            {
                              id: `rsvc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                              name: newSvcName.trim(),
                              unitPrice: activeModalJob.isWarrantyRework
                                ? 0
                                : Math.max(0, Number(newSvcPrice) || 0),
                              ...(parsedPartsCost > 0 ? { partsCost: parsedPartsCost } : {}),
                              quantity: 1,
                              taxable: newSvcTaxable,
                              isWarrantyZero: activeModalJob.isWarrantyRework,
                            },
                          ]);
                          setNewSvcName("");
                          setNewSvcPrice("");
                          setNewSvcPartsCost("");
                        }}
                        className="h-7 px-3 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-[11px] font-bold text-zinc-100 cursor-pointer"
                      >
                        Add line
                      </button>
                    </div>
                  </div>

                  {/* Current service lines */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-zinc-200">
                        Lines on this job ({editServiceLines.length})
                      </span>
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-300 cursor-pointer py-1">
                        <input
                          type="checkbox"
                          checked={editEstimateApproved}
                          onChange={(e) => setEditEstimateApproved(e.target.checked)}
                          className="w-4 h-4 accent-emerald-500"
                        />
                        <span>Customer approved estimate</span>
                      </label>
                    </div>
                    {editServiceLines.length === 0 ? (
                      <div className="text-xs text-zinc-400 py-2">
                        No labour or service lines added yet.
                      </div>
                    ) : (
                      editServiceLines.map((sl) => (
                        <div
                          key={sl.id}
                          className="px-3.5 py-2.5 rounded-lg bg-[#090a0f] border border-zinc-800 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-zinc-100 truncate">
                              {sl.name}
                            </div>
                            <div className="text-[11px] text-zinc-400 flex items-center gap-2 flex-wrap">
                              <span>{sl.taxable ? "Taxable" : "Tax exempt"}</span>
                              {typeof sl.partsCost === "number" && sl.partsCost > 0 && (
                                <span
                                  style={MONO_FONT_STYLE}
                                  className="text-amber-300"
                                >
                                  Parts cost: {formatLkr(sl.partsCost * sl.quantity, currency)}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              style={MONO_FONT_STYLE}
                              className="text-xs font-bold text-zinc-100"
                            >
                              {formatLkr(sl.unitPrice * sl.quantity, currency)}
                            </span>
                            <button
                              type="button"
                              aria-label={`Remove ${sl.name}`}
                              onClick={() =>
                                setEditServiceLines((prev) => prev.filter((x) => x.id !== sl.id))
                              }
                              className="w-7 h-7 rounded-md bg-zinc-800 hover:bg-rose-900 text-zinc-300 hover:text-rose-200 flex items-center justify-center cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={modalSaving || (isActiveModalLocked && !isManager)}
                    className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {modalSaving ? "Saving..." : "Save"}
                  </button>
                </div>
              </form>
            )}

            {/* ── 8. PARTS USED MODAL ── */}
            {activeModal.kind === "parts" && (
              <div className="flex flex-col flex-1 min-h-0">
                <div className="p-4 space-y-3 overflow-y-auto">
                  {partError && (
                    <div className="p-3 rounded-lg bg-rose-950 border border-rose-500 text-rose-100 text-xs flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-rose-300" />
                      <span>{partError}</span>
                    </div>
                  )}

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="parts-modal-search"
                        className="text-xs font-semibold text-zinc-200"
                      >
                        Search repair parts stock or branch products
                      </label>
                      {isManager && (
                        <label className="inline-flex items-center gap-1.5 text-xs text-amber-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={managerStockOverride}
                            onChange={(e) => setManagerStockOverride(e.target.checked)}
                            className="w-4 h-4 accent-amber-400"
                          />
                          <span>Manager override</span>
                        </label>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        id="parts-modal-search"
                        type="text"
                        value={partSearch}
                        onChange={(e) => setPartSearch(e.target.value)}
                        placeholder="Type part name, SKU, or model..."
                        className="flex-1 h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                        autoFocus
                      />
                      <div className="w-24">
                        <label htmlFor="parts-modal-qty" className="sr-only">
                          Quantity
                        </label>
                        <input
                          id="parts-modal-qty"
                          type="number"
                          min={1}
                          style={MONO_FONT_STYLE}
                          value={partQty}
                          onChange={(e) => setPartQty(e.target.value)}
                          className="w-full h-8 px-2 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 text-center"
                        />
                      </div>
                    </div>

                    <div className="max-h-48 overflow-y-auto space-y-1.5 p-2 rounded-lg bg-[#090a0f] border border-zinc-800">
                      {candidatePartsForModal.length === 0 ? (
                        <div className="text-xs text-zinc-400 py-3 text-center">
                          No matching parts in stock. Add spare parts in the Repair Parts Stock tab.
                        </div>
                      ) : (
                        candidatePartsForModal.map((prod) => {
                          const avail = getSellableStock(prod.stock, prod.reservedStock);
                          const blocked =
                            !allowNegativeStock &&
                            !(managerStockOverride && isManager) &&
                            avail <= 0;
                          return (
                            <button
                              key={prod.id}
                              type="button"
                              disabled={partBusy || blocked || (isActiveModalLocked && !isManager)}
                              onClick={() => handleReservePart(prod)}
                              className={`w-full px-2.5 py-1.5 rounded-md text-left flex items-center justify-between gap-2 text-[11.5px] transition-colors ${
                                blocked
                                  ? "opacity-45 cursor-not-allowed bg-zinc-900"
                                  : "bg-[#141722] hover:bg-zinc-800 cursor-pointer"
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-zinc-100 truncate flex items-center gap-1.5">
                                  {prod.isRepairPartStock && (
                                    <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-orange-500/20 text-orange-300 border border-orange-500/40 shrink-0">
                                      Repair stock
                                    </span>
                                  )}
                                  <span className="truncate">{prod.name}</span>
                                </div>
                                <div
                                  style={MONO_FONT_STYLE}
                                  className="text-[11px] text-zinc-400 mt-0.5"
                                >
                                  Avail {avail} / Qty {prod.stock}
                                  {prod.costPrice
                                    ? ` / Cost ${formatLkr(prod.costPrice, currency)}`
                                    : ""}
                                </div>
                              </div>
                              <span
                                style={MONO_FONT_STYLE}
                                className="font-bold text-zinc-100 shrink-0"
                              >
                                {blocked ? "Out of stock" : formatLkr(prod.price, currency)}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Reserved / Consumed Parts */}
                  <div className="space-y-2 pt-2 border-t border-zinc-800">
                    <div className="text-xs font-semibold text-zinc-200">
                      Reserved parts on this job ({activeModalReservedParts.length})
                    </div>
                    {loadingModalDetails ? (
                      <div className="text-xs text-zinc-400">Loading reserved parts...</div>
                    ) : activeModalReservedParts.length === 0 ? (
                      <div className="text-xs text-zinc-400">No spare parts reserved yet.</div>
                    ) : (
                      activeModalReservedParts.map((part) => (
                        <div
                          key={part.id}
                          className="px-3.5 py-2.5 rounded-lg bg-[#090a0f] border border-zinc-800 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-zinc-100 truncate">
                              {part.quantity}x {part.productName}
                            </div>
                            <div
                              style={MONO_FONT_STYLE}
                              className="text-[11px] text-zinc-400"
                            >
                              SKU {part.sku || "N/A"} / {part.status.toUpperCase()}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              style={MONO_FONT_STYLE}
                              className="text-xs font-bold text-zinc-100"
                            >
                              {formatLkr(part.unitSellingPrice * part.quantity, currency)}
                            </span>
                            {part.status === "reserved" &&
                              (!isActiveModalLocked || isManager) && (
                                <button
                                  type="button"
                                  disabled={partBusy}
                                  aria-label={`Remove ${part.productName}`}
                                  onClick={() => handleReleasePart(part)}
                                  className="w-7 h-7 rounded-md bg-zinc-800 hover:bg-rose-900 text-zinc-300 hover:text-rose-200 flex items-center justify-center cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}

            {/* ── 9. DUE DATE MODAL ── */}
            {activeModal.kind === "due_date" && (
              <form onSubmit={handleSaveDueDateModal} className="flex flex-col flex-1 min-h-0">
                <div className="p-4 space-y-3">
                  <div>
                    <label
                      htmlFor="edit-due-date"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Due date
                    </label>
                    <input
                      id="edit-due-date"
                      type="date"
                      value={editDueDate}
                      onChange={(e) => setEditDueDate(e.target.value)}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                      autoFocus
                    />
                  </div>
                  {editDueDate && (
                    <button
                      type="button"
                      onClick={() => setEditDueDate("")}
                      className="h-7 px-2.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-[11px] font-semibold text-zinc-200 cursor-pointer"
                    >
                      Clear due date
                    </button>
                  )}
                </div>

                <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={modalSaving || (isActiveModalLocked && !isManager)}
                    className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {modalSaving ? "Saving..." : "Save"}
                  </button>
                </div>
              </form>
            )}

            {/* ── 10 & 11. ADVANCE PAYMENT & CASH PAYMENT MODALS ── */}
            {(activeModal.kind === "advance_payment" ||
              activeModal.kind === "cash_payment") && (
              <form
                onSubmit={(e) =>
                  handleSavePaymentModal(e, activeModal.kind === "cash_payment")
                }
                className="flex flex-col flex-1 min-h-0"
              >
                <div className="p-4 space-y-3 overflow-y-auto">
                  {/* Balance Summary */}
                  <div className="grid grid-cols-3 gap-2 p-3.5 rounded-lg bg-[#090a0f] border border-zinc-800 text-xs">
                    <div>
                      <div className="text-zinc-400">Estimate</div>
                      <div style={MONO_FONT_STYLE} className="font-bold text-zinc-100 mt-0.5">
                        {formatLkr(activeModalJob.estimatedCost || 0, currency)}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-400">Paid so far</div>
                      <div style={MONO_FONT_STYLE} className="font-bold text-emerald-300 mt-0.5">
                        {formatLkr(activeModalJob.totalPaid || 0, currency)}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-400">Balance due</div>
                      <div style={MONO_FONT_STYLE} className="font-bold text-orange-300 mt-0.5">
                        {formatLkr(
                          Math.max(
                            0,
                            (activeModalJob.estimatedCost || 0) -
                              (activeModalJob.totalPaid || 0)
                          ),
                          currency
                        )}
                      </div>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="repair-payment-amount"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      {activeModal.kind === "cash_payment"
                        ? `Cash payment amount (${currency})`
                        : `Advance payment amount (${currency})`}
                    </label>
                    <input
                      id="repair-payment-amount"
                      type="number"
                      step="any"
                      min={1}
                      required
                      style={MONO_FONT_STYLE}
                      value={paymentAmountInput}
                      onChange={(e) => setPaymentAmountInput(e.target.value)}
                      placeholder="500"
                      className="w-full h-9 px-3 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-sm font-bold text-zinc-100 focus:outline-none focus:border-orange-500"
                      autoFocus
                    />
                  </div>

                  {activeModal.kind === "advance_payment" && (
                    <div>
                      <label
                        htmlFor="repair-payment-method"
                        className="block text-xs font-semibold text-zinc-200 mb-1.5"
                      >
                        Payment method
                      </label>
                      <select
                        id="repair-payment-method"
                        value={paymentMethodInput}
                        onChange={(e) =>
                          setPaymentMethodInput(
                            e.target.value as "cash" | "card" | "bank_transfer" | "qr"
                          )
                        }
                        className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                      >
                        <option value="cash">Cash</option>
                        <option value="card">Card</option>
                        <option value="bank_transfer">Bank transfer</option>
                        <option value="qr">QR Pay</option>
                      </select>
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="repair-payment-note"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Note (optional)
                    </label>
                    <input
                      id="repair-payment-note"
                      type="text"
                      value={paymentNoteInput}
                      onChange={(e) => setPaymentNoteInput(e.target.value)}
                      placeholder="Receipt reference or note..."
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>

                  {modalPayments.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-zinc-800">
                      <div className="text-xs font-semibold text-zinc-300">Recorded payments</div>
                      <div className="max-h-28 overflow-y-auto space-y-1">
                        {modalPayments.map((p) => (
                          <div
                            key={p.id}
                            className="px-3 py-1.5 rounded-lg bg-[#090a0f] border border-zinc-800 flex items-center justify-between text-xs"
                          >
                            <span className="text-zinc-300 uppercase">{p.paymentMethod}</span>
                            <span
                              style={MONO_FONT_STYLE}
                              className="font-bold text-emerald-300"
                            >
                              {formatLkr(p.amount, currency)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex flex-wrap items-center justify-between gap-2">
                  {activeModal.kind === "cash_payment" && !activeModalJob.finalSaleId ? (
                    <button
                      type="button"
                      onClick={() => handleSendJobToPosBill(activeModalJob)}
                      className="h-7 px-2.5 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-[11px] font-semibold text-orange-300 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ShoppingCart className="w-4 h-4" />
                      <span>Send to POS bill</span>
                    </button>
                  ) : (
                    <span />
                  )}

                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setActiveModal(null)}
                      className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={modalSaving}
                      className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      {modalSaving ? "Saving..." : "Save"}
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* ── 12. NOTIFY CUSTOMER MODAL ── */}
            {activeModal.kind === "notify" && (
              <div className="flex flex-col flex-1 min-h-0">
                <div className="p-4 space-y-3">
                  <div className="text-xs text-zinc-300">
                    Recipient: <strong className="text-zinc-100">{activeModalJob.customerName}</strong>{" "}
                    <span style={MONO_FONT_STYLE}>({activeModalJob.customerPhone || "No phone"})</span>
                  </div>
                  <div>
                    <label
                      htmlFor="notify-cust-msg"
                      className="block text-xs font-semibold text-zinc-200 mb-1.5"
                    >
                      Message
                    </label>
                    <textarea
                      id="notify-cust-msg"
                      rows={4}
                      value={notifyMessage}
                      onChange={(e) => setNotifyMessage(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>
                </div>

                <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSendCustomerNotification("sms")}
                    className="h-8 px-3 rounded-lg bg-zinc-700 hover:bg-zinc-600 text-xs font-semibold text-zinc-100 cursor-pointer"
                  >
                    Send SMS
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSendCustomerNotification("whatsapp")}
                    className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer"
                  >
                    Send WhatsApp
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ======================================================================
          NEW REPAIR JOB MODAL
         ====================================================================== */}
      {isNewJobOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-repair-job-title"
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setIsNewJobOpen(false)}
        >
          <form
            onSubmit={handleCreateRepairJob}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-xl bg-[#141722] border border-zinc-700 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
          >
            <div className="px-4 py-3 border-b border-zinc-700 bg-[#10121b] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Wrench className="w-4 h-4 text-orange-400" />
                <h2 id="new-repair-job-title" className="text-sm font-bold text-zinc-100">
                  New repair job
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close new repair job modal"
                onClick={() => setIsNewJobOpen(false)}
                className="w-7 h-7 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
              {/* Customer Section */}
              <div className="p-3 rounded-lg bg-[#090a0f] border border-zinc-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-zinc-200">Customer</span>
                  <button
                    type="button"
                    onClick={() => setCustomerPickerTarget("new_job")}
                    className="h-7 px-2.5 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-[11px] font-semibold text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5 text-orange-400" />
                    <span>Attach or create customer</span>
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="new-job-cust-name"
                      className="block text-[11px] font-semibold text-zinc-300 mb-1"
                    >
                      Customer name *
                    </label>
                    <input
                      id="new-job-cust-name"
                      type="text"
                      required
                      value={newCustomer ? newCustomer.name : newCustomerName}
                      onChange={(e) => {
                        setNewCustomer(null);
                        setNewCustomerName(e.target.value);
                      }}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="new-job-cust-phone"
                      className="block text-[11px] font-semibold text-zinc-300 mb-1"
                    >
                      Customer phone
                    </label>
                    <input
                      id="new-job-cust-phone"
                      type="tel"
                      style={MONO_FONT_STYLE}
                      value={newCustomer ? newCustomer.phone : newCustomerPhone}
                      onChange={(e) => {
                        setNewCustomer(null);
                        setNewCustomerPhone(e.target.value);
                      }}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>
                </div>
              </div>

              {/* Device Section */}
              <div className="p-3 rounded-lg bg-[#090a0f] border border-zinc-800 space-y-2.5">
                <span className="block text-xs font-bold text-zinc-200">Device details</span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="new-job-brand"
                      className="block text-[11px] font-semibold text-zinc-300 mb-1"
                    >
                      Brand
                    </label>
                    <input
                      id="new-job-brand"
                      type="text"
                      value={newBrand}
                      onChange={(e) => setNewBrand(e.target.value)}
                      placeholder="Apple"
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="new-job-model"
                      className="block text-[11px] font-semibold text-zinc-300 mb-1"
                    >
                      Model *
                    </label>
                    <input
                      id="new-job-model"
                      type="text"
                      required
                      value={newModel}
                      onChange={(e) => setNewModel(e.target.value)}
                      placeholder="iPhone 14 Pro Max"
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="new-job-color"
                      className="block text-[11px] font-semibold text-zinc-300 mb-1"
                    >
                      Color
                    </label>
                    <input
                      id="new-job-color"
                      type="text"
                      value={newColor}
                      onChange={(e) => setNewColor(e.target.value)}
                      placeholder="Space Black"
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="new-job-imei"
                      className="block text-[11px] font-semibold text-zinc-300 mb-1"
                    >
                      IMEI or serial number
                    </label>
                    <input
                      id="new-job-imei"
                      type="text"
                      style={MONO_FONT_STYLE}
                      value={newImei}
                      onChange={(e) => setNewImei(e.target.value)}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="new-job-passcode"
                      className="block text-[11px] font-semibold text-zinc-300 mb-1"
                    >
                      Passcode (if shared)
                    </label>
                    <input
                      id="new-job-passcode"
                      type="text"
                      style={MONO_FONT_STYLE}
                      value={newPasscode}
                      onChange={(e) => setNewPasscode(e.target.value)}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="new-job-faults"
                    className="block text-[11px] font-semibold text-zinc-300 mb-1"
                  >
                    Faults (comma separated)
                  </label>
                  <input
                    id="new-job-faults"
                    type="text"
                    value={newFaultsText}
                    onChange={(e) => setNewFaultsText(e.target.value)}
                    placeholder="Cracked screen, battery drain"
                    className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div>
                  <label
                    htmlFor="new-job-condition"
                    className="block text-[11px] font-semibold text-zinc-300 mb-1"
                  >
                    Condition notes
                  </label>
                  <textarea
                    id="new-job-condition"
                    rows={2}
                    value={newConditionNotes}
                    onChange={(e) => setNewConditionNotes(e.target.value)}
                    placeholder="Frame scratches, Face ID working..."
                    className="w-full px-2.5 py-2 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  {(
                    [
                      { key: "simCard", label: "SIM card" },
                      { key: "protectiveCase", label: "Case" },
                      { key: "chargerAdapter", label: "Charger" },
                      { key: "chargingCable", label: "Cable" },
                    ] as const
                  ).map((acc) => (
                    <label
                      key={acc.key}
                      className="px-2.5 py-1 rounded-md bg-[#141722] border border-zinc-700 text-[11.5px] text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={newAccessories[acc.key]}
                        onChange={(e) =>
                          setNewAccessories((prev) => ({
                            ...prev,
                            [acc.key]: e.target.checked,
                          }))
                        }
                        className="w-4 h-4 accent-orange-500"
                      />
                      <span>{acc.label}</span>
                    </label>
                  ))}

                  <label className="h-7 px-2.5 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-[11px] font-semibold text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer ml-auto">
                    <Camera className="w-4 h-4" />
                    <span>Add photo ({newPhotoUrls.length})</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => handlePhotoFileSelect(e, "new_job")}
                    />
                  </label>
                </div>
              </div>

              {/* Assignment, Due Date, Warranty & Initial Deposit */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="new-job-tech"
                    className="block text-[11px] font-semibold text-zinc-300 mb-1"
                  >
                    Assigned technician
                  </label>
                  <select
                    id="new-job-tech"
                    value={newTechId}
                    onChange={(e) => setNewTechId(e.target.value)}
                    className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                  >
                    <option value="">Unassigned</option>
                    {staffList.map((s) => (
                      <option key={s.uid} value={s.uid}>
                        {s.displayName || s.username}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="new-job-due"
                    className="block text-[11px] font-semibold text-zinc-300 mb-1"
                  >
                    Due date
                  </label>
                  <input
                    id="new-job-due"
                    type="date"
                    value={newEstDate}
                    onChange={(e) => setNewEstDate(e.target.value)}
                    className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div>
                  <label
                    htmlFor="new-job-warranty"
                    className="block text-[11px] font-semibold text-zinc-300 mb-1"
                  >
                    Warranty (days)
                  </label>
                  <input
                    id="new-job-warranty"
                    type="number"
                    min={0}
                    style={MONO_FONT_STYLE}
                    value={newWarrantyDays}
                    onChange={(e) => setNewWarrantyDays(e.target.value)}
                    className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="new-job-deposit"
                    className="block text-[11px] font-semibold text-zinc-300 mb-1"
                  >
                    Advance deposit ({currency})
                  </label>
                  <input
                    id="new-job-deposit"
                    type="number"
                    min={0}
                    style={MONO_FONT_STYLE}
                    value={newDeposit}
                    onChange={(e) => setNewDeposit(e.target.value)}
                    placeholder="0"
                    className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="new-job-dep-method"
                    className="block text-[11px] font-semibold text-zinc-300 mb-1"
                  >
                    Deposit payment method
                  </label>
                  <select
                    id="new-job-dep-method"
                    value={newDepositMethod}
                    onChange={(e) =>
                      setNewDepositMethod(
                        e.target.value as "cash" | "card" | "bank_transfer" | "qr"
                      )
                    }
                    className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#090a0f] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-orange-500"
                  >
                    <option value="cash">Cash</option>
                    <option value="card">Card</option>
                    <option value="bank_transfer">Bank transfer</option>
                    <option value="qr">QR Pay</option>
                  </select>
                </div>
              </div>

              {/* Warranty Return Link */}
              <div className="p-3.5 rounded-lg bg-[#090a0f] border border-zinc-800 space-y-2.5">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-300 cursor-pointer py-1">
                  <input
                    type="checkbox"
                    checked={newIsWarrantyReturn}
                    onChange={(e) => setNewIsWarrantyReturn(e.target.checked)}
                    className="w-4 h-4 accent-emerald-500"
                  />
                  <span>Warranty return (links to previous job and bills {formatLkr(0, currency)})</span>
                </label>
                {newIsWarrantyReturn && (
                  <div>
                    <label
                      htmlFor="new-job-prev-warranty"
                      className="block text-[11px] font-semibold text-zinc-300 mb-1"
                    >
                      Previous repair job
                    </label>
                    <select
                      id="new-job-prev-warranty"
                      value={newLinkedPrevJobId}
                      onChange={(e) => setNewLinkedPrevJobId(e.target.value)}
                      className="w-full h-8 px-2.5 py-1 rounded-lg bg-[#141722] border border-zinc-700 text-xs text-zinc-100"
                    >
                      <option value="">Select previous repair job...</option>
                      {jobs.map((j) => (
                        <option key={j.id} value={j.id}>
                          {j.ticketNumber} - {j.customerName} ({j.brand} {j.model})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>

            <div className="px-4 py-2.5 border-t border-zinc-700 bg-[#10121b] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsNewJobOpen(false)}
                className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingJob}
                className="h-8 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {creatingJob ? "Creating..." : "Create repair job"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ======================================================================
          CUSTOMER PICKER MODAL (REUSED EXISTING MODULE)
         ====================================================================== */}
      {customerPickerTarget !== null && (
        <CustomerPickerModal
          onClose={() => setCustomerPickerTarget(null)}
          shopId={shopId}
          selectedCustomerId={
            customerPickerTarget === "new_job"
              ? newCustomer?.customerId ?? null
              : editCustId ?? null
          }
          currentUser={auditUser}
          onSelect={(cust: SelectedCustomerSummary | null) => {
            if (!cust) {
              setCustomerPickerTarget(null);
              return;
            }
            if (customerPickerTarget === "new_job") {
              setNewCustomer(cust);
            } else if (customerPickerTarget === "edit_customer_modal") {
              setEditCustId(cust.customerId);
              setEditCustName(cust.name);
              setEditCustPhone(cust.phone);
              setEditCustEmail(cust.email || "");
            }
            setCustomerPickerTarget(null);
          }}
        />
      )}

      {/* ======================================================================
          PRINT JOB RECEIPT MODAL (REUSED EXISTING MODULE)
         ====================================================================== */}
      {receiptJob && (
        <RepairReceiptModal
          isOpen={true}
          onClose={() => setReceiptJob(null)}
          initialMode="intake"
          ticket={receiptJob}
          shopName={shopName}
          shopId={shopId}
          branchName={branchName}
          cashierName={user.displayName || user.username}
        />
      )}
    </div>
  );
}
