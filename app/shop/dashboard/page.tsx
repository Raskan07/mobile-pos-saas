"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  Menu,
  Search,
  ScanLine,
  Trash2,
  Plus,
  Minus,
  X,
  CreditCard,
  Banknote,
  Building2,
  Smartphone,
  Tag,
  CheckCircle2,
  ChevronDown,
  Clock,
  Sparkles,
  Percent,
  DollarSign,
  ArrowRight,
  ShoppingCart,
  Layers,
  LayoutGrid,
  Headphones,
  Wrench,
  Radio,
  Store,
  LogOut,
  BookOpen,
  UserPlus,
  User,
  Star,
  Bell,
  ArrowLeftRight,
  Monitor,
  Printer,
  AlertTriangle,
} from "lucide-react";
import { useShopAuth } from "@/lib/context/ShopAuthContext";
import {
  subscribeToShopNotifications,
  isNotificationReadByShop,
  isNotificationArchivedByShop,
} from "@/lib/services/notificationService";
import {
  Product,
  CartItem,
  DiscountSetting,
  LinkedRepairJobInBill,
  getCartLineKey,
} from "./posData";
import {
  calculateUnifiedBillTotals,
  type ServiceCatalogueItem,
} from "@/lib/types/serviceCatalogue";
import { subscribeToShopServices } from "@/lib/services/serviceCatalogueService";
import {
  subscribeToRepairPartsStock,
  type RepairPartStockItem,
} from "@/lib/services/repairPartsStockService";
import {
  enqueueOfflineAction,
  flushOfflineQueue,
  getOfflineQueue,
} from "@/lib/services/offlineSyncQueue";
import {
  recordRepairAdvancePayment,
  updateTerminalRepairJob,
} from "@/lib/services/repairReservationService";
import TerminalRepairWorkspace, {
  type AddRepairJobToBillPayload,
} from "@/components/repair/TerminalRepairWorkspace";
import { getProducts, getCategories } from "@/lib/services/catalogService";
import { createSaleRecord } from "@/lib/services/salesService";
import { SaleRecord } from "@/lib/types/sale";
import { Category, ProductVariant } from "@/lib/types/catalog";
import type {
  AppliedPromotion,
  Promotion,
  SalePromotionSummary,
  SalePromotionSummaryEntry,
} from "@/lib/types/promotion";
import {
  subscribeToShopPromotions,
  promotionApi,
} from "@/lib/services/promotionService";
import {
  findBestPromotionForLine,
  priceCartLines,
  roundMoney,
} from "@/lib/promotions/engine";
import {
  filterActivePhoneScannersForBranch,
  formatActivePhoneScannerLabel,
  shouldProcessPhoneScanEvent,
  type PhoneScanEventRecord,
  type PhoneScannerSessionRecord,
} from "@/lib/scanner/phoneBridgeHelpers";
import {
  consumePhoneScanEvent,
  subscribeToPendingPhoneScanEvents,
  subscribeToPhoneScannerSessions,
} from "@/lib/services/phoneScannerBridgeService";
import {
  getCachedStockSettings,
  subscribeToStockSettings,
} from "@/lib/services/stockSettingsService";
import {
  canIncreaseQuantity,
  getSellableStock,
  isProductCardOutOfStock,
  isStockBlocked,
  type StockShortage,
} from "@/lib/stock/oversellPolicy";
import ProductImage from "./ProductImage";
import PaymentModal from "./PaymentModal";
import ReceiptModal from "./ReceiptModal";
import BarcodeScannerModal from "./BarcodeScannerModal";
import NavigationView from "./NavigationView";
import CustomerPickerModal, { SelectedCustomerSummary } from "../customers/CustomerPickerModal";
import BillTransferModal from "./BillTransferModal";
import {
  PosDeviceRecord,
  BillTransferRecord,
} from "@/lib/types/billTransfer";
import {
  getOrCreateLocalDeviceIdentity,
  registerOrHeartbeatDevice,
  subscribeToShopDevices,
  subscribeToShopBillTransfers,
  updateBillTransferStatus,
  claimAndExecuteSafeUsbPrintJob,
  LocalDeviceIdentity,
} from "@/lib/services/billTransferService";
import { ShopUserNav } from "@/components/layout/ShopUserNav";
import { useRBAC } from "@/lib/rbac/useRBAC";
import { ReceiptSettings } from "@/lib/types/receiptSettings";
import { getStoredReceiptSettings, fetchReceiptSettings } from "@/lib/services/receiptSettingsService";

export default function ShopDashboardPOS() {
  const router = useRouter();
  const shopAuth = useShopAuth();
  const { hasPermission, canAccessModule } = useRBAC();

  const canCreateSales = hasPermission("sales:create");
  const canDiscount = hasPermission("sales:discount");
  const canViewMessages = canAccessModule("messages");
  const canViewSalesLedger = canAccessModule("sales_ledger");

  // Shop & Cashier data
  const shop = shopAuth?.shop || {
    shopId: "SHOP-7294",
    shopName: "HM POS Mobile Hub",
    ownerName: "Raskan",
    phone: "+1 (555) 234-8900",
    address: "142 Tech Avenue, Suite 4B",
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const user = shopAuth?.user || {
    uid: "usr-cashier-01",
    shopId: shop.shopId,
    username: "raskan",
    displayName: "Raskan",
    email: "cashier@hmpos.local",
    role: "cashier",
    isActive: true,
    createdAt: Date.now(),
  };

  const activeBranchId = shopAuth?.activeBranchId || shopAuth?.user?.primaryBranchId || "main";
  const activeBranchName = shopAuth?.activeBranchName || "Main Store";

  // Shop Tax & Currency settings (Default taxRate = 0%, currency = LKR)
  const [receiptSettings, setReceiptSettings] = useState<ReceiptSettings>(() =>
    getStoredReceiptSettings(shop.shopId, shop.shopName)
  );

  useEffect(() => {
    if (!shop?.shopId) return;
    const syncSettings = () => {
      const stored = getStoredReceiptSettings(shop.shopId, shop.shopName);
      setReceiptSettings(stored);
      fetchReceiptSettings(shop.shopId, shop.shopName).then(setReceiptSettings);
    };
    syncSettings();
    window.addEventListener("focus", syncSettings);
    return () => window.removeEventListener("focus", syncSettings);
  }, [shop?.shopId, shop?.shopName]);

  const currency = receiptSettings.currency || "LKR";
  const taxRatePct = receiptSettings.taxRate ?? 0;
  const taxLabel = receiptSettings.taxName || "Tax";

  // Live Unread Notifications Count for Shop Header
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  useEffect(() => {
    if (!shop?.shopId) return;
    const unsub = subscribeToShopNotifications(shop.shopId, (items) => {
      const unread = items.filter(
        (n) =>
          !isNotificationArchivedByShop(n, shop.shopId) &&
          !isNotificationReadByShop(n, shop.shopId)
      ).length;
      setUnreadNotificationsCount(unread);
    });
    return () => unsub();
  }, [shop?.shopId]);

  // State
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  // Clean cart initialized without any mock items
  const [cart, setCart] = useState<CartItem[]>([]);

  // Discount configuration: Group Discount ("group") or Each Product Discount ("item")
  const [discountSetting, setDiscountSetting] = useState<DiscountSetting>({
    type: "fixed",
    value: 0,
    scope: "group",
  });
  const [isDiscountPopoverOpen, setIsDiscountPopoverOpen] = useState(false);
  const [discountInputValue, setDiscountInputValue] = useState<string>("0");
  const [editingItemDiscountId, setEditingItemDiscountId] = useState<string | null>(null);
  const [itemDiscountInput, setItemDiscountInput] = useState<string>("");
  const [itemDiscountMode, setItemDiscountMode] = useState<"percentage" | "fixed">("fixed");

  // Selected quick payment method
  const [selectedQuickPayment, setSelectedQuickPayment] = useState<
    "cash" | "card" | "bank" | "mobile"
  >("cash");
  const [inlineCashTendered, setInlineCashTendered] = useState<string>("");

  // Modals & Navigation Views
  const [isNavOpen, setIsNavOpen] = useState(false);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isBarcodeModalOpen, setIsBarcodeModalOpen] = useState(false);
  const [isReceiptOpen, setIsReceiptOpen] = useState(false);
  const [isCustomerPickerOpen, setIsCustomerPickerOpen] = useState(false);
  const [customerModalInitialMode, setCustomerModalInitialMode] = useState<"search" | "add">("search");
  const [selectedCustomer, setSelectedCustomer] = useState<SelectedCustomerSummary | null>(null);
  const [isBillTransferModalOpen, setIsBillTransferModalOpen] = useState(false);

  // Device Management & Inter-Machine Bill Transfer State
  const [shopDevices, setShopDevices] = useState<PosDeviceRecord[]>([]);
  const [incomingTransfers, setIncomingTransfers] = useState<BillTransferRecord[]>([]);
  const [transferToast, setTransferToast] = useState<string | null>(null);

  // Real-Time Mobile Phone Barcode Scanner Bridge State
  const [rawPhoneScannerSessions, setRawPhoneScannerSessions] = useState<
    PhoneScannerSessionRecord[]
  >([]);
  const [phonePresenceClockMs, setPhonePresenceClockMs] = useState<number>(() => Date.now());
  const [receivePhoneScans, setReceivePhoneScans] = useState(true);
  const [isPhoneScannerPopoverOpen, setIsPhoneScannerPopoverOpen] = useState(false);
  const phoneScannerPopoverRef = useRef<HTMLDivElement | null>(null);
  const terminalStartedAtRef = useRef<number>(Date.now());
  const processedPhoneScanIdsRef = useRef<Set<string>>(new Set());
  const handleIncomingPhoneScanRef = useRef<(event: PhoneScanEventRecord) => void>(() => {});
  const [localDevice, setLocalDevice] = useState<LocalDeviceIdentity>(() => ({
    deviceId: `DEV-${shop.shopId}-INIT`,
    shopId: shop.shopId,
    friendlyName: "Front Counter",
    deviceRole: "front_counter",
    locationLabel: "Main Checkout Counter",
    usbPrintAgentEnabled: true,
    usbPrinterFriendlyName: "USB Thermal Receipt Printer (80mm)",
    usbAgentPort: 9100,
    usbPaperWidth: "80mm",
    autoPrintIncomingTransfers: true,
    autoAcceptIncomingTransfers: false,
  }));

  useEffect(() => {
    if (!shop?.shopId) return;
    const identity = getOrCreateLocalDeviceIdentity(
      shop.shopId,
      user?.displayName || user?.username || "Cashier"
    );
    setLocalDevice(identity);

    const operator = {
      userId: user?.uid || "cashier",
      displayName: user?.displayName || user?.username || "Cashier",
      role: user?.role || "cashier",
    };

    registerOrHeartbeatDevice(
      shop.shopId,
      activeBranchId,
      activeBranchName,
      operator,
      identity
    ).catch(() => {});

    const hbTimer = setInterval(() => {
      registerOrHeartbeatDevice(
        shop.shopId,
        activeBranchId,
        activeBranchName,
        operator
      ).catch(() => {});
    }, 60 * 1000);

    const unsubDevices = subscribeToShopDevices(shop.shopId, setShopDevices);

    // Check if user clicked "Load to POS" from Settings -> Bill Transfer Logs
    if (typeof window !== "undefined") {
      try {
        const pendingLoadKey = `skyfox_pending_transfer_load_${shop.shopId}`;
        const rawPending = sessionStorage.getItem(pendingLoadKey);
        if (rawPending) {
          sessionStorage.removeItem(pendingLoadKey);
          const parsedTransfer = JSON.parse(rawPending) as BillTransferRecord;
          if (parsedTransfer && Array.isArray(parsedTransfer.cartItems)) {
            setCart(parsedTransfer.cartItems);
            if (parsedTransfer.discountSetting) {
              setDiscountSetting(parsedTransfer.discountSetting);
              setDiscountInputValue(String(parsedTransfer.discountSetting.value || 0));
            }
            if (parsedTransfer.customer) {
              setSelectedCustomer({
                customerId: parsedTransfer.customer.customerId,
                name: parsedTransfer.customer.name,
                phone: parsedTransfer.customer.phone,
                email: parsedTransfer.customer.email,
                pointsBalance: parsedTransfer.customer.pointsBalance || 0,
              });
            }
            setTransferToast(
              `Loaded transferred bill ${parsedTransfer.transferCode} from ${parsedTransfer.sourceDeviceName}`
            );
            setTimeout(() => setTransferToast(null), 4000);
          }
        }
      } catch {}
    }

    return () => {
      clearInterval(hbTimer);
      unsubDevices();
    };
  }, [shop?.shopId, activeBranchId, activeBranchName, user?.uid, user?.displayName, user?.username, user?.role]);

  // Real-time listener for incoming bill transfers targeted at this machine
  useEffect(() => {
    if (!shop?.shopId || !localDevice?.deviceId) return;

    const unsub = subscribeToShopBillTransfers(shop.shopId, (allTransfers) => {
      const myIncoming = allTransfers.filter(
        (t) =>
          t.targetDeviceId === localDevice.deviceId &&
          (t.status === "pending" || t.status === "delivered")
      );
      setIncomingTransfers(myIncoming);

      myIncoming.forEach((trf) => {
        if (trf.status === "pending") {
          updateBillTransferStatus(shop.shopId, trf.id, "delivered").catch(() => {});
        }
      });
    });

    return () => unsub();
  }, [shop?.shopId, localDevice?.deviceId]);

  const handleApproveAndPrintIncomingTransfer = async (trf: BillTransferRecord) => {
    // 1. Load transferred bill items & totals into the receiving machine's cart
    setCart(trf.cartItems || []);
    if (trf.discountSetting) {
      setDiscountSetting(trf.discountSetting);
      setDiscountInputValue(String(trf.discountSetting.value || 0));
    }
    if (trf.preferredPaymentMethod) {
      setSelectedQuickPayment(trf.preferredPaymentMethod);
    }
    if (trf.customer) {
      setSelectedCustomer({
        customerId: trf.customer.customerId,
        name: trf.customer.name,
        phone: trf.customer.phone,
        email: trf.customer.email,
        pointsBalance: trf.customer.pointsBalance || 0,
      });
    }

    // 2. Mark transfer as accepted by receiving user
    await updateBillTransferStatus(shop.shopId, trf.id, "accepted", {
      userId: user?.uid || "cashier",
      displayName: user?.displayName || user?.username || "Cashier",
    });

    // 3. Execute idempotent Safe USB Print Queue job (prevents duplicate prints)
    const jobId = trf.printJobId || `pjob_${shop.shopId}_${trf.id}`;
    await claimAndExecuteSafeUsbPrintJob(
      shop.shopId,
      localDevice.deviceId,
      jobId,
      trf,
      localDevice.usbAgentPort
    ).catch(() => {});

    // 4. Open Printable Receipt Modal so receiving user immediately gets into print
    setPersistedSale(null);
    setReceiptData({
      method: (trf.preferredPaymentMethod || "cash").toUpperCase(),
      tendered: trf.grandTotal,
      change: 0,
    });
    setIsReceiptOpen(true);

    setTransferToast(
      `Approved ${trf.transferCode} from ${trf.sourceDeviceName} • Ready to Print`
    );
    setTimeout(() => setTransferToast(null), 4000);
  };

  const handleAcceptIncomingTransfer = async (trf: BillTransferRecord) => {
    setCart(trf.cartItems || []);
    if (trf.discountSetting) {
      setDiscountSetting(trf.discountSetting);
      setDiscountInputValue(String(trf.discountSetting.value || 0));
    }
    if (trf.preferredPaymentMethod) {
      setSelectedQuickPayment(trf.preferredPaymentMethod);
    }
    if (trf.customer) {
      setSelectedCustomer({
        customerId: trf.customer.customerId,
        name: trf.customer.name,
        phone: trf.customer.phone,
        email: trf.customer.email,
        pointsBalance: trf.customer.pointsBalance || 0,
      });
    }
    await updateBillTransferStatus(shop.shopId, trf.id, "accepted", {
      userId: user?.uid || "cashier",
      displayName: user?.displayName || user?.username || "Cashier",
    });
    if (trf.transferMode === "load_and_checkout") {
      setIsPaymentModalOpen(true);
    }
    setTransferToast(
      `Bill ${trf.transferCode} from ${trf.sourceDeviceName} loaded into cart`
    );
    setTimeout(() => setTransferToast(null), 3500);
  };

  const handleRejectIncomingTransfer = async (trf: BillTransferRecord) => {
    await updateBillTransferStatus(shop.shopId, trf.id, "rejected", {
      userId: user?.uid || "cashier",
      displayName: user?.displayName || user?.username || "Cashier",
    });
  };

  // Global POS Billing Keyboard Shortcuts:
  // - Alt + C or F2: Quick Add Customer directly
  // - Alt + A: Open Customer Search / Attach
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept if full-screen modals are open
      if (isPaymentModalOpen || isReceiptOpen || isBarcodeModalOpen) return;

      // Shortcut: Alt + C or F2 -> Quick Add Customer
      if ((e.altKey && (e.key === "c" || e.key === "C")) || e.key === "F2") {
        e.preventDefault();
        setCustomerModalInitialMode("add");
        setIsCustomerPickerOpen(true);
        return;
      }

      // Shortcut: Alt + A -> Search/Attach Customer
      if (e.altKey && (e.key === "a" || e.key === "A")) {
        e.preventDefault();
        setCustomerModalInitialMode("search");
        setIsCustomerPickerOpen(true);
        return;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isPaymentModalOpen, isReceiptOpen, isBarcodeModalOpen]);
  const [persistedSale, setPersistedSale] = useState<SaleRecord | null>(null);
  const [isSavingSale, setIsSavingSale] = useState(false);
  const [receiptData, setReceiptData] = useState<{
    method: string;
    tendered: number;
    change: number;
  }>({ method: "Cash", tendered: 0, change: 0 });

  // Status indicators
  const [isOnline, setIsOnline] = useState(true);
  const [currentDateTime, setCurrentDateTime] = useState<string>("");
  const [addedAnimationId, setAddedAnimationId] = useState<string | null>(null);

  // Dynamic Shop Data strictly from Firebase filtered by active shop ID
  const [shopCategories, setShopCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState<boolean>(true);
  const [catalogRefreshNonce, setCatalogRefreshNonce] = useState<number>(0);
  const [shopServices, setShopServices] = useState<ServiceCatalogueItem[]>([]);
  const [shopPromotions, setShopPromotions] = useState<Promotion[]>([]);
  const [promoClockMs, setPromoClockMs] = useState<number>(() => Date.now());
  const [variantPickerProduct, setVariantPickerProduct] = useState<Product | null>(null);
  const [allowNegativeStock, setAllowNegativeStock] = useState<boolean>(false);
  const [stockAlertToast, setStockAlertToast] = useState<string | null>(null);
  const stockAlertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Unified Terminal Mode ("billing" | "repair") remembered per shop + branch + user
  const [terminalMode, setTerminalMode] = useState<"billing" | "repair">("billing");
  const [catalogTab, setCatalogTab] = useState<"products" | "services">("products");
  const [linkedRepairJobs, setLinkedRepairJobs] = useState<LinkedRepairJobInBill[]>([]);
  const [isCustomServiceOpen, setIsCustomServiceOpen] = useState(false);
  const [customServiceName, setCustomServiceName] = useState("");
  const [customServicePrice, setCustomServicePrice] = useState("");
  const [customServicePartsCost, setCustomServicePartsCost] = useState("");
  const [customServiceRepairPartId, setCustomServiceRepairPartId] = useState("");
  const [customServiceTaxable, setCustomServiceTaxable] = useState(true);
  const [shopRepairParts, setShopRepairParts] = useState<RepairPartStockItem[]>([]);
  const [editingPriceLineKey, setEditingPriceLineKey] = useState<string | null>(null);
  const [editingPriceInput, setEditingPriceInput] = useState<string>("");
  const [offlinePendingCount, setOfflinePendingCount] = useState<number>(0);

  const terminalModeStorageKey = `skyfox_terminal_mode_${shop?.shopId || "DEFAULT"}_${
    activeBranchId || "main"
  }_${user?.uid || "user"}`;

  // Restore saved terminal mode per branch and per user
  useEffect(() => {
    if (typeof window === "undefined" || !shop?.shopId || !user?.uid) return;
    try {
      const saved = localStorage.getItem(terminalModeStorageKey);
      setTerminalMode(saved === "repair" ? "repair" : "billing");
    } catch {
      setTerminalMode("billing");
    }
  }, [terminalModeStorageKey, shop?.shopId, user?.uid]);

  const switchTerminalMode = (nextMode: "billing" | "repair") => {
    setTerminalMode(nextMode);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(terminalModeStorageKey, nextMode);
      } catch {
        // ignore storage quota
      }
    }
  };

  // Subscribe to shop & branch Service Catalogue + Repair Parts Stock
  useEffect(() => {
    if (!shop?.shopId) return;
    const unsubServices = subscribeToShopServices(shop.shopId, activeBranchId, setShopServices);
    const unsubParts = subscribeToRepairPartsStock(
      shop.shopId,
      activeBranchId,
      setShopRepairParts
    );
    return () => {
      unsubServices();
      unsubParts();
    };
  }, [shop?.shopId, activeBranchId]);

  const repairPartsById = useMemo(() => {
    const map = new Map<string, RepairPartStockItem>();
    for (const rp of shopRepairParts) map.set(rp.id, rp);
    return map;
  }, [shopRepairParts]);

  const getCartUsedRepairPartQty = (partId: string, currentCart: CartItem[]) =>
    currentCart.reduce((sum, item) => {
      if (item.lineType === "service" && item.linkedRepairPartId === partId) {
        return sum + item.quantity * Math.max(1, Number(item.linkedRepairPartQty) || 1);
      }
      if (item.lineType !== "service" && item.product.id === partId && !item.repairPartUsageId) {
        return sum + item.quantity;
      }
      return sum;
    }, 0);

  // Monitor & auto-flush offline queue when terminal returns Online
  useEffect(() => {
    if (!shop?.shopId || !user?.uid) return;
    const queued = getOfflineQueue(shop.shopId, activeBranchId);
    setOfflinePendingCount(queued.length);
    if (!isOnline || queued.length === 0) return;

    const auditUser = {
      userId: user.uid,
      username: user.username,
      role: user.role,
      displayName: user.displayName || user.username,
    };

    void flushOfflineQueue(shop.shopId, activeBranchId, async (action) => {
      if (action.type === "REPAIR_STATUS_UPDATE") {
        await updateTerminalRepairJob(shop.shopId, String(action.payload.ticketId), auditUser, {
          status: action.payload.status as any,
          statusReason: action.payload.reason ? String(action.payload.reason) : undefined,
        });
      } else if (action.type === "REPAIR_DIAGNOSIS_SAVE") {
        await updateTerminalRepairJob(shop.shopId, String(action.payload.ticketId), auditUser, {
          diagnosisNotes: String(action.payload.diagnosisNotes || ""),
        });
      } else if (action.type === "REPAIR_PAYMENT_RECORD") {
        await recordRepairAdvancePayment(
          shop.shopId,
          activeBranchId,
          String(action.payload.ticketId),
          auditUser,
          {
            amount: Number(action.payload.amount) || 0,
            paymentMethod: (action.payload.paymentMethod as any) || "cash",
          }
        );
      } else if (action.type === "SALE_CHECKOUT") {
        const res = await fetch("/api/sales", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(action.payload),
        });
        if (!res.ok) {
          const j = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(j.error || "Offline sale sync failed");
        }
      }
    }).then(({ syncedCount, remaining }) => {
      setOfflinePendingCount(remaining.length);
      if (syncedCount > 0) {
        setTransferToast(`Synced ${syncedCount} offline change${syncedCount === 1 ? "" : "s"}.`);
        setTimeout(() => setTransferToast(null), 4000);
        setCatalogRefreshNonce((n) => n + 1);
      }
    });
  }, [isOnline, shop?.shopId, activeBranchId, user?.uid, user?.username, user?.role, user?.displayName]);

  const notifyStockLimit = (message: string) => {
    setStockAlertToast(message);
    if (stockAlertTimerRef.current) clearTimeout(stockAlertTimerRef.current);
    stockAlertTimerRef.current = setTimeout(() => setStockAlertToast(null), 4000);
  };

  // Real-time Stock Settings listener (shop default + branch override; default allowNegativeStock = false)
  useEffect(() => {
    if (!shop?.shopId) return;
    const cached = getCachedStockSettings(shop.shopId, activeBranchId);
    setAllowNegativeStock(Boolean(cached.allowNegativeStock));
    const unsub = subscribeToStockSettings(shop.shopId, activeBranchId, (settings) => {
      setAllowNegativeStock(Boolean(settings.allowNegativeStock));
    });
    return () => unsub();
  }, [shop?.shopId, activeBranchId]);

  // Real-time shop-scoped promotions listener + 15s schedule tick
  useEffect(() => {
    if (!shop?.shopId) return;
    const unsub = subscribeToShopPromotions(shop.shopId, setShopPromotions);
    const timer = setInterval(() => setPromoClockMs(Date.now()), 15_000);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, [shop?.shopId]);

  // Active Mobile Phone Barcode Scanners for this Shop & Branch
  const activePhoneScanners = useMemo(
    () =>
      filterActivePhoneScannersForBranch(
        rawPhoneScannerSessions,
        activeBranchId,
        phonePresenceClockMs
      ),
    [rawPhoneScannerSessions, activeBranchId, phonePresenceClockMs]
  );

  const activePhoneScannerLabel = useMemo(
    () => formatActivePhoneScannerLabel(activePhoneScanners),
    [activePhoneScanners]
  );

  // Close phone scanner popover on outside click
  useEffect(() => {
    if (!isPhoneScannerPopoverOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (
        phoneScannerPopoverRef.current &&
        !phoneScannerPopoverRef.current.contains(e.target as Node)
      ) {
        setIsPhoneScannerPopoverOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [isPhoneScannerPopoverOpen]);

  // Real-time Phone Scanner Presence & Incoming Scanned Product Stream
  useEffect(() => {
    if (!shop?.shopId) return;
    const unsubSessions = subscribeToPhoneScannerSessions(
      shop.shopId,
      setRawPhoneScannerSessions
    );
    const presenceTick = setInterval(() => setPhonePresenceClockMs(Date.now()), 10_000);

    const unsubEvents = subscribeToPendingPhoneScanEvents(shop.shopId, (pendingEvents) => {
      for (const evt of pendingEvents) {
        handleIncomingPhoneScanRef.current(evt);
      }
    });

    return () => {
      unsubSessions();
      unsubEvents();
      clearInterval(presenceTick);
    };
  }, [shop?.shopId]);

  useEffect(() => {
    if (!shop?.shopId) return;
    let isMounted = true;

    async function loadShopCatalog() {
      setIsLoadingCatalog(true);
      try {
        const [cats, firestoreItems] = await Promise.all([
          getCategories(shop.shopId, activeBranchId),
          getProducts(shop.shopId, undefined, undefined, activeBranchId),
        ]);

        if (!isMounted) return;
        setShopCategories(cats);

        const mapped: Product[] = firestoreItems.map((item) => ({
          id: item.id,
          name: item.name,
          specs: [item.brand, item.unit].filter(Boolean).join(" • "),
          price: item.sellingPrice,
          category: item.categoryId || "",
          categoryName: item.categoryName || "",
          subcategoryId: item.subcategoryId,
          barcode: item.barcode || item.sku,
          stock: item.stockQuantity ?? 0,
          reservedStock: item.reservedQuantity ?? 0,
          imageUrl: item.images && item.images.length > 0 ? item.images[0] : undefined,
          badge: item.brand,
          // Immutable product snapshot fields
          sku: item.sku || item.barcode || "",
          costPrice: item.costPrice ?? 0,
          unit: item.unit || "pcs",
          brand: item.brand || "",
          brandId: item.brandId || "",
          hasVariants: Boolean(item.hasVariants && item.variants && item.variants.length > 0),
          variants: item.variants || [],
        }));
        setProducts(mapped);
      } catch (err) {
        console.error("[DashboardPOS] Error loading shop products from Firebase:", err);
      } finally {
        if (isMounted) setIsLoadingCatalog(false);
      }
    }

    loadShopCatalog();
    return () => {
      isMounted = false;
    };
  }, [shop?.shopId, activeBranchId, catalogRefreshNonce]);

  // Filtered products strictly from active shop's Firebase catalog
  const filteredProducts = useMemo(() => {
    return products.filter((prod) => {
      const matchesCategory =
        !selectedCategory ||
        selectedCategory === "all" ||
        prod.category === selectedCategory ||
        prod.categoryName?.toLowerCase() === selectedCategory.toLowerCase();

      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        prod.name.toLowerCase().includes(q) ||
        prod.specs.toLowerCase().includes(q) ||
        prod.barcode.toLowerCase().includes(q) ||
        (prod.badge && prod.badge.toLowerCase().includes(q));

      return matchesCategory && matchesSearch;
    });
  }, [products, selectedCategory, searchQuery]);

  // Filtered services from active shop's Service Catalogue
  const filteredServices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return shopServices.filter((svc) => {
      if (svc.active === false) return false;
      if (!q) return true;
      return (
        svc.name.toLowerCase().includes(q) ||
        svc.category.toLowerCase().includes(q) ||
        (svc.description && svc.description.toLowerCase().includes(q))
      );
    });
  }, [shopServices, searchQuery]);

  // Live real-time clock
  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setCurrentDateTime(
        now.toLocaleString("en-US", {
          weekday: "short",
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      );
    };
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, []);


  // Resolve live sellable stock (`stock - reservedStock`) for a product cart line
  const getLiveStockForCartItem = (item: CartItem): number => {
    if (item.lineType === "service") return Number.MAX_SAFE_INTEGER;
    if (item.repairPartUsageId) return item.quantity; // Reserved specifically for this repair job
    const liveProd = products.find((p) => p.id === item.product.id);
    if (!liveProd) return getSellableStock(item.product.stock, item.product.reservedStock);
    if (item.variantId && liveProd.variants && liveProd.variants.length > 0) {
      const liveVariant = liveProd.variants.find((v) => v.id === item.variantId);
      if (liveVariant) {
        return getSellableStock(liveVariant.stockQuantity, liveVariant.reservedQuantity);
      }
    }
    return getSellableStock(liveProd.stock, liveProd.reservedStock);
  };

  // Add a Service Catalogue item to the Current Bill
  // If linked to a Repair Parts Stock item, validates & tracks that part's live stock and cost.
  const addServiceToCart = (svc: ServiceCatalogueItem) => {
    const lineKey = `svc__${svc.id}`;
    const linkedPart = svc.repairPartId ? repairPartsById.get(svc.repairPartId) : undefined;
    const partQtyPerSvc = Math.max(1, Math.floor(Number(svc.repairPartQty) || 1));

    if (svc.repairPartId && !allowNegativeStock) {
      const avail = linkedPart
        ? getSellableStock(linkedPart.stockQuantity, linkedPart.reservedQuantity)
        : 0;
      const alreadyUsed = getCartUsedRepairPartQty(svc.repairPartId, cart);
      if (alreadyUsed + partQtyPerSvc > avail) {
        notifyStockLimit(
          `Insufficient Repair Parts Stock for "${
            linkedPart?.name || svc.repairPartName || svc.name
          }" (available: ${Math.max(0, avail)}).`
        );
        return;
      }
    }

    const livePartsCost = linkedPart
      ? Math.round(linkedPart.costPrice * partQtyPerSvc * 100) / 100
      : Math.max(0, Number(svc.partsCost) || 0);

    const svcProduct: Product = {
      id: svc.id,
      name: svc.name,
      specs: svc.estimatedDurationMinutes
        ? `${svc.category} • ~${svc.estimatedDurationMinutes} min`
        : svc.category,
      price: svc.defaultPrice,
      category: svc.category,
      categoryName: svc.category,
      barcode: "",
      stock: 999999,
      sku: "SVC",
      costPrice: livePartsCost,
      unit: "service",
    };

    setCart((prev) => {
      const existing = prev.find(
        (item) => getCartLineKey(item.product.id, item.variantId, item.lineKey) === lineKey
      );
      if (existing) {
        return prev.map((item) =>
          getCartLineKey(item.product.id, item.variantId, item.lineKey) === lineKey
            ? { ...item, quantity: item.quantity + 1 }
            : item
        );
      }
      return [
        ...prev,
        {
          lineType: "service",
          lineKey,
          serviceId: svc.id,
          ...(svc.repairPartId
            ? {
                linkedRepairPartId: svc.repairPartId,
                linkedRepairPartName: linkedPart?.name || svc.repairPartName || "",
                linkedRepairPartSku: linkedPart?.sku || svc.repairPartSku || "",
                linkedRepairPartQty: partQtyPerSvc,
              }
            : {}),
          taxable: svc.taxable !== false,
          estimatedDurationMinutes: svc.estimatedDurationMinutes,
          product: svcProduct,
          quantity: 1,
        },
      ];
    });
  };

  // Add a one-off Custom Service line from the quick modal
  const handleAddCustomService = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = customServiceName.trim();
    if (!cleanName) return;
    const price = Math.max(0, Number(customServicePrice) || 0);
    const linkedPart = customServiceRepairPartId
      ? repairPartsById.get(customServiceRepairPartId)
      : undefined;

    if (customServiceRepairPartId && !allowNegativeStock) {
      const avail = linkedPart
        ? getSellableStock(linkedPart.stockQuantity, linkedPart.reservedQuantity)
        : 0;
      const alreadyUsed = getCartUsedRepairPartQty(customServiceRepairPartId, cart);
      if (alreadyUsed + 1 > avail) {
        notifyStockLimit(
          `Insufficient Repair Parts Stock for "${
            linkedPart?.name || "selected part"
          }" (available: ${Math.max(0, avail)}).`
        );
        return;
      }
    }

    const partsCost = linkedPart
      ? linkedPart.costPrice
      : Math.max(0, Number(customServicePartsCost) || 0);
    const id = `svc_custom_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const lineKey = `svc__${id}`;
    setCart((prev) => [
      ...prev,
      {
        lineType: "service",
        lineKey,
        ...(linkedPart
          ? {
              linkedRepairPartId: linkedPart.id,
              linkedRepairPartName: linkedPart.name,
              linkedRepairPartSku: linkedPart.sku,
              linkedRepairPartQty: 1,
            }
          : {}),
        taxable: customServiceTaxable,
        product: {
          id,
          name: cleanName,
          specs: customServiceTaxable ? "Custom Service • Taxable" : "Custom Service • Tax Exempt",
          price,
          category: "Custom Service",
          categoryName: "Custom Service",
          barcode: "",
          stock: 999999,
          sku: "SVC",
          costPrice: partsCost,
          unit: "service",
        },
        quantity: 1,
      },
    ]);
    setCustomServiceName("");
    setCustomServicePrice("");
    setCustomServicePartsCost("");
    setCustomServiceRepairPartId("");
    setCustomServiceTaxable(true);
    setIsCustomServiceOpen(false);
  };

  // Override unit price on any service line directly in the Current Bill
  const updateLineCustomPrice = (targetLineKey: string, newPrice: number) => {
    const clean = Math.max(0, Number(newPrice) || 0);
    setCart((prev) =>
      prev.map((item) =>
        getCartLineKey(item.product.id, item.variantId, item.lineKey) === targetLineKey
          ? { ...item, customPrice: clean }
          : item
      )
    );
  };

  // Add to Bill from Repair Workspace: pushes service lines + reserved parts + advance payment deduction
  // and switches cleanly back to Billing with customer attached!
  const handleAddRepairJobToBill = ({
    job,
    serviceLines,
    reservedParts,
    diagnosisFeeLine,
  }: AddRepairJobToBillPayload) => {
    if (job.finalSaleId) {
      notifyStockLimit(`Repair job ${job.ticketNumber} has already been billed.`);
      return;
    }
    if (linkedRepairJobs.some((l) => l.jobId === job.id)) {
      notifyStockLimit(`Repair job ${job.ticketNumber} is already in the Current Bill.`);
      return;
    }

    const incomingLines: CartItem[] = [];

    if (diagnosisFeeLine && diagnosisFeeLine.amount > 0) {
      const id = `svc_diag_${job.id}`;
      incomingLines.push({
        lineType: "service",
        lineKey: `rep_diag__${job.id}`,
        taxable: false,
        repairJobId: job.id,
        repairJobNumber: job.ticketNumber,
        product: {
          id,
          name: diagnosisFeeLine.name,
          specs: `${job.ticketNumber} • Diagnosis Fee`,
          price: diagnosisFeeLine.amount,
          category: "Repair Service",
          categoryName: "Repair Service",
          barcode: "",
          stock: 999999,
          sku: "SVC-DIAG",
          costPrice: 0,
          unit: "service",
        },
        quantity: 1,
      });
    } else {
      for (const sl of serviceLines) {
        const unitPrice = job.isWarrantyRework || sl.isWarrantyZero ? 0 : sl.unitPrice;
        incomingLines.push({
          lineType: "service",
          lineKey: `rep_svc__${job.id}__${sl.id}`,
          serviceId: sl.serviceId,
          ...(sl.linkedRepairPartId
            ? {
                linkedRepairPartId: sl.linkedRepairPartId,
                linkedRepairPartName: sl.linkedRepairPartName,
                linkedRepairPartSku: sl.linkedRepairPartSku,
                linkedRepairPartQty: Math.max(1, Number(sl.linkedRepairPartQty) || 1),
              }
            : {}),
          taxable: sl.taxable !== false,
          estimatedDurationMinutes: sl.estimatedDurationMinutes,
          repairJobId: job.id,
          repairJobNumber: job.ticketNumber,
          isWarrantyZero: Boolean(job.isWarrantyRework || sl.isWarrantyZero),
          product: {
            id: sl.serviceId || `svc_${job.id}_${sl.id}`,
            name: sl.name,
            specs: `${job.ticketNumber} • ${job.brand} ${job.model}`,
            price: unitPrice,
            category: "Repair Service",
            categoryName: "Repair Service",
            barcode: "",
            stock: 999999,
            sku: "SVC-REP",
            costPrice: Math.max(0, Number(sl.partsCost) || 0),
            unit: "service",
          },
          quantity: Math.max(1, sl.quantity || 1),
        });
      }

      for (const part of reservedParts) {
        const unitPrice = job.isWarrantyRework ? 0 : part.unitSellingPrice;
        const matchedProd = products.find((p) => p.id === part.productId);
        incomingLines.push({
          lineType: "product",
          lineKey: `rep_part__${job.id}__${part.id}`,
          taxable: true,
          repairJobId: job.id,
          repairJobNumber: job.ticketNumber,
          repairPartUsageId: part.id,
          isWarrantyZero: Boolean(job.isWarrantyRework),
          variant: part.variantLabel,
          variantId: part.variantId,
          product: {
            id: part.productId,
            name: part.productName,
            specs: `${job.ticketNumber} • Reserved Part`,
            price: unitPrice,
            category: matchedProd?.category || "Spare Parts",
            categoryName: matchedProd?.categoryName || "Spare Parts",
            barcode: matchedProd?.barcode || part.sku || "",
            stock: matchedProd?.stock ?? part.quantity,
            reservedStock: matchedProd?.reservedStock ?? part.quantity,
            sku: part.sku || matchedProd?.sku || "PART",
            costPrice: part.unitCost ?? matchedProd?.costPrice ?? 0,
            unit: matchedProd?.unit || "pcs",
            imageUrl: matchedProd?.imageUrl,
          },
          quantity: Math.max(1, part.quantity || 1),
        });
      }

      // If job had no explicit service/part lines yet (e.g. flat warranty or flat estimate), add a single service line
      if (incomingLines.length === 0) {
        const flatPrice = job.isWarrantyRework ? 0 : Math.max(0, job.estimatedCost || 0);
        incomingLines.push({
          lineType: "service",
          lineKey: `rep_flat__${job.id}`,
          taxable: true,
          repairJobId: job.id,
          repairJobNumber: job.ticketNumber,
          isWarrantyZero: Boolean(job.isWarrantyRework),
          product: {
            id: `svc_rep_${job.id}`,
            name: `Repair Service — ${job.brand} ${job.model}`,
            specs: `${job.ticketNumber} • ${(job.reportedFaults || []).join(", ")}`,
            price: flatPrice,
            category: "Repair Service",
            categoryName: "Repair Service",
            barcode: "",
            stock: 999999,
            sku: "SVC-REP",
            costPrice: Math.max(0, Number(job.internalPartsCost) || 0),
            unit: "service",
          },
          quantity: 1,
        });
      }
    }

    setCart((prev) => [...prev, ...incomingLines]);
    setLinkedRepairJobs((prev) => [
      ...prev,
      {
        jobId: job.id,
        jobNumber: job.ticketNumber,
        deviceLabel: `${job.brand} ${job.model}`,
        customerId: job.customerId,
        customerName: job.customerName,
        customerPhone: job.customerPhone,
        advancePaid: Math.max(0, Number(job.depositPaid) || 0),
        isWarrantyRework: job.isWarrantyRework,
      },
    ]);

    // Attach customer automatically to the unified bill
    if (job.customerName) {
      setSelectedCustomer({
        customerId: job.customerId || `rep_cust_${job.id}`,
        name: job.customerName,
        phone: job.customerPhone || "",
        email: job.customerEmail,
        pointsBalance: 0,
      });
    }

    // Switch back to Billing smoothly so cashier can also add ordinary products (e.g. back cover)
    switchTerminalMode("billing");
    setTransferToast(
      `Added ${job.ticketNumber} (${incomingLines.length} line${
        incomingLines.length === 1 ? "" : "s"
      }) to Current Bill.`
    );
    setTimeout(() => setTransferToast(null), 4000);
  };

  // Cart operations (supports both single products and specific product variants)
  const addProductOrVariantToCart = (product: Product, chosenVariant?: ProductVariant) => {
    const variantId = chosenVariant?.id || product.variantId;
    const variantLabel = chosenVariant
      ? [chosenVariant.size, chosenVariant.color].filter(Boolean).join(" / ") || chosenVariant.sku
      : product.variant;
    const availableStock = chosenVariant
      ? getSellableStock(chosenVariant.stockQuantity, chosenVariant.reservedQuantity)
      : getSellableStock(product.stock, product.reservedStock);

    const targetKey = getCartLineKey(product.id, variantId);
    const existingLine = cart.find(
      (item) =>
        item.lineType !== "service" &&
        !item.repairPartUsageId &&
        getCartLineKey(item.product.id, item.variantId, item.lineKey) === targetKey
    );
    const existingQty = existingLine ? existingLine.quantity : 0;

    if (!allowNegativeStock) {
      if (availableStock <= 0) {
        notifyStockLimit(
          `${product.name}${variantLabel ? ` (${variantLabel})` : ""} is out of stock.`
        );
        return;
      }
      if (!canIncreaseQuantity(existingQty, availableStock, allowNegativeStock, 1)) {
        notifyStockLimit(
          `Only ${availableStock} in stock for ${product.name}${
            variantLabel ? ` (${variantLabel})` : ""
          }.`
        );
        return;
      }
    }

    setAddedAnimationId(product.id);
    setTimeout(() => setAddedAnimationId(null), 300);

    const lineProduct: Product = chosenVariant
      ? {
          ...product,
          price: chosenVariant.sellingPrice,
          costPrice: chosenVariant.costPrice ?? product.costPrice,
          sku: chosenVariant.sku || product.sku,
          barcode: chosenVariant.barcode || product.barcode,
          stock: chosenVariant.stockQuantity ?? product.stock,
          reservedStock: chosenVariant.reservedQuantity ?? 0,
          variant: variantLabel,
          variantId,
        }
      : product;

    setCart((prev) => {
      const existing = prev.find(
        (item) =>
          item.lineType !== "service" &&
          !item.repairPartUsageId &&
          getCartLineKey(item.product.id, item.variantId, item.lineKey) === targetKey
      );
      if (existing) {
        if (
          !allowNegativeStock &&
          !canIncreaseQuantity(existing.quantity, availableStock, allowNegativeStock, 1)
        ) {
          return prev;
        }
        return prev.map((item) =>
          getCartLineKey(item.product.id, item.variantId, item.lineKey) === targetKey &&
          !item.repairPartUsageId
            ? { ...item, quantity: item.quantity + 1 }
            : item
        );
      }
      return [
        ...prev,
        {
          lineType: "product",
          taxable: true,
          product: lineProduct,
          quantity: 1,
          ...(variantLabel ? { variant: variantLabel } : {}),
          ...(variantId ? { variantId } : {}),
        },
      ];
    });
  };

  const addToCart = (product: Product) => {
    if (
      isProductCardOutOfStock(
        {
          stock: getSellableStock(product.stock, product.reservedStock),
          hasVariants: product.hasVariants,
          variants: product.variants?.map((v) => ({
            stockQuantity: getSellableStock(v.stockQuantity, v.reservedQuantity),
          })),
        },
        allowNegativeStock
      )
    ) {
      notifyStockLimit(`${product.name} is out of stock.`);
      return;
    }
    if (product.variants && product.variants.length > 0 && !product.variantId) {
      setVariantPickerProduct(product);
      return;
    }
    addProductOrVariantToCart(product);
  };

  // Subtle audible scan chime when a product arrives from a linked mobile phone scanner
  const playPhoneScanChime = () => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(1046.5, ctx.currentTime);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.13);
      setTimeout(() => {
        void ctx.close().catch(() => {});
      }, 220);
    } catch {
      // ignore audio autoplay restriction
    }
  };

  // Keep latest handler ref so real-time Firestore subscription never uses stale products/cart/settings
  handleIncomingPhoneScanRef.current = (event: PhoneScanEventRecord) => {
    if (!receivePhoneScans || !shop?.shopId) return;
    if (
      !shouldProcessPhoneScanEvent(
        event,
        activeBranchId,
        terminalStartedAtRef.current,
        processedPhoneScanIdsRef.current,
        Date.now()
      )
    ) {
      return;
    }

    processedPhoneScanIdsRef.current.add(event.eventId);

    void (async () => {
      const dto = event.product;
      if (!dto) return;
      const claimed = await consumePhoneScanEvent(
        shop.shopId,
        event.eventId,
        localDevice.deviceId
      );
      if (!claimed) return;

      const matchedCatalogProduct =
        products.find((p) => p.id === dto.id) ||
        products.find(
          (p) =>
            (dto.barcode && p.barcode && p.barcode.toLowerCase() === dto.barcode.toLowerCase()) ||
            (dto.sku && p.sku && p.sku.toLowerCase() === dto.sku.toLowerCase())
        );

      let matchedVariant: ProductVariant | undefined;
      if (matchedCatalogProduct && dto.variantId && Array.isArray(matchedCatalogProduct.variants)) {
        matchedVariant = matchedCatalogProduct.variants.find((v) => v.id === dto.variantId);
      }

      const targetProduct: Product = matchedCatalogProduct
        ? matchedCatalogProduct
        : {
            id: dto.id,
            name: dto.name,
            specs: dto.variantLabel || dto.brand || dto.categoryName || "",
            price: dto.price,
            category: "all",
            categoryName: dto.categoryName,
            barcode: dto.barcode || dto.code,
            stock: typeof dto.stock === "number" ? dto.stock : 0,
            sku: dto.sku || dto.code,
            costPrice: dto.costPrice ?? 0,
            brand: dto.brand,
            imageUrl: dto.imageUrl,
            ...(dto.variantId ? { variantId: dto.variantId } : {}),
            ...(dto.variantLabel ? { variant: dto.variantLabel } : {}),
          };

      const repeatCount = Math.max(1, Math.min(20, Number(event.quantity) || 1));
      for (let i = 0; i < repeatCount; i++) {
        addProductOrVariantToCart(targetProduct, matchedVariant);
      }

      playPhoneScanChime();
      const senderName = event.scannedByDisplayName || event.scannedByUsername || "Phone";
      const label = dto.variantLabel ? `${dto.name} (${dto.variantLabel})` : dto.name;
      setTransferToast(
        `Phone Scan (${senderName}): Added ${label} • ${dto.currency || currency} ${Number(
          dto.price || 0
        ).toLocaleString()}`
      );
      setTimeout(() => setTransferToast(null), 4000);
    })();
  };

  const returnRepairJobToReadyIfUnlinked = (
    removedJobIds: string[],
    remainingCart: CartItem[]
  ) => {
    if (removedJobIds.length === 0) return;
    const stillInCart = new Set(
      remainingCart.map((c) => c.repairJobId).filter(Boolean) as string[]
    );
    const fullyRemoved = removedJobIds.filter((id) => !stillInCart.has(id));
    if (fullyRemoved.length === 0) return;

    setLinkedRepairJobs((prev) => prev.filter((l) => !fullyRemoved.includes(l.jobId)));
    if (shop?.shopId && user?.uid) {
      const auditUser = {
        userId: user.uid,
        username: user.username,
        role: user.role,
        displayName: user.displayName || user.username,
      };
      fullyRemoved.forEach((jobId) => {
        void updateTerminalRepairJob(shop.shopId, jobId, auditUser, {
          status: "ready_for_collection",
          statusReason: "Removed from bill before payment — returned to Ready (parts stay reserved)",
        }).catch(() => {});
      });
    }
  };

  const updateQuantity = (lineKeyOrProductId: string, delta: number) => {
    const affectedRepairJobs: string[] = [];
    setCart((prev) => {
      const next = prev
        .map((item) => {
          const itemKey = getCartLineKey(item.product.id, item.variantId, item.lineKey);
          if (itemKey === lineKeyOrProductId || item.product.id === lineKeyOrProductId) {
            if (delta > 0 && item.lineType === "service" && item.linkedRepairPartId && !allowNegativeStock) {
              const linkedPart = repairPartsById.get(item.linkedRepairPartId);
              const avail = linkedPart
                ? getSellableStock(linkedPart.stockQuantity, linkedPart.reservedQuantity)
                : 0;
              const partPerSvc = Math.max(1, Number(item.linkedRepairPartQty) || 1);
              const alreadyUsed = getCartUsedRepairPartQty(item.linkedRepairPartId, prev);
              if (alreadyUsed + delta * partPerSvc > avail) {
                notifyStockLimit(
                  `Cannot exceed available Repair Parts Stock (${Math.max(0, avail)}) for ${
                    linkedPart?.name || item.linkedRepairPartName || item.product.name
                  }.`
                );
                return item;
              }
            }
            if (delta > 0 && item.lineType !== "service" && !allowNegativeStock) {
              const liveStock = getLiveStockForCartItem(item);
              if (!canIncreaseQuantity(item.quantity, liveStock, allowNegativeStock, delta)) {
                notifyStockLimit(
                  `Cannot exceed available stock (${Math.max(0, liveStock)}) for ${item.product.name}.`
                );
                return item;
              }
            }
            const newQty = item.quantity + delta;
            if (newQty <= 0) {
              if (item.repairJobId) affectedRepairJobs.push(item.repairJobId);
              return null;
            }
            return { ...item, quantity: newQty };
          }
          return item;
        })
        .filter(Boolean) as CartItem[];
      if (affectedRepairJobs.length > 0) {
        returnRepairJobToReadyIfUnlinked(affectedRepairJobs, next);
      }
      return next;
    });
  };

  const removeItem = (lineKeyOrProductId: string) => {
    setCart((prev) => {
      const removedJobIds: string[] = [];
      const next = prev.filter((item) => {
        const itemKey = getCartLineKey(item.product.id, item.variantId, item.lineKey);
        const isMatch =
          itemKey === lineKeyOrProductId ||
          (!item.lineKey && item.product.id === lineKeyOrProductId);
        if (isMatch && item.repairJobId) {
          removedJobIds.push(item.repairJobId);
        }
        return !isMatch;
      });
      if (removedJobIds.length > 0) {
        returnRepairJobToReadyIfUnlinked(removedJobIds, next);
      }
      return next;
    });
  };

  const clearCart = () => {
    if (cart.length === 0) return;
    if (window.confirm("Clear all items from the current bill?")) {
      const allJobIds = Array.from(
        new Set(cart.map((c) => c.repairJobId).filter(Boolean) as string[])
      );
      setCart([]);
      setDiscountSetting((prev) => ({ type: "fixed", value: 0, scope: prev.scope || "group" }));
      setDiscountInputValue("0");
      setEditingItemDiscountId(null);
      setEditingPriceLineKey(null);
      returnRepairJobToReadyIfUnlinked(allJobIds, []);
    }
  };

  // Centralized Promotion Evaluation across product cart lines (services skip catalog promos)
  const cartPromotionPricing = useMemo(() => {
    const lines = cart
      .filter((item) => item.lineType !== "service" && !item.isWarrantyZero)
      .map((item) => ({
        lineKey: getCartLineKey(item.product.id, item.variantId, item.lineKey),
        productId: item.product.id,
        variantId: item.variantId,
        categoryId: item.product.category,
        brandId: item.product.brandId,
        brandName: item.product.brand,
        unitPrice: item.product.price,
        quantity: item.quantity,
        hasManualPrice: item.customPrice !== undefined,
      }));
    return priceCartLines(lines, shopPromotions, promoClockMs, currency);
  }, [cart, shopPromotions, promoClockMs, currency]);

  const getEffectiveUnitPrice = (item: CartItem): number => {
    if (item.isWarrantyZero) return 0;
    if (item.customPrice !== undefined) return item.customPrice;
    const key = getCartLineKey(item.product.id, item.variantId, item.lineKey);
    const promo = cartPromotionPricing.byLineKey[key];
    return promo ? promo.promoUnitPrice : item.product.price;
  };

  // Helper: compute manual cashier discount amount for a single cart item in "item" scope
  const getItemDiscountAmount = (item: CartItem): number => {
    const gross = getEffectiveUnitPrice(item) * item.quantity;
    if (gross <= 0) return 0;
    const val = Math.max(0, Number(item.itemDiscountValue) || 0);
    if (val <= 0) return 0;
    if (item.itemDiscountType === "percentage") {
      return roundMoney((gross * Math.min(100, val)) / 100);
    }
    return roundMoney(Math.min(gross, val));
  };

  const updateItemDiscount = (
    lineKeyOrProductId: string,
    type: "percentage" | "fixed",
    value: number
  ) => {
    const cleanVal = Math.max(0, Number(value) || 0);
    setCart((prev) =>
      prev.map((item) => {
        const itemKey = getCartLineKey(item.product.id, item.variantId, item.lineKey);
        return itemKey === lineKeyOrProductId ||
          (!item.lineKey && item.product.id === lineKeyOrProductId)
          ? {
              ...item,
              itemDiscountType: type,
              itemDiscountValue: cleanVal,
            }
          : item;
      })
    );
  };

  // Unified financial calculations (supports mixed Products + Services, per-service taxability, & repair advance deductions)
  const originalCatalogSubtotal = useMemo(() => {
    return roundMoney(
      cart.reduce(
        (acc, item) => acc + (item.customPrice ?? item.product.price) * item.quantity,
        0
      )
    );
  }, [cart]);

  const activeDiscountScope = discountSetting.scope || "group";

  const totalAdvancePaid = useMemo(() => {
    return roundMoney(
      linkedRepairJobs.reduce((acc, j) => acc + Math.max(0, Number(j.advancePaid) || 0), 0)
    );
  }, [linkedRepairJobs]);

  const unifiedTotals = useMemo(() => {
    return calculateUnifiedBillTotals(
      cart.map((item) => ({
        lineKey: getCartLineKey(item.product.id, item.variantId, item.lineKey),
        lineType: item.lineType === "service" ? "service" : "product",
        unitPrice: getEffectiveUnitPrice(item),
        quantity: item.quantity,
        taxable: item.taxable !== false,
        itemDiscountType: item.itemDiscountType,
        itemDiscountValue: item.itemDiscountValue,
      })),
      discountSetting,
      taxRatePct,
      totalAdvancePaid
    );
  }, [cart, cartPromotionPricing, discountSetting, taxRatePct, totalAdvancePaid]);

  const subtotal = unifiedTotals.subtotal;
  const discountAmount = unifiedTotals.discountAmount;
  const taxRate = taxRatePct / 100;
  const taxAmount = unifiedTotals.taxAmount;
  const grandTotal = unifiedTotals.grandTotal;
  const advanceDeduction = unifiedTotals.advanceDeduction;
  const balanceDue = unifiedTotals.balanceDue;

  // Apply discount changes
  const applyDiscount = () => {
    const val = parseFloat(discountInputValue) || 0;
    setDiscountSetting((prev) => ({ ...prev, scope: "group", value: val }));
    setIsDiscountPopoverOpen(false);
  };

  // Payment completed callback: Persists sale with immutable product snapshots to Firebase
  const handleCompleteSale = async (
    method: string,
    tendered: number,
    change: number
  ) => {
    if (!shop?.shopId) {
      alert("Security alert: Active shop session missing. Cannot complete sale.");
      return;
    }
    if (shopAuth?.activeBranchId === "ALL") {
      alert("Please select a specific physical branch before completing a POS sale.");
      return;
    }

    setIsSavingSale(true);
    try {
      // 0. Server-side promotion & price revalidation right before completing checkout
      //    Handles promotions expiring, pausing, or changing while the cart was open.
      let verifiedByLine: Record<string, AppliedPromotion | null> =
        cartPromotionPricing.byLineKey;
      let validationMode: SalePromotionSummary["validation"] =
        cartPromotionPricing.appliedCount > 0 ? "client_only" : "none";
      let validatedAt = Date.now();

      if (shopPromotions.length > 0) {
        const promoEligibleLines = cart
          .filter((ci) => ci.lineType !== "service" && !ci.isWarrantyZero)
          .map((ci) => ({
            lineKey: getCartLineKey(ci.product.id, ci.variantId, ci.lineKey),
            productId: ci.product.id,
            variantId: ci.variantId,
            quantity: ci.quantity,
            hasManualPrice: ci.customPrice !== undefined,
          }));
        if (promoEligibleLines.length > 0) {
          try {
            const checkRes = await promotionApi.validateCheckout(promoEligibleLines);
            validatedAt = checkRes.serverTime;
            validationMode = "server";
            const serverMap: Record<string, AppliedPromotion | null> = {};
            for (const row of checkRes.lines) {
              serverMap[row.lineKey] = row.promotion;
            }

            // If a promotion expired, activated, or product price changed mid-checkout, refresh & prompt cashier
            const clientDiscount = roundMoney(cartPromotionPricing.totalPromotionDiscount);
            const serverDiscount = roundMoney(checkRes.totalPromotionDiscount);
            if (Math.abs(clientDiscount - serverDiscount) >= 0.01) {
              setPromoClockMs(checkRes.serverTime);
              const serverPriceByLine = new Map(
                checkRes.lines
                  .filter((l) => l.productFound)
                  .map((l) => [l.lineKey, l.originalUnitPrice])
              );
              if (serverPriceByLine.size > 0) {
                setCart((prev) =>
                  prev.map((ci) => {
                    if (ci.lineType === "service") return ci;
                    const key = getCartLineKey(ci.product.id, ci.variantId, ci.lineKey);
                    const freshPrice = serverPriceByLine.get(key);
                    return freshPrice !== undefined && freshPrice !== ci.product.price
                      ? { ...ci, product: { ...ci.product, price: freshPrice } }
                      : ci;
                  })
                );
              }
              setIsPaymentModalOpen(false);
              alert(
                `Promotional pricing updated at checkout (was -${currency} ${clientDiscount.toFixed(
                  2
                )}, now -${currency} ${serverDiscount.toFixed(
                  2
                )}). Totals have been refreshed — please review and confirm payment.`
              );
              return;
            }
            verifiedByLine = serverMap;
          } catch (verifyErr) {
            console.warn("[DashboardPOS] Checkout promo validation fallback:", verifyErr);
          }
        }
      }

      // 1. Build product snapshots + promotion summary for historical reporting accuracy
      const promoSummaryMap = new Map<string, SalePromotionSummaryEntry>();

      const snapshotItems = cart.map((cartItem) => {
        const lineKey = getCartLineKey(cartItem.product.id, cartItem.variantId, cartItem.lineKey);
        const lineType = cartItem.lineType === "service" ? "service" : "product";
        const appliedPromo =
          lineType === "service" || cartItem.isWarrantyZero || cartItem.customPrice !== undefined
            ? null
            : verifiedByLine[lineKey] || null;
        const unitPrice = cartItem.isWarrantyZero
          ? 0
          : cartItem.customPrice ??
            (appliedPromo ? appliedPromo.promoUnitPrice : cartItem.product.price);
        const itemTotal = roundMoney(unitPrice * cartItem.quantity);

        const lineBreak = unifiedTotals.lineBreakdown[lineKey];
        const lineDiscount = lineBreak ? lineBreak.lineDiscount : 0;
        const lineSubtotal = lineBreak
          ? lineBreak.netAfterDiscount
          : roundMoney(Math.max(0, itemTotal - lineDiscount));

        if (appliedPromo) {
          const existing = promoSummaryMap.get(appliedPromo.promotionId);
          if (existing) {
            existing.unitsSold += cartItem.quantity;
            existing.discountTotal = roundMoney(
              existing.discountTotal + appliedPromo.discountTotal
            );
            existing.revenue = roundMoney(existing.revenue + lineSubtotal);
          } else {
            promoSummaryMap.set(appliedPromo.promotionId, {
              promotionId: appliedPromo.promotionId,
              promotionName: appliedPromo.promotionName,
              promotionVersion: appliedPromo.promotionVersion,
              discountType: appliedPromo.discountType,
              discountValue: appliedPromo.discountValue,
              unitsSold: cartItem.quantity,
              discountTotal: appliedPromo.discountTotal,
              revenue: lineSubtotal,
            });
          }
        }

        return {
          lineType,
          ...(cartItem.serviceId ? { serviceId: cartItem.serviceId } : {}),
          productId: cartItem.product.id,
          name: cartItem.product.name,
          variant: cartItem.variant || cartItem.product.variant || "",
          variantId: cartItem.variantId || cartItem.product.variantId || "",
          sku:
            cartItem.product.sku ||
            cartItem.product.barcode ||
            (lineType === "service" ? "SVC" : "SKU-GEN"),
          barcode: cartItem.product.barcode || "",
          unitPrice,
          ...(appliedPromo
            ? {
                originalUnitPrice: appliedPromo.originalUnitPrice,
                promotion: appliedPromo,
              }
            : {}),
          costPrice: cartItem.product.costPrice ?? 0,
          quantity: cartItem.quantity,
          discount: lineDiscount,
          subtotal: lineSubtotal,
          taxable: cartItem.taxable !== false,
          ...(cartItem.repairJobId ? { repairJobId: cartItem.repairJobId } : {}),
          ...(cartItem.repairJobNumber ? { repairJobNumber: cartItem.repairJobNumber } : {}),
          ...(cartItem.repairPartUsageId
            ? { repairPartUsageId: cartItem.repairPartUsageId }
            : {}),
          ...(cartItem.linkedRepairPartId
            ? {
                linkedRepairPartId: cartItem.linkedRepairPartId,
                ...(cartItem.linkedRepairPartName
                  ? { linkedRepairPartName: cartItem.linkedRepairPartName }
                  : {}),
                ...(cartItem.linkedRepairPartSku
                  ? { linkedRepairPartSku: cartItem.linkedRepairPartSku }
                  : {}),
                linkedRepairPartQty: Math.max(1, Number(cartItem.linkedRepairPartQty) || 1),
              }
            : {}),
          ...(cartItem.isWarrantyZero ? { isWarrantyZero: true } : {}),
          unit: cartItem.product.unit || (lineType === "service" ? "service" : "pcs"),
          brand: cartItem.product.brand || "",
          categoryName: cartItem.product.categoryName || "",
          imageUrl: cartItem.product.imageUrl || "",
        };
      });

      const promotionSummary: SalePromotionSummary | undefined =
        promoSummaryMap.size > 0
          ? {
              promotions: [...promoSummaryMap.values()],
              totalPromotionDiscount: roundMoney(
                [...promoSummaryMap.values()].reduce(
                  (acc, p) => acc + p.discountTotal,
                  0
                )
              ),
              validation: validationMode,
              validatedAt,
            }
          : undefined;

      // 2. Authoritative Server-Side Stock Validation + Atomic Sale Persistence (`POST /api/sales`)
      //    Server re-checks live Firestore stock inside a transaction and rejects oversells before deducting anything.
      const salePayload = {
        shopId: shop.shopId,
        shopName: shop.shopName,
        branchId: shopAuth?.activeBranchId || "main",
        branchName: activeBranchName,
        cashier: {
          userId: user.uid,
          username: user.username,
          displayName: user.displayName || user.username,
          role: user.role,
          permissions: ("permissions" in user ? (user.permissions as string[]) : []) || [],
        },
        items: snapshotItems,
        subtotal,
        discountSetting,
        discountAmount: roundMoney(discountAmount),
        taxRate,
        taxAmount: roundMoney(taxAmount),
        grandTotal: roundMoney(grandTotal),
        ...(advanceDeduction > 0
          ? {
              advancePaidAmount: roundMoney(advanceDeduction),
              balanceCollected: roundMoney(balanceDue),
            }
          : {}),
        ...(linkedRepairJobs.length > 0
          ? {
              linkedRepairJobs: linkedRepairJobs.map((j) => ({
                jobId: j.jobId,
                jobNumber: j.jobNumber,
                deviceLabel: j.deviceLabel,
                advanceApplied: j.advancePaid,
                isWarrantyRework: j.isWarrantyRework,
              })),
            }
          : {}),
        paymentMethod: method,
        cashReceived: tendered,
        change,
        ...(promotionSummary ? { promotionSummary } : {}),
        // Attach registered customer if selected (walk-in = undefined)
        ...(selectedCustomer
          ? {
              customer: {
                customerId: selectedCustomer.customerId,
                name: selectedCustomer.name,
                phone: selectedCustomer.phone,
                ...(selectedCustomer.email ? { email: selectedCustomer.email } : {}),
              },
            }
          : {}),
      };

      // Offline mode support: queue checkout and sync automatically once Online resumes
      if (!isOnline) {
        enqueueOfflineAction({
          shopId: shop.shopId,
          branchId: activeBranchId,
          type: "SALE_CHECKOUT",
          label: `Offline Bill (${snapshotItems.length} lines · ${currency} ${grandTotal.toFixed(2)})`,
          payload: salePayload as unknown as Record<string, unknown>,
        });
        setOfflinePendingCount(getOfflineQueue(shop.shopId, activeBranchId).length);
        setIsPaymentModalOpen(false);
        setPersistedSale(null);
        setReceiptData({ method, tendered, change });
        setIsReceiptOpen(true);
        setTransferToast("Saved bill to Offline Queue — will sync automatically when Online.");
        setTimeout(() => setTransferToast(null), 5000);
        return;
      }

      const apiRes = await fetch("/api/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(salePayload),
      });

      const apiJson = (await apiRes.json().catch(() => ({}))) as {
        sale?: SaleRecord;
        updatedStocks?: Array<{
          productId: string;
          stockQuantity: number;
          reservedQuantity?: number;
          variants?: ProductVariant[];
        }>;
        error?: string;
        code?: string;
        shortages?: StockShortage[];
      };

      if (!apiRes.ok || !apiJson.sale) {
        // Sync real server stock counts back into POS cards if stock shortage occurred
        if (apiJson.shortages && apiJson.shortages.length > 0) {
          setProducts((prev) =>
            prev.map((prod) => {
              const matching = apiJson.shortages!.filter((s) => s.productId === prod.id);
              if (matching.length === 0) return prod;
              let nextStock = prod.stock;
              let nextVariants = prod.variants ? prod.variants.map((v) => ({ ...v })) : prod.variants;
              for (const s of matching) {
                if (s.variantId && nextVariants) {
                  nextVariants = nextVariants.map((v) =>
                    v.id === s.variantId ? { ...v, stockQuantity: s.currentStock } : v
                  );
                } else {
                  nextStock = s.currentStock;
                }
              }
              return { ...prod, stock: nextStock, variants: nextVariants };
            })
          );
          setIsPaymentModalOpen(false);
          const msg = apiJson.error || "Insufficient stock to complete this sale.";
          notifyStockLimit(msg);
          alert(msg);
          return;
        }
        throw new Error(apiJson.error || "Failed to complete sale on server.");
      }

      const savedSale = apiJson.sale;

      // Sync exact post-sale stock & reserved counts returned by the server transaction
      const serverStockMap = new Map(
        (apiJson.updatedStocks || []).map((u) => [u.productId, u])
      );
      setProducts((prev) =>
        prev.map((prod) => {
          const updated = serverStockMap.get(prod.id);
          if (updated) {
            return {
              ...prod,
              stock: updated.stockQuantity,
              ...(updated.reservedQuantity !== undefined
                ? { reservedStock: updated.reservedQuantity }
                : {}),
              ...(updated.variants ? { variants: updated.variants } : {}),
            };
          }
          const soldQty = cart
            .filter((ci) => ci.lineType !== "service" && ci.product.id === prod.id)
            .reduce((acc, ci) => acc + ci.quantity, 0);
          if (soldQty === 0) return prod;
          return {
            ...prod,
            stock: prod.stock - soldQty,
          };
        })
      );

      setLinkedRepairJobs([]);
      setPersistedSale(savedSale);
      setReceiptData({ method, tendered, change });
      setIsPaymentModalOpen(false);
      setIsReceiptOpen(true);
    } catch (err: any) {
      console.error("[DashboardPOS] Error completing sale:", err);
      alert(err.message || "Failed to complete sale. Please check your connection and try again.");
    } finally {
      setIsSavingSale(false);
    }
  };

  const handleNewSale = () => {
    setCart([]);
    setLinkedRepairJobs([]);
    setDiscountSetting({ type: "fixed", value: 0 });
    setDiscountInputValue("0");
    setInlineCashTendered("");
    setSelectedCustomer(null);
    setPersistedSale(null);
    setEditingPriceLineKey(null);
    setIsReceiptOpen(false);
  };

  // Category Icon Resolver
  const getCategoryIcon = (iconName: string) => {
    switch (iconName) {
      case "LayoutGrid":
        return <LayoutGrid className="w-4 h-4" />;
      case "Smartphone":
        return <Smartphone className="w-4 h-4" />;
      case "Headphones":
        return <Headphones className="w-4 h-4" />;
      case "Wrench":
        return <Wrench className="w-4 h-4" />;
      case "SimCard":
        return <Radio className="w-4 h-4" />;
      case "Tag":
        return <Tag className="w-4 h-4" />;
      default:
        return <Layers className="w-4 h-4" />;
    }
  };

  const cartTotalItemCount = cart.reduce((acc, c) => acc + c.quantity, 0);

  return (
    <div className="flex h-screen w-screen bg-[#07080d] text-zinc-100 font-sans select-none overflow-hidden">
      {/* ── Background Ambient Glows ── */}
      <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden">
        <div className="absolute -top-40 left-1/4 w-[700px] h-[500px] bg-zinc-700/10 rounded-full blur-[180px]" />
        <div className="absolute bottom-0 right-10 w-[600px] h-[600px] bg-indigo-600/8 rounded-full blur-[170px]" />
        <div
          className="absolute inset-0 opacity-[0.025]"
          style={{
            backgroundImage: `radial-gradient(rgba(255,255,255,0.4) 1px, transparent 1px)`,
            backgroundSize: "28px 28px",
          }}
        />
      </div>

      {/* ── SEPARATE NAVIGATION PAGE VIEW (when menu icon clicked) ── */}
      {isNavOpen && (
        <NavigationView
          onClose={() => setIsNavOpen(false)}
          shopName={shop.shopName}
          shopId={shop.shopId}
          cashierName={user.displayName || user.username}
          cashierRole={user.role}
          activeBranchName={activeBranchName}
          cartCount={cartTotalItemCount}
        />
      )}

      {/* ── MAIN FULL DESKTOP POS INTERFACE ── */}
      <div className="relative z-10 flex flex-col flex-1 h-full overflow-hidden">
        {/* ── TOP APP BAR ── */}
        <header className="relative z-40 h-16 px-4 md:px-6 bg-[#0c0d15]/80 backdrop-blur-xl border-b border-white/[0.07] flex items-center justify-between gap-4 shrink-0">
          {/* Left: Hamburger menu icon + Logo */}
          <div className="flex items-center gap-3.5">
            <button
              type="button"
              onClick={() => setIsNavOpen(true)}
              className="w-10 h-10 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] active:scale-95 border border-white/[0.08] flex items-center justify-center text-zinc-200 hover:text-white transition-all cursor-pointer shadow-sm group"
              title="Open Navigation Hub"
            >
              <svg
                viewBox="0 0 24 24"
                fill="currentColor"
                className="w-5 h-5 group-hover:text-zinc-300 transition-colors"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="4.2" height="4.2" rx="0.8" />
                <rect x="9.9" y="3" width="4.2" height="4.2" rx="0.8" />
                <rect x="16.8" y="3" width="4.2" height="4.2" rx="0.8" />
                <rect x="3" y="9.9" width="4.2" height="4.2" rx="0.8" />
                <rect x="9.9" y="9.9" width="4.2" height="4.2" rx="0.8" />
                <rect x="16.8" y="9.9" width="4.2" height="4.2" rx="0.8" />
                <rect x="3" y="16.8" width="4.2" height="4.2" rx="0.8" />
                <rect x="9.9" y="16.8" width="4.2" height="4.2" rx="0.8" />
                <rect x="16.8" y="16.8" width="4.2" height="4.2" rx="0.8" />
              </svg>
            </button>

            {/* Brand Logo */}
            <div className="flex items-center gap-2">
              <span className="text-xl font-black tracking-tight text-white flex items-center">
                SKYFOX
              </span>
            </div>
          </div>

          {/* Center: Search Bar + Barcode Scanner Trigger */}
          <div className="flex-1 max-w-xl mx-2">
            <div className="relative flex items-center">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search product, brand or barcode..."
                className="w-full pl-10 pr-32 py-2 rounded-xl bg-[#141622]/80 border border-white/[0.08] focus:border-zinc-500/60 focus:bg-[#181a28] focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500 transition-all"
              />
              <button
                type="button"
                onClick={() => setIsBarcodeModalOpen(true)}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-zinc-700/40 hover:border-zinc-500/40 border border-white/[0.08] text-[11px] font-medium text-zinc-300 hover:text-zinc-300 flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <ScanLine className="w-3.5 h-3.5 text-zinc-400" />
                <span>Scan Barcode</span>
              </button>
            </div>
          </div>

          {/* Right: Date Time, Online Status, Branch, Cashier */}
          <div className="flex items-center gap-2.5">
            {/* Shop Messages & Admin Updates Shortcut */}
            {canViewMessages && (
              <button
                type="button"
                onClick={() => router.push("/shop/notifications")}
                className="relative w-9 h-9 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] flex items-center justify-center text-zinc-300 hover:text-white transition-all cursor-pointer"
                title="Messages & System Updates"
              >
                <Bell className="w-4 h-4" />
                {unreadNotificationsCount > 0 && (
                  <span className="absolute -top-1 -right-1 px-1.5 py-0.2 min-w-[18px] h-[18px] rounded-full bg-emerald-500 text-white text-[10px] font-mono font-bold flex items-center justify-center shadow-lg shadow-emerald-500/40">
                    {unreadNotificationsCount}
                  </span>
                )}
              </button>
            )}

            {/* Repair Workspace Toggle (Replaces top-bar Sales Ledger; Sales Ledger stays in main app menu) */}
            <button
              type="button"
              onClick={() =>
                switchTerminalMode(terminalMode === "repair" ? "billing" : "repair")
              }
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer shadow-sm hover:scale-[1.02] ${
                terminalMode === "repair"
                  ? "bg-orange-500 hover:bg-orange-400 border-orange-400 text-zinc-950 font-bold shadow-orange-500/25"
                  : "bg-orange-500/10 hover:bg-orange-500/20 border-orange-500/25 text-orange-300"
              }`}
              title={
                terminalMode === "repair"
                  ? "Return to Billing Terminal"
                  : "Open Inline Repair Workspace"
              }
            >
              <Wrench
                className={`w-3.5 h-3.5 ${
                  terminalMode === "repair" ? "text-zinc-950" : "text-orange-400"
                }`}
              />
              <span className="hidden sm:inline">
                {terminalMode === "repair" ? "Back to Billing" : "Repair"}
              </span>
            </button>

            {/* Live Date Time */}
            <div className="hidden lg:flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/[0.03] border border-white/[0.06] text-xs text-zinc-300 font-mono">
              <Clock className="w-3.5 h-3.5 text-zinc-400" />
              <span>{currentDateTime || ""}</span>
            </div>

            {/* Live Connected Mobile Barcode Phone Indicator (Green Blinking Light + User Name) */}
            {activePhoneScanners.length > 0 && (
              <div className="relative" ref={phoneScannerPopoverRef}>
                <button
                  type="button"
                  onClick={() => setIsPhoneScannerPopoverOpen((v) => !v)}
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                    receivePhoneScans
                      ? "bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/40 text-emerald-200 shadow-[0_0_16px_rgba(16,185,129,0.18)]"
                      : "bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/35 text-amber-200"
                  }`}
                  title={`${activePhoneScannerLabel} — Click to view connected barcode phones`}
                >
                  <span className="relative flex h-2.5 w-2.5 shrink-0">
                    {receivePhoneScans && (
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-85" />
                    )}
                    <span
                      className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                        receivePhoneScans
                          ? "bg-emerald-400 shadow-[0_0_10px_#34d399]"
                          : "bg-amber-400"
                      }`}
                    />
                  </span>
                  <Smartphone className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                  <span className="max-w-[200px] truncate">{activePhoneScannerLabel}</span>
                </button>

                {isPhoneScannerPopoverOpen && (
                  <div className="absolute right-0 mt-2 w-80 rounded-2xl bg-[#11131c] border border-white/15 shadow-2xl p-3.5 z-50 space-y-3">
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.08]">
                      <div className="flex items-center gap-2">
                        <span className="relative flex h-2 w-2">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-80" />
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
                        </span>
                        <span className="text-xs font-bold text-white">
                          Active Barcode Phones ({activePhoneScanners.length})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setReceivePhoneScans((v) => !v)}
                        className={`px-2 py-1 rounded-lg text-[10px] font-bold border cursor-pointer ${
                          receivePhoneScans
                            ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-300"
                            : "bg-amber-500/15 border-amber-500/35 text-amber-300"
                        }`}
                      >
                        {receivePhoneScans ? "Auto-Add ON" : "Paused"}
                      </button>
                    </div>

                    <div className="space-y-2 max-h-56 overflow-y-auto">
                      {activePhoneScanners.map((phone) => (
                        <div
                          key={phone.sessionId}
                          className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07] flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0 animate-pulse" />
                              <span className="text-xs font-bold text-white truncate">
                                {phone.displayName || phone.username}
                              </span>
                              <span className="text-[10px] font-mono text-zinc-400">
                                @{phone.username}
                              </span>
                            </div>
                            <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
                              {phone.deviceLabel} • {phone.branchName}
                            </div>
                            {phone.lastScannedProductName && (
                              <div className="text-[10px] text-emerald-300/90 mt-1 truncate">
                                Last scan: {phone.lastScannedProductName}
                              </div>
                            )}
                          </div>
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold shrink-0">
                            Active
                          </span>
                        </div>
                      ))}
                    </div>

                    <p className="text-[10px] text-zinc-400 leading-relaxed">
                      Products scanned from <span className="font-mono text-zinc-200">/scan</span>{" "}
                      on these phones are automatically added to your Current Bill.
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Online / Offline status toggle (auto-syncs offline queue when toggled back Online) */}
            <button
              type="button"
              onClick={() => setIsOnline(!isOnline)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.06] text-xs font-medium text-zinc-200 transition-colors cursor-pointer"
              title="Click to toggle Online / Offline mode"
            >
              <div
                className={`w-2 h-2 rounded-full ${
                  isOnline
                    ? "bg-emerald-400 shadow-[0_0_8px_#34d399] animate-pulse"
                    : "bg-amber-400 shadow-[0_0_8px_#fbbf24]"
                }`}
              />
              <span className="hidden sm:inline">{isOnline ? "Online" : "Offline"}</span>
              {offlinePendingCount > 0 && (
                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/35">
                  {offlinePendingCount}
                </span>
              )}
            </button>

            {/* Premium Account Dropdown */}
            <ShopUserNav theme="dark" />
          </div>
        </header>

        {/* ── MAIN WORKSPACE: INLINE REPAIR WORKSPACE OR BILLING TERMINAL ── */}
        {terminalMode === "repair" ? (
          <TerminalRepairWorkspace
            shopId={shop.shopId}
            shopName={shop.shopName}
            branchId={activeBranchId}
            branchName={activeBranchName}
            user={{
              uid: user.uid,
              username: user.username,
              displayName: user.displayName || user.username,
              role: user.role,
            }}
            currency={currency}
            products={products}
            services={shopServices}
            isOnline={isOnline}
            allowNegativeStock={allowNegativeStock}
            billedJobIdsInCurrentCart={linkedRepairJobs.map((j) => j.jobId)}
            onProductsStockRefresh={() => setCatalogRefreshNonce((n) => n + 1)}
            onAddJobToBill={handleAddRepairJobToBill}
            onToast={(msg) => {
              setTransferToast(msg);
              setTimeout(() => setTransferToast(null), 4000);
            }}
          />
        ) : (
        <div className="flex flex-1 overflow-hidden">
          {/* ── LEFT AREA: PRODUCTS / SERVICES TABS + ITEM GRID ── */}
          <div className="flex-1 flex flex-col min-w-0 bg-[#07080d]/40 overflow-hidden">
            {/* Products vs Services Switcher + Custom Service Button */}
            <div className="px-5 py-2.5 border-b border-white/[0.06] flex items-center justify-between gap-3 shrink-0 bg-[#0b0c15]/80">
              <div className="inline-flex items-center p-1 rounded-xl bg-black/40 border border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => setCatalogTab("products")}
                  className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    catalogTab === "products"
                      ? "bg-white/[0.12] text-white shadow-sm border border-white/[0.12]"
                      : "text-zinc-400 hover:text-zinc-200 border border-transparent"
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Products</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-white/10 text-zinc-300">
                    {products.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setCatalogTab("services")}
                  className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    catalogTab === "services"
                      ? "bg-orange-500/20 text-orange-200 shadow-sm border border-orange-500/35"
                      : "text-zinc-400 hover:text-zinc-200 border border-transparent"
                  }`}
                >
                  <Wrench className="w-3.5 h-3.5 text-orange-400" />
                  <span>Services</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-white/10 text-zinc-300">
                    {shopServices.filter((s) => s.active !== false).length}
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsCustomServiceOpen(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/30 text-orange-200 text-xs font-semibold transition-all cursor-pointer"
                  title="Add a one-off custom service line directly to the Current Bill"
                >
                  <Plus className="w-3.5 h-3.5 text-orange-400" />
                  <span>Custom Service</span>
                </button>
              </div>
            </div>

            {/* Category Filter Pills (Products tab only) */}
            {catalogTab === "products" && (
            <div className="px-5 py-3 border-b border-white/[0.06] flex items-center gap-2.5 overflow-x-auto no-scrollbar shrink-0 bg-[#090a12]/50">
              <button
                type="button"
                onClick={() => setSelectedCategory("all")}
                className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                  selectedCategory === "all" || !selectedCategory
                    ? "bg-zinc-700/40 border border-zinc-500/60 text-white shadow-lg shadow-zinc-900/10"
                    : "bg-white/[0.03] border border-white/[0.06] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06]"
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5 text-zinc-400" />
                <span>All Products</span>
                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-white/10 text-zinc-300">
                  {products.length}
                </span>
              </button>

              {shopCategories.map((cat) => {
                const isActive = selectedCategory === cat.id;
                const count = products.filter((p) => p.category === cat.id).length;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                      isActive
                        ? "bg-zinc-700/40 border border-zinc-500/60 text-white shadow-lg shadow-zinc-900/10"
                        : "bg-white/[0.03] border border-white/[0.06] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06]"
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: cat.color || "#6366f1" }}
                    />
                    <span>{cat.name}</span>
                    <span className="text-[10px] font-mono px-1 py-0.2 rounded bg-white/10 text-zinc-400">
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
            )}

            {/* Item Grid Area: Products Tab OR Services Tab */}
            <div className="flex-1 p-5 overflow-y-auto">
              {catalogTab === "services" ? (
                filteredServices.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-zinc-500 text-xs py-20 text-center max-w-sm mx-auto">
                    <div className="w-12 h-12 rounded-2xl bg-orange-500/10 border border-orange-500/25 flex items-center justify-center text-orange-400 mb-3">
                      <Wrench className="w-6 h-6" />
                    </div>
                    <p className="font-semibold text-zinc-200 text-sm">
                      {shopServices.length === 0
                        ? "No Services Configured Yet"
                        : "No matching services found"}
                    </p>
                    <p className="text-zinc-500 mt-1 text-xs mb-4">
                      {shopServices.length === 0
                        ? "Add repair & labour services in Service Catalogue from the main menu, or add a quick Custom Service to this bill."
                        : "Try a different search keyword or click Custom Service above."}
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setIsCustomServiceOpen(true)}
                        className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-white text-xs font-semibold cursor-pointer"
                      >
                        + Custom Service
                      </button>
                      <button
                        type="button"
                        onClick={() => router.push("/shop/services")}
                        className="px-4 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.1] text-zinc-200 text-xs font-semibold cursor-pointer"
                      >
                        Open Service Catalogue
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-2.5">
                    {filteredServices.map((svc) => {
                      const linkedPart = svc.repairPartId
                        ? repairPartsById.get(svc.repairPartId)
                        : undefined;
                      const partQtyReq = Math.max(1, Number(svc.repairPartQty) || 1);
                      const liveAvail = linkedPart
                        ? getSellableStock(linkedPart.stockQuantity, linkedPart.reservedQuantity)
                        : 0;
                      const isPartBlocked =
                        Boolean(svc.repairPartId) && !allowNegativeStock && liveAvail < partQtyReq;
                      return (
                      <div
                        key={svc.id}
                        onClick={() => addServiceToCart(svc)}
                        className={`group relative p-3 rounded-xl border transition-all duration-150 flex flex-col justify-between min-h-[116px] shadow-sm ${
                          isPartBlocked
                            ? "bg-[#11131d]/45 border-rose-500/25 opacity-65 cursor-not-allowed"
                            : "bg-[#11131d]/75 hover:bg-[#171928] border-white/[0.07] hover:border-orange-500/40 active:scale-[0.98] cursor-pointer"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-1.5">
                          <span className="text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-300 border border-orange-500/30 truncate">
                            {svc.category}
                          </span>
                          {isPartBlocked ? (
                            <span className="text-[8.5px] font-bold uppercase px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/35 shrink-0">
                              Part Out
                            </span>
                          ) : (
                            <span
                              className={`text-[8.5px] font-mono px-1.5 py-0.5 rounded shrink-0 ${
                                svc.taxable !== false
                                  ? "bg-indigo-500/15 text-indigo-300 border border-indigo-500/25"
                                  : "bg-zinc-800 text-zinc-400 border border-white/10"
                              }`}
                            >
                              {svc.taxable !== false ? "Taxable" : "Tax Free"}
                            </span>
                          )}
                        </div>

                        <div className="my-2">
                          <h3 className="text-xs font-bold text-white group-hover:text-orange-200 transition-colors line-clamp-2 leading-snug">
                            {svc.name}
                          </h3>
                          {svc.repairPartId && (
                            <div className="text-[10px] text-sky-300/90 mt-1 truncate">
                              Part: {linkedPart?.name || svc.repairPartName || "Stock Part"} ({liveAvail} left)
                            </div>
                          )}
                          {svc.estimatedDurationMinutes ? (
                            <div className="flex items-center gap-1 text-[10px] text-zinc-400 mt-0.5">
                              <Clock className="w-2.5 h-2.5 text-zinc-500" />
                              <span>~{svc.estimatedDurationMinutes} min</span>
                            </div>
                          ) : null}
                        </div>

                        <div className="flex items-end justify-between gap-2">
                          <div className="text-xs font-black font-mono text-white">
                            {currency} {svc.defaultPrice.toLocaleString()}
                          </div>
                          <button
                            type="button"
                            disabled={isPartBlocked}
                            onClick={(e) => {
                              e.stopPropagation();
                              addServiceToCart(svc);
                            }}
                            className={`w-6 h-6 rounded-lg border flex items-center justify-center transition-all shrink-0 ${
                              isPartBlocked
                                ? "bg-zinc-800/80 text-zinc-500 border-white/10 cursor-not-allowed"
                                : "bg-orange-500/15 group-hover:bg-orange-500 text-orange-300 group-hover:text-zinc-950 border-orange-500/30 cursor-pointer"
                            }`}
                            title={
                              isPartBlocked
                                ? "Linked repair part is out of stock"
                                : "Add service to bill"
                            }
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                      );
                    })}
                  </div>
                )
              ) : isLoadingCatalog ? (
                <div className="h-full flex items-center justify-center py-20" role="status" aria-label="Loading products">
                  <div className="w-7 h-7 border-2 border-orange-500/30 border-t-orange-500 rounded-full animate-spin" />
                </div>
              ) : products.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-zinc-500 text-xs py-20 text-center max-w-sm mx-auto">
                  <div className="w-12 h-12 rounded-2xl bg-white/[0.02] border border-white/[0.06] flex items-center justify-center text-zinc-600 mb-3">
                    <LayoutGrid className="w-6 h-6 text-zinc-500" />
                  </div>
                  <p className="font-semibold text-zinc-300 text-sm">No Products in Shop Catalog</p>
                  <p className="text-zinc-500 mt-1 text-xs mb-4">
                    No products have been added to this shop yet. Add categories and products to start billing.
                  </p>
                  <button
                    type="button"
                    onClick={() => router.push("/shop/products")}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer shadow-md shadow-indigo-600/20"
                  >
                    Manage Products
                  </button>
                </div>
              ) : filteredProducts.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-zinc-500 text-xs py-20">
                  <Search className="w-8 h-8 mb-2 text-zinc-600" />
                  <p className="font-semibold text-zinc-400">No matching products found</p>
                  <p className="text-zinc-600 mt-1">Try a different search query or select "All Products".</p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-2">
                  {filteredProducts.map((prod) => {
                    const isJustAdded = addedAnimationId === prod.id;
                    const sellableStock = getSellableStock(prod.stock, prod.reservedStock);
                    const cardOutOfStock = isProductCardOutOfStock(
                      {
                        stock: sellableStock,
                        hasVariants: prod.hasVariants,
                        variants: prod.variants?.map((v) => ({
                          stockQuantity: getSellableStock(v.stockQuantity, v.reservedQuantity),
                        })),
                      },
                      allowNegativeStock
                    );
                    const simpleCartQty = prod.hasVariants
                      ? 0
                      : cart.find(
                          (c) =>
                            c.lineType !== "service" &&
                            !c.repairPartUsageId &&
                            c.product.id === prod.id &&
                            !c.variantId
                        )?.quantity || 0;
                    const cardPlusDisabled =
                      cardOutOfStock ||
                      (!allowNegativeStock &&
                        !prod.hasVariants &&
                        !canIncreaseQuantity(simpleCartQty, sellableStock, allowNegativeStock, 1));
                    const cardPromo =
                      shopPromotions.length > 0
                        ? findBestPromotionForLine(
                            {
                              lineKey: prod.id,
                              productId: prod.id,
                              categoryId: prod.category,
                              brandId: prod.brandId,
                              brandName: prod.brand,
                              unitPrice: prod.price,
                              quantity: 1,
                            },
                            shopPromotions,
                            promoClockMs,
                            currency
                          )
                        : null;

                    return (
                      <div
                        key={prod.id}
                        onClick={() => {
                          if (cardOutOfStock) return;
                          addToCart(prod);
                        }}
                        aria-disabled={cardOutOfStock}
                        className={`group relative p-2 rounded-xl backdrop-blur-xl border transition-all duration-150 flex flex-col justify-between h-[116px] shadow-sm ${
                          cardOutOfStock
                            ? "bg-[#11131d]/45 border-rose-500/25 opacity-65 cursor-not-allowed"
                            : cardPromo
                            ? "bg-[#11131d]/70 hover:bg-[#151724]/90 border-emerald-500/30 hover:border-emerald-400/50 active:scale-[0.98] cursor-pointer hover:shadow-xl hover:shadow-zinc-900/20"
                            : "bg-[#11131d]/70 hover:bg-[#151724]/90 border-white/[0.07] hover:border-zinc-500/40 active:scale-[0.98] cursor-pointer hover:shadow-xl hover:shadow-zinc-900/20"
                        } ${isJustAdded ? "ring-2 ring-zinc-400 scale-[0.98]" : ""}`}
                      >
                        {/* Top Badges */}
                        <div className="flex justify-between items-start w-full leading-none gap-1">
                          {cardOutOfStock ? (
                            <span className="text-[7px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 truncate">
                              Out of stock
                            </span>
                          ) : cardPromo ? (
                            <span
                              className="text-[7px] font-mono font-bold px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/35 truncate max-w-[75%]"
                              title={`${cardPromo.promotionName}: ${cardPromo.discountLabel}`}
                            >
                              {cardPromo.discountLabel}
                            </span>
                          ) : prod.badge ? (
                            <span className="text-[7px] font-mono font-bold px-1 py-0.5 rounded bg-zinc-500/20 text-zinc-300 border border-zinc-500/30">
                              {prod.badge}
                            </span>
                          ) : (
                            <span className="text-[7px] font-mono text-zinc-500">
                              #{prod.barcode.slice(-4)}
                            </span>
                          )}
                          <span
                            className={`text-[7px] font-mono shrink-0 ${
                              sellableStock <= 0 ? "text-rose-400 font-bold" : "text-zinc-500"
                            }`}
                            title={
                              (prod.reservedStock || 0) > 0
                                ? `${sellableStock} available (${prod.reservedStock} reserved for repairs)`
                                : `${prod.stock} in stock`
                            }
                          >
                            {sellableStock} stk{(prod.reservedStock || 0) > 0 ? ` · ${prod.reservedStock} rsv` : ""}
                          </span>
                        </div>

                        {/* Centered Firebase Product Image */}
                        <div className="flex-1 flex items-center justify-center overflow-hidden group-hover:scale-105 transition-transform duration-150 py-1">
                          <ProductImage imageUrl={prod.imageUrl} name={prod.name} className="w-12 h-12 rounded-xl shrink-0" />
                        </div>

                        {/* Product Title, Specs & Price */}
                        <div className="flex items-end justify-between leading-none mt-0.5">
                          <div className="min-w-0 pr-1">
                            <h3 className="text-[9px] font-bold text-zinc-100 truncate group-hover:text-zinc-300 transition-colors leading-tight">
                              {prod.name}
                            </h3>
                            {cardPromo ? (
                              <div className="flex items-baseline gap-1 mt-0.5 font-mono">
                                <span className="text-[9.5px] font-black text-emerald-300">
                                  {currency} {cardPromo.promoUnitPrice.toLocaleString()}
                                </span>
                                <span className="text-[7.5px] text-zinc-500 line-through">
                                  {prod.price.toLocaleString()}
                                </span>
                              </div>
                            ) : (
                              <div className="text-[9.5px] font-black text-white mt-0.5 font-mono">
                                {currency} {prod.price.toLocaleString()}
                              </div>
                            )}
                          </div>

                          {/* Plus Add Button (disabled when out of stock or max available in bill) */}
                          <button
                            type="button"
                            disabled={cardPlusDisabled}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (cardPlusDisabled) return;
                              addToCart(prod);
                            }}
                            className={`w-5 h-5 rounded-md border flex items-center justify-center transition-all shrink-0 shadow-sm ${
                              cardPlusDisabled
                                ? "bg-white/[0.02] border-white/[0.06] text-zinc-600 opacity-40 cursor-not-allowed"
                                : "bg-white/[0.06] group-hover:bg-zinc-600 text-zinc-300 group-hover:text-white border-white/[0.1] group-hover:border-zinc-500 cursor-pointer"
                            }`}
                            title={
                              cardOutOfStock
                                ? "Out of stock"
                                : cardPlusDisabled
                                ? `Max available stock (${Math.max(0, sellableStock)}) in bill`
                                : "Add to bill"
                            }
                          >
                            <Plus className="w-2.5 h-2.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* ── RIGHT AREA: CURRENT BILLING PANEL ── */}
          <aside className="w-[360px] lg:w-[410px] bg-[#0c0d16]/90 backdrop-blur-2xl border-l border-white/[0.07] flex flex-col shrink-0">
            {/* Header: Cart title + Clear All */}
            <div className="p-4 border-b border-white/[0.07] flex items-center justify-between shrink-0 bg-white/[0.01]">
              <div className="flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-zinc-400" />
                <h2 className="text-sm font-bold text-white tracking-tight">Current Bill</h2>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-zinc-500/15 border border-zinc-500/30 text-zinc-300 font-bold">
                  {cartTotalItemCount}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setIsBillTransferModalOpen(true)}
                  className="w-7 h-7 rounded-lg text-indigo-300 hover:text-white bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-500/25 flex items-center justify-center transition-colors cursor-pointer"
                  title={`Bill Transfer (${localDevice.friendlyName})`}
                >
                  <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-400" />
                </button>

                {cart.length > 0 && (
                  <button
                    type="button"
                    onClick={clearCart}
                    className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-red-400 transition-colors px-2 py-1 rounded-lg hover:bg-red-500/10 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Clear</span>
                  </button>
                )}
              </div>
            </div>

            {/* Real-Time Incoming Transferred Bills Banner (Targeted at this machine) */}
            {incomingTransfers.length > 0 && (
              <div className="px-3.5 pt-3 space-y-2 shrink-0">
                {incomingTransfers.slice(0, 2).map((trf) => (
                  <div
                    key={trf.id}
                    className="p-3 rounded-xl bg-indigo-500/15 border border-indigo-500/40 shadow-lg space-y-2 animate-in fade-in duration-150"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                        <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                        <span>Incoming Bill {trf.transferCode}</span>
                        <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-white/10 text-indigo-200">
                          from {trf.sourceDeviceName}
                        </span>
                      </div>
                      <span className="text-xs font-mono font-black text-emerald-300">
                        {trf.currency} {Number(trf.grandTotal || 0).toFixed(2)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-300">
                      <span className="truncate">
                        {trf.itemCount} {trf.itemCount === 1 ? "item" : "items"} • Sent by{" "}
                        {trf.senderDisplayName}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleRejectIncomingTransfer(trf)}
                          className="px-2 py-1 rounded-lg bg-white/[0.06] hover:bg-rose-500/20 text-[10px] text-zinc-300 hover:text-rose-200 cursor-pointer"
                        >
                          Dismiss
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAcceptIncomingTransfer(trf)}
                          className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-[10px] font-bold text-white cursor-pointer"
                        >
                          Accept Bill
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Scrollable Bill Items List (Groups Products & Services when both are present) */}
            <div className="flex-1 p-3.5 overflow-y-auto space-y-2">
              {cart.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-zinc-500 text-xs text-center p-6 space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-white/[0.02] border border-white/[0.06] flex items-center justify-center text-zinc-600 mb-1">
                    <ShoppingCart className="w-6 h-6" />
                  </div>
                  <div className="font-semibold text-zinc-300">Cart is empty</div>
                  <div className="text-zinc-500 max-w-xs text-[11px]">
                    Tap products or services from the grid, scan a barcode, or add a repair job to begin billing.
                  </div>
                </div>
              ) : (() => {
                const productLines = cart.filter((c) => c.lineType !== "service");
                const serviceLines = cart.filter((c) => c.lineType === "service");
                const hasBothTypes = productLines.length > 0 && serviceLines.length > 0;

                const renderCartLine = (item: CartItem) => {
                  const isService = item.lineType === "service";
                  const lineKey = getCartLineKey(item.product.id, item.variantId, item.lineKey);
                  const appliedPromo =
                    isService || item.isWarrantyZero || item.customPrice !== undefined
                      ? null
                      : cartPromotionPricing.byLineKey[lineKey] || null;
                  const originalGross = item.product.price * item.quantity;
                  const effectiveUnit = getEffectiveUnitPrice(item);
                  const grossLineTotal = roundMoney(effectiveUnit * item.quantity);
                  const itemDiscAmt =
                    activeDiscountScope === "item" ? getItemDiscountAmount(item) : 0;
                  const netLineTotal = roundMoney(Math.max(0, grossLineTotal - itemDiscAmt));
                  const isEditingThisItemDiscount = editingItemDiscountId === lineKey;
                  const isEditingThisPrice = editingPriceLineKey === lineKey;

                  return (
                    <div
                      key={lineKey}
                      className={`p-3 rounded-xl border transition-all flex flex-col gap-2 group ${
                        isService
                          ? "bg-orange-500/[0.04] hover:bg-orange-500/[0.07] border-orange-500/20"
                          : "bg-white/[0.025] hover:bg-white/[0.04] border-white/[0.06]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        {/* Thumbnail / Service Wrench Icon */}
                        <div className="w-10 h-10 rounded-lg bg-black/40 border border-white/5 flex items-center justify-center shrink-0 overflow-hidden">
                          {isService ? (
                            <Wrench className="w-4 h-4 text-orange-400" />
                          ) : (
                            <ProductImage imageUrl={item.product.imageUrl} name={item.product.name} className="w-full h-full rounded-lg" />
                          )}
                        </div>

                        {/* Info & Quantity controls */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span
                              className={`text-[8.5px] font-bold uppercase tracking-wider px-1.5 py-0.2 rounded border shrink-0 ${
                                isService
                                  ? "bg-orange-500/15 text-orange-300 border-orange-500/30"
                                  : "bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
                              }`}
                            >
                              {isService ? "Service" : "Product"}
                            </span>
                            {item.repairJobNumber && (
                              <span className="text-[8.5px] font-mono font-bold px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
                                {item.repairJobNumber}
                              </span>
                            )}
                            {item.isWarrantyZero && (
                              <span className="text-[8.5px] font-bold uppercase px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                                Warranty 0
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-bold text-zinc-200 truncate mt-0.5">
                            {item.product.name}
                          </div>
                          <div className="text-[10px] text-zinc-400 truncate">
                            {item.variant
                              ? `${item.variant}${item.product.specs ? ` • ${item.product.specs}` : ""}`
                              : item.product.specs}
                          </div>

                          {/* Applied Promotion Info (Original vs Promo Price, Discount Label & Promotion Name) */}
                          {appliedPromo && (
                            <div className="mt-1 space-y-0.5">
                              <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[9.5px] text-emerald-300 font-medium max-w-full">
                                <Tag className="w-2.5 h-2.5 shrink-0" />
                                <span className="truncate">{appliedPromo.promotionName}</span>
                                <span className="font-mono font-bold shrink-0">
                                  ({appliedPromo.discountLabel})
                                </span>
                              </div>
                              <div className="text-[10px] font-mono text-zinc-400">
                                <span className="line-through text-zinc-500 mr-1.5">
                                  {currency} {appliedPromo.originalUnitPrice.toLocaleString()}
                                </span>
                                <span className="text-emerald-300 font-semibold">
                                  {currency} {appliedPromo.promoUnitPrice.toLocaleString()}
                                </span>
                                <span className="text-zinc-500 ml-1">
                                  (-{currency} {appliedPromo.discountTotal.toLocaleString()})
                                </span>
                              </div>
                            </div>
                          )}

                          {/* Quantity Stepper + Service Price Override + Per-Line Discount Pill */}
                          <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                            {(() => {
                              const liveStock = getLiveStockForCartItem(item);
                              const canPlus = isService
                                ? true
                                : item.repairPartUsageId
                                ? false
                                : canIncreaseQuantity(
                                    item.quantity,
                                    liveStock,
                                    allowNegativeStock,
                                    1
                                  );
                              return (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => updateQuantity(lineKey, -1)}
                                    className="w-5 h-5 rounded-md bg-white/[0.06] hover:bg-white/[0.12] active:scale-95 text-zinc-300 flex items-center justify-center text-xs transition-colors cursor-pointer"
                                  >
                                    <Minus className="w-3 h-3" />
                                  </button>
                                  <span className="text-xs font-mono font-bold text-white px-1">
                                    {item.quantity}
                                  </span>
                                  <button
                                    type="button"
                                    disabled={!canPlus}
                                    onClick={() => updateQuantity(lineKey, 1)}
                                    className={`w-5 h-5 rounded-md flex items-center justify-center text-xs transition-colors ${
                                      canPlus
                                        ? "bg-white/[0.06] hover:bg-white/[0.12] active:scale-95 text-zinc-300 cursor-pointer"
                                        : "bg-white/[0.03] text-zinc-600 opacity-40 cursor-not-allowed"
                                    }`}
                                    title={
                                      item.repairPartUsageId
                                        ? "Quantity is locked to reserved repair part"
                                        : canPlus
                                        ? "Increase quantity"
                                        : `Max available stock reached (${Math.max(0, liveStock)} available)`
                                    }
                                  >
                                    <Plus className="w-3 h-3" />
                                  </button>
                                  {!isService && !item.repairPartUsageId && !allowNegativeStock && !canPlus && (
                                    <span className="text-[9px] font-mono text-amber-400">
                                      Max {Math.max(0, liveStock)}
                                    </span>
                                  )}
                                </div>
                              );
                            })()}

                            {/* Service line unit price override trigger */}
                            {isService && !item.isWarrantyZero && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (isEditingThisPrice) {
                                    setEditingPriceLineKey(null);
                                  } else {
                                    setEditingPriceLineKey(lineKey);
                                    setEditingPriceInput(String(effectiveUnit));
                                  }
                                }}
                                className="px-2 py-0.5 rounded-md text-[10px] font-mono bg-orange-500/10 hover:bg-orange-500/20 border border-orange-500/25 text-orange-200 cursor-pointer"
                                title="Override service price on this bill"
                              >
                                {currency} {effectiveUnit.toLocaleString()} ✎
                              </button>
                            )}

                            {canDiscount && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (activeDiscountScope !== "item") {
                                    setDiscountSetting((prev) => ({
                                      ...prev,
                                      scope: "item",
                                    }));
                                  }
                                  if (isEditingThisItemDiscount) {
                                    setEditingItemDiscountId(null);
                                  } else {
                                    setEditingItemDiscountId(lineKey);
                                    setItemDiscountMode(item.itemDiscountType || "fixed");
                                    setItemDiscountInput(
                                      item.itemDiscountValue ? String(item.itemDiscountValue) : ""
                                    );
                                  }
                                }}
                                className={`px-2 py-0.5 rounded-md text-[10px] font-mono flex items-center gap-1 border transition-colors cursor-pointer ${
                                  activeDiscountScope === "item" && itemDiscAmt > 0
                                    ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-300 font-semibold"
                                    : "bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.08] text-zinc-400 hover:text-zinc-200"
                                }`}
                                title="Set individual discount for this line"
                              >
                                <Tag className="w-2.5 h-2.5" />
                                <span>
                                  {activeDiscountScope === "item" && itemDiscAmt > 0
                                    ? item.itemDiscountType === "percentage"
                                      ? `-${item.itemDiscountValue}%`
                                      : `-${currency} ${itemDiscAmt.toFixed(0)}`
                                    : "+Item Disc"}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Line Total & Remove */}
                        <div className="text-right shrink-0 flex flex-col items-end justify-between h-full">
                          <button
                            type="button"
                            onClick={() => removeItem(lineKey)}
                            className="text-zinc-600 hover:text-red-400 transition-colors p-1 cursor-pointer"
                            title="Remove item"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                          <div className="mt-1">
                            {(appliedPromo ||
                              (activeDiscountScope === "item" && itemDiscAmt > 0)) && (
                              <div className="text-[10px] font-mono text-zinc-500 line-through">
                                {currency}{" "}
                                {(appliedPromo ? originalGross : grossLineTotal).toLocaleString(
                                  undefined,
                                  { minimumFractionDigits: 0 }
                                )}
                              </div>
                            )}
                            <div className="text-xs font-black text-white font-mono">
                              {currency} {netLineTotal.toLocaleString(undefined, { minimumFractionDigits: 0 })}
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Inline Service Price Override Editor */}
                      {isEditingThisPrice && (
                        <div className="pt-2 border-t border-orange-500/20 flex items-center gap-1.5 animate-in fade-in duration-150">
                          <span className="text-[10px] text-orange-300 font-semibold shrink-0">
                            Price ({currency}):
                          </span>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            value={editingPriceInput}
                            onChange={(e) => {
                              setEditingPriceInput(e.target.value);
                              updateLineCustomPrice(lineKey, parseFloat(e.target.value) || 0);
                            }}
                            className="flex-1 px-2.5 py-1 rounded-lg bg-black/50 border border-orange-500/30 text-xs font-mono text-white focus:outline-none focus:border-orange-400"
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={() => setEditingPriceLineKey(null)}
                            className="px-2.5 py-1 rounded-lg bg-orange-600 hover:bg-orange-500 text-[10px] font-bold text-white cursor-pointer"
                          >
                            Done
                          </button>
                        </div>
                      )}

                      {/* Inline Per-Line Discount Editor */}
                      {isEditingThisItemDiscount && activeDiscountScope === "item" && (
                        <div className="pt-2 border-t border-white/[0.06] flex items-center gap-1.5 animate-in fade-in duration-150">
                          <div className="flex items-center bg-black/40 p-0.5 rounded-lg border border-white/10 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setItemDiscountMode("fixed");
                                updateItemDiscount(
                                  lineKey,
                                  "fixed",
                                  parseFloat(itemDiscountInput) || 0
                                );
                              }}
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                                itemDiscountMode === "fixed"
                                  ? "bg-emerald-600 text-white"
                                  : "text-zinc-400 hover:text-zinc-200"
                              }`}
                            >
                              {currency}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setItemDiscountMode("percentage");
                                updateItemDiscount(
                                  lineKey,
                                  "percentage",
                                  parseFloat(itemDiscountInput) || 0
                                );
                              }}
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                                itemDiscountMode === "percentage"
                                  ? "bg-emerald-600 text-white"
                                  : "text-zinc-400 hover:text-zinc-200"
                              }`}
                            >
                              %
                            </button>
                          </div>

                          <input
                            type="number"
                            step="any"
                            min="0"
                            value={itemDiscountInput}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setItemDiscountInput(raw);
                              updateItemDiscount(
                                lineKey,
                                itemDiscountMode,
                                parseFloat(raw) || 0
                              );
                            }}
                            placeholder={
                              itemDiscountMode === "percentage"
                                ? "Discount %..."
                                : `Discount (${currency})...`
                            }
                            className="flex-1 px-2.5 py-1 rounded-lg bg-black/50 border border-white/10 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                          />

                          {itemDiscAmt > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setItemDiscountInput("");
                                updateItemDiscount(lineKey, itemDiscountMode, 0);
                              }}
                              className="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-[10px] text-rose-300 font-semibold cursor-pointer"
                            >
                              Clear
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setEditingItemDiscountId(null)}
                            className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[10px] font-bold text-white cursor-pointer"
                          >
                            Done
                          </button>
                        </div>
                      )}
                    </div>
                  );
                };

                if (hasBothTypes) {
                  return (
                    <div className="space-y-3">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between px-1">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">
                            Products ({productLines.length})
                          </span>
                          <span className="text-[10px] font-mono text-zinc-400">
                            {currency} {unifiedTotals.productSubtotal.toFixed(2)}
                          </span>
                        </div>
                        {productLines.map(renderCartLine)}
                      </div>
                      <div className="space-y-2 pt-2 border-t border-white/[0.07]">
                        <div className="flex items-center justify-between px-1">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-orange-300">
                            Services ({serviceLines.length})
                          </span>
                          <span className="text-[10px] font-mono text-zinc-400">
                            {currency} {unifiedTotals.serviceSubtotal.toFixed(2)}
                          </span>
                        </div>
                        {serviceLines.map(renderCartLine)}
                      </div>
                    </div>
                  );
                }

                return cart.map(renderCartLine);
              })()}
            </div>

            {/* Billing Financial Summary */}
            <div className="p-4 border-t border-white/[0.07] bg-[#0e0f19]/70 space-y-2.5 shrink-0">
              {cartPromotionPricing.totalPromotionDiscount > 0 && (
                <>
                  <div className="flex justify-between text-xs text-zinc-500">
                    <span>Original Price</span>
                    <span className="font-mono line-through">
                      {currency} {originalCatalogSubtotal.toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-xs text-emerald-300">
                    <span>
                      Promotions ({cartPromotionPricing.appliedCount}{" "}
                      {cartPromotionPricing.appliedCount === 1 ? "line" : "lines"})
                    </span>
                    <span className="font-mono font-semibold">
                      -{currency} {cartPromotionPricing.totalPromotionDiscount.toFixed(2)}
                    </span>
                  </div>
                </>
              )}

              {/* Subtotal */}
              <div className="flex justify-between text-xs text-zinc-400">
                <span>Subtotal</span>
                <span className="font-mono text-zinc-200">{currency} {subtotal.toFixed(2)}</span>
              </div>

              {/* Discount Row with Scope Switcher (Group Discount vs Each Product Discount) */}
              <div className="relative">
                <div className="flex justify-between items-center text-xs">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setIsDiscountPopoverOpen(!isDiscountPopoverOpen)}
                      className="flex items-center gap-1.5 text-zinc-300 hover:text-white transition-colors cursor-pointer"
                    >
                      <Tag className="w-3.5 h-3.5 text-zinc-400" />
                      <span>
                        {activeDiscountScope === "item"
                          ? "Each Product Discount"
                          : `Group Discount${
                              discountSetting.value > 0
                                ? discountSetting.type === "percentage"
                                  ? ` (${discountSetting.value}%)`
                                  : ` (${currency} ${discountSetting.value})`
                                : ""
                            }`}
                      </span>
                      <span className="text-[10px] text-indigo-400 underline ml-0.5">
                        {discountAmount > 0 ? "Edit" : "+Add"}
                      </span>
                    </button>

                    {/* Quick Scope Toggle Pill: Group vs Each Product */}
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-black/40 border border-white/[0.08] text-[10px]">
                      <button
                        type="button"
                        onClick={() => {
                          setDiscountSetting((prev) => ({ ...prev, scope: "group" }));
                          setEditingItemDiscountId(null);
                        }}
                        className={`px-1.5 py-0.5 rounded-md font-semibold transition-colors cursor-pointer ${
                          activeDiscountScope === "group"
                            ? "bg-white/15 text-white"
                            : "text-zinc-500 hover:text-zinc-300"
                        }`}
                        title="Apply a single group discount to the whole bill"
                      >
                        Group
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDiscountSetting((prev) => ({ ...prev, scope: "item" }))
                        }
                        className={`px-1.5 py-0.5 rounded-md font-semibold transition-colors cursor-pointer ${
                          activeDiscountScope === "item"
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "text-zinc-500 hover:text-zinc-300"
                        }`}
                        title="Apply individual discounts to each product"
                      >
                        Each Product
                      </button>
                    </div>
                  </div>

                  <span className="font-mono text-emerald-400">
                    -{discountAmount > 0 ? `${currency} ${discountAmount.toFixed(2)}` : `${currency} 0.00`}
                  </span>
                </div>

                {/* Centered Modal for Choosing Group Discount vs Each Product Discount */}
                {isDiscountPopoverOpen && (
                  <div
                    className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-150"
                    onClick={() => setIsDiscountPopoverOpen(false)}
                  >
                    <div
                      className="w-full max-w-md rounded-2xl bg-[#10121c] border border-white/10 shadow-[0_24px_80px_rgba(0,0,0,0.9)] p-5 space-y-4 text-zinc-100 animate-in zoom-in-95 duration-150"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
                            <Tag className="w-4 h-4" />
                          </div>
                          <div>
                            <h3 className="text-sm font-bold text-white">Apply Bill Discount</h3>
                            <p className="text-[11px] text-zinc-400">
                              Choose between Group Discount or Each Product Discount
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setIsDiscountPopoverOpen(false)}
                          className="w-8 h-8 rounded-xl bg-white/[0.04] hover:bg-white/[0.1] border border-white/[0.07] flex items-center justify-center text-zinc-400 hover:text-white transition-colors cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Top Scope Switcher: Group Discount vs Each Product Discount */}
                      <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-black/50 border border-white/10">
                        <button
                          type="button"
                          onClick={() =>
                            setDiscountSetting((prev) => ({ ...prev, scope: "group" }))
                          }
                          className={`py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                            activeDiscountScope === "group"
                              ? "bg-indigo-600 text-white shadow"
                              : "text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          Group Discount
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setDiscountSetting((prev) => ({ ...prev, scope: "item" }))
                          }
                          className={`py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                            activeDiscountScope === "item"
                              ? "bg-emerald-600 text-white shadow"
                              : "text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          Each Product Discount
                        </button>
                      </div>

                      {activeDiscountScope === "group" ? (
                        <div className="space-y-3.5">
                          {/* Mode Toggle: Percentage vs Fixed */}
                          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-black/40 border border-white/10">
                            <button
                              type="button"
                              onClick={() =>
                                setDiscountSetting((prev) => ({ ...prev, type: "percentage" }))
                              }
                              className={`py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                                discountSetting.type === "percentage"
                                  ? "bg-zinc-700 text-white"
                                  : "text-zinc-400 hover:text-zinc-200"
                              }`}
                            >
                              <Percent className="w-3.5 h-3.5" />
                              <span>Percent (%)</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setDiscountSetting((prev) => ({ ...prev, type: "fixed" }))
                              }
                              className={`py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                                discountSetting.type === "fixed"
                                  ? "bg-zinc-700 text-white"
                                  : "text-zinc-400 hover:text-zinc-200"
                              }`}
                            >
                              <DollarSign className="w-3.5 h-3.5" />
                              <span>Fixed ({currency})</span>
                            </button>
                          </div>

                          {/* Presets */}
                          <div className="flex gap-2">
                            {discountSetting.type === "percentage"
                              ? [5, 10, 15, 20].map((pct) => (
                                  <button
                                    key={pct}
                                    type="button"
                                    onClick={() => {
                                      setDiscountInputValue(pct.toString());
                                      setDiscountSetting((prev) => ({
                                        ...prev,
                                        scope: "group",
                                        value: pct,
                                      }));
                                    }}
                                    className="flex-1 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/[0.07] text-xs font-mono text-zinc-200 transition-colors cursor-pointer"
                                  >
                                    {pct}%
                                  </button>
                                ))
                              : [50, 100, 250, 500].map((fxd) => (
                                  <button
                                    key={fxd}
                                    type="button"
                                    onClick={() => {
                                      setDiscountInputValue(fxd.toString());
                                      setDiscountSetting((prev) => ({
                                        ...prev,
                                        scope: "group",
                                        value: fxd,
                                      }));
                                    }}
                                    className="flex-1 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/[0.07] text-xs font-mono text-zinc-200 transition-colors cursor-pointer"
                                  >
                                    {currency} {fxd}
                                  </button>
                                ))}
                          </div>

                          {/* Custom Input */}
                          <div className="flex gap-2">
                            <input
                              type="number"
                              step="any"
                              value={discountInputValue}
                              onChange={(e) => setDiscountInputValue(e.target.value)}
                              placeholder="Enter custom group discount..."
                              className="flex-1 px-3.5 py-2 rounded-xl bg-black/50 border border-white/10 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                            />
                            <button
                              type="button"
                              onClick={applyDiscount}
                              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white transition-colors cursor-pointer"
                            >
                              Apply
                            </button>
                          </div>
                        </div>
                      ) : (
                        /* Each Product Discount List inside Centered Modal */
                        <div className="space-y-3">
                          {cart.length === 0 ? (
                            <p className="text-xs text-zinc-400 text-center py-6">
                              Add products to the bill to set individual product discounts.
                            </p>
                          ) : (
                            <div className="max-h-64 overflow-y-auto space-y-2 pr-1">
                              {cart.map((item) => {
                                const lineKey = getCartLineKey(
                                  item.product.id,
                                  item.variantId,
                                  item.lineKey
                                );
                                const mode = item.itemDiscountType || "fixed";
                                const val = item.itemDiscountValue ?? 0;
                                return (
                                  <div
                                    key={lineKey}
                                    className="p-2.5 rounded-xl bg-black/40 border border-white/[0.08] space-y-2"
                                  >
                                    <div className="flex items-center justify-between text-xs">
                                      <span className="font-semibold text-white truncate pr-2">
                                        {item.quantity}× {item.product.name}
                                      </span>
                                      <span className="font-mono text-zinc-400 shrink-0">
                                        {currency}{" "}
                                        {(getEffectiveUnitPrice(item) * item.quantity).toFixed(0)}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <div className="flex bg-black/60 p-0.5 rounded-lg border border-white/10">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            updateItemDiscount(lineKey, "fixed", val)
                                          }
                                          className={`px-2 py-1 rounded-md text-[10px] font-bold cursor-pointer ${
                                            mode === "fixed"
                                              ? "bg-emerald-600 text-white"
                                              : "text-zinc-400"
                                          }`}
                                        >
                                          {currency}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            updateItemDiscount(lineKey, "percentage", val)
                                          }
                                          className={`px-2 py-1 rounded-md text-[10px] font-bold cursor-pointer ${
                                            mode === "percentage"
                                              ? "bg-emerald-600 text-white"
                                              : "text-zinc-400"
                                          }`}
                                        >
                                          %
                                        </button>
                                      </div>
                                      <input
                                        type="number"
                                        step="any"
                                        min="0"
                                        value={val || ""}
                                        onChange={(e) =>
                                          updateItemDiscount(
                                            lineKey,
                                            mode,
                                            parseFloat(e.target.value) || 0
                                          )
                                        }
                                        placeholder={
                                          mode === "percentage" ? "0%" : `${currency} 0`
                                        }
                                        className="flex-1 px-3 py-1.5 rounded-lg bg-black/60 border border-white/10 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                                      />
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => setIsDiscountPopoverOpen(false)}
                            className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white cursor-pointer"
                          >
                            Done
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Tax */}
              <div className="flex justify-between text-xs text-zinc-400">
                <span>{taxLabel} ({taxRatePct}%)</span>
                <span className="font-mono text-zinc-200">{currency} {taxAmount.toFixed(2)}</span>
              </div>

              {/* Grand Total Row (+ Advance Paid & Balance Due when repair advance applies) */}
              <div className="pt-2 border-t border-white/[0.07] space-y-1">
                <div className="flex justify-between items-baseline">
                  <span className="text-sm font-bold text-white uppercase tracking-wider">
                    {advanceDeduction > 0 ? "Bill Total" : "Total"}
                  </span>
                  <div
                    className={`font-black text-white font-mono tracking-tight ${
                      advanceDeduction > 0 ? "text-base" : "text-2xl"
                    }`}
                  >
                    {currency} {grandTotal.toFixed(2)}
                  </div>
                </div>
                {advanceDeduction > 0 && (
                  <>
                    <div className="flex justify-between text-xs text-emerald-400">
                      <span>Advance Paid ({linkedRepairJobs.map((j) => j.jobNumber).join(", ")})</span>
                      <span className="font-mono font-semibold">
                        -{currency} {advanceDeduction.toFixed(2)}
                      </span>
                    </div>
                    <div className="flex justify-between items-baseline pt-1">
                      <span className="text-sm font-bold text-orange-300 uppercase tracking-wider">
                        Balance Due
                      </span>
                      <div className="text-2xl font-black text-white font-mono tracking-tight">
                        {currency} {balanceDue.toFixed(2)}
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Customer Attach Section */}
              <div className="pt-1">
                {selectedCustomer ? (
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-zinc-900/60 border border-zinc-800 text-xs font-mono transition-all">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-7 h-7 rounded-lg bg-zinc-800 border border-zinc-700 flex items-center justify-center font-bold text-zinc-200 text-xs flex-shrink-0">
                        {selectedCustomer.name.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="font-semibold text-zinc-100 truncate">{selectedCustomer.name}</p>
                          {selectedCustomer.pointsBalance > 0 && (
                            <span className="flex items-center gap-0.5 text-[9px] font-bold text-amber-300 bg-amber-950/60 px-1 py-0.2 rounded border border-amber-600/30">
                              <Star className="w-2.5 h-2.5 fill-amber-400" />
                              {selectedCustomer.pointsBalance}
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-zinc-400 truncate">{selectedCustomer.phone}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setCustomerModalInitialMode("search");
                          setIsCustomerPickerOpen(true);
                        }}
                        className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white text-[10px] font-medium transition-colors cursor-pointer"
                        title="Change Customer (Alt+A)"
                      >
                        Change
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedCustomer(null);
                        }}
                        className="w-6 h-6 flex items-center justify-center rounded-lg hover:bg-red-950/50 text-zinc-500 hover:text-red-400 transition-colors cursor-pointer"
                        title="Remove customer from bill"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomerModalInitialMode("search");
                      setIsCustomerPickerOpen(true);
                    }}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.08] hover:border-white/[0.15] text-xs font-mono text-zinc-400 hover:text-zinc-200 transition-all cursor-pointer group"
                    title="Attach customer to bill (Shortcut: Alt+A or Alt+C)"
                  >
                    <div className="flex items-center gap-2 truncate">
                      <User className="w-3.5 h-3.5 text-zinc-500 group-hover:text-zinc-300 flex-shrink-0" />
                      <span className="truncate">Walk-in Guest — Attach Customer</span>
                    </div>
                    <kbd className="px-1.5 py-0.5 text-[9px] font-mono text-zinc-500 bg-white/[0.04] border border-white/[0.08] rounded group-hover:text-zinc-300">
                      Alt+A
                    </kbd>
                  </button>
                )}
              </div>

              {/* Quick Payment Method Selector (Sleek Segmented Pill Bar) */}
              <div className="pt-1 space-y-2">
                <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-black/40 border border-white/[0.07]">
                  {[
                    { id: "cash", label: "Cash", icon: Banknote, dot: "text-emerald-400" },
                    { id: "card", label: "Card", icon: CreditCard, dot: "text-sky-400" },
                    { id: "bank", label: "Transfer", icon: Building2, dot: "text-amber-400" },
                    { id: "mobile", label: "QR Pay", icon: Smartphone, dot: "text-purple-400" },
                  ].map((pm) => {
                    const Icon = pm.icon;
                    const isSelected = selectedQuickPayment === pm.id;
                    return (
                      <button
                        key={pm.id}
                        type="button"
                        onClick={() => setSelectedQuickPayment(pm.id as any)}
                        className={`py-1.5 px-1.5 rounded-lg flex items-center justify-center gap-1 transition-all cursor-pointer ${
                          isSelected
                            ? "bg-white/[0.1] border border-white/[0.12] text-white shadow-sm"
                            : "text-zinc-400 hover:text-zinc-200 border border-transparent"
                        }`}
                        title={pm.label}
                      >
                        <Icon className={`w-3.5 h-3.5 shrink-0 ${isSelected ? pm.dot : "text-zinc-500"}`} />
                        <span className="text-[10px] font-semibold leading-tight truncate">
                          {pm.label}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Minimalist Inline Cash Balance Strip (Visible when Cash is selected & cart has items) */}
                {selectedQuickPayment === "cash" && cart.length > 0 && (() => {
                  const payableNow = advanceDeduction > 0 ? balanceDue : grandTotal;
                  const activeCashVal =
                    inlineCashTendered !== ""
                      ? parseFloat(inlineCashTendered) || 0
                      : payableNow;
                  const inlineDiff = activeCashVal - payableNow;
                  const inlineChange = Math.max(0, inlineDiff);
                  const inlineShort = Math.max(0, -inlineDiff);
                  const isInlineSufficient = activeCashVal >= payableNow - 0.001;
                  const roundedNote = Math.ceil(payableNow / 100) * 100;

                  return (
                    <div className="p-2.5 rounded-xl bg-white/[0.025] border border-white/[0.08] space-y-2 animate-in fade-in duration-150">
                      <div className="grid grid-cols-2 gap-2 items-center">
                        {/* Left: Cash Received Inline Input */}
                        <div className="pr-2 border-r border-white/[0.07]">
                          <div className="flex items-center justify-between text-[10px] text-zinc-400">
                            <span>Cash Received</span>
                            {inlineCashTendered !== "" && (
                              <button
                                type="button"
                                onClick={() => setInlineCashTendered("")}
                                className="text-[9px] text-emerald-400 hover:underline cursor-pointer"
                              >
                                Exact
                              </button>
                            )}
                          </div>
                          <div className="flex items-baseline gap-1 mt-0.5">
                            <span className="text-[10px] font-mono text-zinc-500">{currency}</span>
                            <input
                              type="number"
                              step="any"
                              value={inlineCashTendered}
                              placeholder={payableNow.toFixed(2)}
                              onChange={(e) => setInlineCashTendered(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && isInlineSufficient && canCreateSales) {
                                  e.preventDefault();
                                  handleCompleteSale("cash", activeCashVal, inlineChange);
                                }
                              }}
                              className="w-full bg-transparent font-mono text-xs font-bold text-white placeholder-zinc-500 focus:outline-none border-b border-dashed border-white/20 focus:border-emerald-400 pb-0.5"
                            />
                          </div>
                        </div>

                        {/* Right: Live Cash Balance / Change Due */}
                        <div className="pl-1 flex flex-col justify-between text-right">
                          <span
                            className={`text-[10px] font-semibold uppercase tracking-wider ${
                              isInlineSufficient ? "text-emerald-400" : "text-rose-400"
                            }`}
                          >
                            {isInlineSufficient ? "Cash Balance" : "Shortfall"}
                          </span>
                          <div
                            className={`text-xs sm:text-sm font-black font-mono tracking-tight mt-0.5 ${
                              isInlineSufficient ? "text-emerald-400" : "text-rose-400"
                            }`}
                          >
                            {isInlineSufficient
                              ? `${currency} ${inlineChange.toFixed(2)}`
                              : `-${currency} ${inlineShort.toFixed(2)}`}
                          </div>
                        </div>
                      </div>

                      {/* Micro Denomination Chips */}
                      <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pt-0.5">
                        <button
                          type="button"
                          onClick={() => setInlineCashTendered(payableNow.toFixed(2))}
                          className="px-2 py-0.5 rounded-md bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.07] text-[10px] font-mono text-zinc-300 shrink-0 cursor-pointer"
                        >
                          Exact
                        </button>
                        {roundedNote > payableNow && (
                          <button
                            type="button"
                            onClick={() => setInlineCashTendered(roundedNote.toString())}
                            className="px-2 py-0.5 rounded-md bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.07] text-[10px] font-mono text-zinc-300 shrink-0 cursor-pointer"
                          >
                            {roundedNote}
                          </button>
                        )}
                        {[1000, 2000, 5000]
                          .filter((n) => n >= payableNow && n !== roundedNote)
                          .slice(0, 3)
                          .map((note) => (
                            <button
                              key={note}
                              type="button"
                              onClick={() => setInlineCashTendered(note.toString())}
                              className="px-2 py-0.5 rounded-md bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.07] text-[10px] font-mono text-zinc-300 shrink-0 cursor-pointer"
                            >
                              {note.toLocaleString()}
                            </button>
                          ))}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Compact Bill Transfer Icon Button + Big Pay Now Button */}
              <div className="pt-1 flex items-center gap-2">
                {cart.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setIsBillTransferModalOpen(true)}
                    className="w-12 h-[52px] shrink-0 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/35 text-indigo-300 hover:text-white flex items-center justify-center transition-all cursor-pointer group shadow-sm"
                    title="Transfer bill to another machine"
                  >
                    <ArrowLeftRight className="w-4 h-4 text-indigo-400 group-hover:rotate-180 transition-transform duration-300" />
                  </button>
                )}

                <button
                  type="button"
                  disabled={cart.length === 0 || !canCreateSales}
                  onClick={() => setIsPaymentModalOpen(true)}
                  className={`flex-1 py-3.5 px-4 rounded-xl active:scale-[0.99] disabled:pointer-events-none text-white font-bold flex items-center justify-between transition-all cursor-pointer group ${
                    cart.length === 0 || !canCreateSales
                      ? "bg-gradient-to-r from-zinc-700 via-zinc-600 to-zinc-600 shadow-lg shadow-zinc-900/20 opacity-35"
                      : "bg-gradient-to-r from-[#ea4815] via-[#f95721] to-[#ff6229] hover:from-[#f95721] hover:via-[#ff6229] hover:to-[#ff7340] shadow-lg shadow-orange-600/30 hover:shadow-orange-500/50"
                  }`}
                  title={!canCreateSales ? "Your account does not have permission to process sales" : "Proceed to Payment"}
                >
                  <span className="text-sm tracking-wide">
                    {!canCreateSales ? "Checkout Restricted" : "Pay Now"}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-base font-mono font-black">
                      {currency} {(advanceDeduction > 0 ? balanceDue : grandTotal).toFixed(2)}
                    </span>
                    <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                  </div>
                </button>
              </div>
            </div>
          </aside>
        </div>
        )}
      </div>

      {/* ── MODALS ── */}
      {/* 1. Barcode Scanner Modal */}
      <BarcodeScannerModal
        isOpen={isBarcodeModalOpen}
        onClose={() => setIsBarcodeModalOpen(false)}
        onScanItem={addToCart}
        products={products}
      />

      {/* 2. Payment Checkout Modal (Cash / Card) */}
      <PaymentModal
        isOpen={isPaymentModalOpen}
        onClose={() => setIsPaymentModalOpen(false)}
        onCompleteSale={handleCompleteSale}
        cart={cart}
        subtotal={subtotal}
        discountSetting={discountSetting}
        discountAmount={discountAmount}
        taxAmount={taxAmount}
        grandTotal={grandTotal}
        advanceDeduction={advanceDeduction}
        balanceDue={balanceDue}
        initialMethod={selectedQuickPayment}
        initialCashTendered={inlineCashTendered || undefined}
        currency={currency}
      />

      {/* 3. Printable Receipt & Completion Modal */}
      <ReceiptModal
        isOpen={isReceiptOpen}
        onClose={() => setIsReceiptOpen(false)}
        onNewSale={handleNewSale}
        persistedSale={persistedSale}
        customer={
          selectedCustomer
            ? {
                customerId: selectedCustomer.customerId,
                name: selectedCustomer.name,
                phone: selectedCustomer.phone,
                email: selectedCustomer.email,
              }
            : null
        }
        cart={cart}
        subtotal={subtotal}
        discountSetting={discountSetting}
        discountAmount={discountAmount}
        taxAmount={taxAmount}
        grandTotal={grandTotal}
        advancePaidAmount={advanceDeduction}
        balanceCollected={balanceDue}
        paymentMethod={receiptData.method}
        cashTendered={receiptData.tendered}
        changeDue={receiptData.change}
        cashierName={user.displayName || user.username}
        shopName={shop.shopName}
        shopId={shop.shopId}
        branchName={activeBranchName}
      />

      {/* 4. Sale Processing Loading Indicator */}
      {isSavingSale && (
        <div
          role="status"
          aria-live="polite"
          aria-label="Processing"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm animate-in fade-in duration-150"
        >
          <div className="w-10 h-10 rounded-full border-2 border-orange-500/25 border-t-orange-500 animate-spin" />
        </div>
      )}

      {/* 5. Customer Picker Modal */}
      {isCustomerPickerOpen && shop?.shopId && (
        <CustomerPickerModal
          shopId={shop.shopId}
          selectedCustomerId={selectedCustomer?.customerId ?? null}
          initialMode={customerModalInitialMode}
          currentUser={{
            userId: shopAuth?.user?.uid || "cashier",
            username: shopAuth?.user?.username || "Cashier",
            role: shopAuth?.user?.role || "cashier",
            displayName: shopAuth?.user?.displayName,
          }}
          onSelect={(customer) => setSelectedCustomer(customer)}
          onClose={() => setIsCustomerPickerOpen(false)}
        />
      )}

      {/* 6. Inter-Machine Bill Transfer & Device Management Modal */}
      <BillTransferModal
        isOpen={isBillTransferModalOpen}
        onClose={() => setIsBillTransferModalOpen(false)}
        shopId={shop.shopId}
        shopName={shop.shopName}
        branchId={activeBranchId}
        branchName={activeBranchName}
        currentUser={{
          userId: user.uid,
          username: user.username,
          displayName: user.displayName || user.username,
          role: user.role,
        }}
        localDevice={localDevice}
        onLocalDeviceUpdated={(updated) => {
          setLocalDevice({
            deviceId: updated.id,
            shopId: updated.shopId,
            friendlyName: updated.friendlyName,
            deviceRole: updated.deviceRole,
            locationLabel: updated.locationLabel || "Main Counter",
            usbPrintAgentEnabled: updated.usbPrintAgentEnabled,
            usbPrinterFriendlyName:
              updated.usbPrinterFriendlyName || "USB Thermal Receipt Printer (80mm)",
            usbAgentPort: updated.usbAgentPort || 9100,
            usbPaperWidth: updated.usbPaperWidth || "80mm",
            autoPrintIncomingTransfers: updated.autoPrintIncomingTransfers ?? true,
            autoAcceptIncomingTransfers: updated.autoAcceptIncomingTransfers ?? false,
          });
        }}
        devices={shopDevices}
        cart={cart}
        subtotal={subtotal}
        discountSetting={discountSetting}
        discountAmount={discountAmount}
        taxLabel={taxLabel}
        taxRatePct={taxRatePct}
        taxAmount={taxAmount}
        grandTotal={grandTotal}
        currency={currency}
        preferredPaymentMethod={selectedQuickPayment}
        selectedCustomer={
          selectedCustomer
            ? {
                customerId: selectedCustomer.customerId,
                name: selectedCustomer.name,
                phone: selectedCustomer.phone,
                email: selectedCustomer.email,
                pointsBalance: selectedCustomer.pointsBalance,
              }
            : null
        }
        onTransferSuccess={(transfer, clearLocalCart) => {
          if (clearLocalCart) {
            setCart([]);
            setDiscountSetting({ type: "fixed", value: 0 });
            setDiscountInputValue("0");
            setInlineCashTendered("");
            setSelectedCustomer(null);
          }
          setTransferToast(
            `Transferred ${transfer.transferCode} to ${transfer.targetDeviceName}`
          );
          setTimeout(() => setTransferToast(null), 4000);
        }}
      />

      {/* 7. Animated Incoming Transferred Bill Notification Popup on Receiving Machine */}
      {incomingTransfers.length > 0 && (() => {
        const activeIncoming = incomingTransfers[0];
        return (
          <div className="fixed bottom-5 right-5 z-50 w-full max-w-sm animate-in slide-in-from-bottom-8 zoom-in-95 fade-in duration-300">
            <div className="relative rounded-2xl bg-[#0d101b]/95 backdrop-blur-2xl border border-indigo-500/50 shadow-[0_20px_60px_rgba(79,70,229,0.35)] overflow-hidden p-4 space-y-3">
              {/* Top Animated Glow Strip */}
              <div className="absolute top-0 inset-x-0 h-1 bg-gradient-to-r from-indigo-500 via-emerald-400 to-indigo-500 animate-pulse" />

              {/* Header: Computer Icon + Sender Info */}
              <div className="flex items-start justify-between gap-3 pt-1">
                <div className="flex items-center gap-2.5">
                  <div className="relative w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-indigo-300 shrink-0">
                    <Monitor className="w-5 h-5" />
                    <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-emerald-400 border-2 border-[#0d101b] animate-ping" />
                    <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-emerald-400 border-2 border-[#0d101b]" />
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-white">
                        New Bill Received
                      </span>
                      <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-indigo-500/25 text-indigo-200 border border-indigo-500/40 font-bold">
                        {activeIncoming.transferCode}
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-300 mt-0.5">
                      From <strong>{activeIncoming.sourceDeviceName}</strong> •{" "}
                      {activeIncoming.senderDisplayName}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleRejectIncomingTransfer(activeIncoming)}
                  className="p-1 rounded-lg bg-white/5 hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300 cursor-pointer"
                  title="Decline Transfer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Animated Bill Paper Preview Card */}
              <div className="p-3 rounded-xl bg-white/[0.04] border border-white/[0.08] space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-mono text-zinc-400 border-b border-dashed border-white/10 pb-1.5">
                  <span>
                    {activeIncoming.itemCount}{" "}
                    {activeIncoming.itemCount === 1 ? "ITEM" : "ITEMS"}
                  </span>
                  <span>
                    {activeIncoming.customer
                      ? activeIncoming.customer.name
                      : "Walk-in Guest"}
                  </span>
                </div>

                <div className="max-h-24 overflow-y-auto space-y-1 pr-1">
                  {activeIncoming.cartItems.slice(0, 4).map((ci, idx) => (
                    <div
                      key={`${ci.product.id}_${idx}`}
                      className="flex items-center justify-between text-[11px]"
                    >
                      <span className="text-zinc-200 truncate pr-2">
                        {ci.quantity}× {ci.product.name}
                      </span>
                      <span className="font-mono text-zinc-300 shrink-0">
                        {activeIncoming.currency}{" "}
                        {((ci.customPrice ?? ci.product.price) * ci.quantity).toFixed(2)}
                      </span>
                    </div>
                  ))}
                  {activeIncoming.cartItems.length > 4 && (
                    <div className="text-[10px] text-zinc-400 italic">
                      +{activeIncoming.cartItems.length - 4} more items...
                    </div>
                  )}
                </div>

                <div className="pt-1.5 border-t border-dashed border-white/10 flex items-center justify-between">
                  <span className="text-[11px] font-bold text-zinc-300 uppercase">
                    Bill Total
                  </span>
                  <span className="text-sm font-black font-mono text-emerald-400">
                    {activeIncoming.currency}{" "}
                    {Number(activeIncoming.grandTotal || 0).toFixed(2)}
                  </span>
                </div>
              </div>

              {/* Approve & Print / Load to Cart Buttons */}
              <div className="grid grid-cols-2 gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => handleAcceptIncomingTransfer(activeIncoming)}
                  className="py-2 px-3 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.1] text-xs font-semibold text-zinc-200 cursor-pointer transition-colors"
                >
                  Load to Cart
                </button>
                <button
                  type="button"
                  onClick={() => handleApproveAndPrintIncomingTransfer(activeIncoming)}
                  className="py-2 px-3 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-xs font-bold text-white flex items-center justify-center gap-1.5 shadow-lg shadow-emerald-600/30 cursor-pointer transition-all"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Approve & Print</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 8. Product Variant Selector Modal */}
      {variantPickerProduct && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-[#10121a] border border-white/10 shadow-2xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between">
              <div>
                <h3 className="text-xs font-bold text-white">
                  Select Variant — {variantPickerProduct.name}
                </h3>
                <p className="text-[10px] text-zinc-400">
                  Choose a variant to add to the current bill
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVariantPickerProduct(null)}
                className="p-1 rounded-lg bg-white/5 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 max-h-72 overflow-y-auto space-y-2">
              {(variantPickerProduct.variants || []).map((v) => {
                const vLabel =
                  [v.size, v.color].filter(Boolean).join(" / ") || v.sku;
                const vStock = getSellableStock(v.stockQuantity, v.reservedQuantity);
                const vOutOfStock = isStockBlocked(vStock, allowNegativeStock);
                const vCartQty =
                  cart.find(
                    (c) =>
                      c.lineType !== "service" &&
                      !c.repairPartUsageId &&
                      getCartLineKey(c.product.id, c.variantId) ===
                        getCartLineKey(variantPickerProduct.id, v.id)
                  )?.quantity || 0;
                const vAtLimit =
                  !allowNegativeStock &&
                  !canIncreaseQuantity(vCartQty, vStock, allowNegativeStock, 1);
                const vDisabled = vOutOfStock || vAtLimit;
                const vPromo = findBestPromotionForLine(
                  {
                    lineKey: `${variantPickerProduct.id}__${v.id}`,
                    productId: variantPickerProduct.id,
                    variantId: v.id,
                    categoryId: variantPickerProduct.category,
                    brandId: variantPickerProduct.brandId,
                    brandName: variantPickerProduct.brand,
                    unitPrice: v.sellingPrice,
                    quantity: 1,
                  },
                  shopPromotions,
                  promoClockMs,
                  currency
                );
                return (
                  <button
                    key={v.id}
                    type="button"
                    disabled={vDisabled}
                    onClick={() => {
                      if (vDisabled) return;
                      addProductOrVariantToCart(variantPickerProduct, v);
                      setVariantPickerProduct(null);
                    }}
                    className={`w-full p-3 rounded-xl border flex items-center justify-between text-left transition-all ${
                      vDisabled
                        ? "bg-white/[0.015] border-rose-500/20 opacity-55 cursor-not-allowed"
                        : "bg-white/[0.03] hover:bg-white/[0.07] border-white/10 cursor-pointer"
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-white">{vLabel}</span>
                        {vOutOfStock ? (
                          <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/35">
                            Out of stock
                          </span>
                        ) : vAtLimit ? (
                          <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/35">
                            Max in bill
                          </span>
                        ) : null}
                      </div>
                      <div
                        className={`text-[10px] font-mono ${
                          vStock <= 0 ? "text-rose-400" : "text-zinc-400"
                        }`}
                      >
                        SKU: {v.sku} • {vStock} in stock
                      </div>
                      {vPromo && (
                        <div className="text-[10px] text-emerald-300 mt-0.5">
                          {vPromo.promotionName} ({vPromo.discountLabel})
                        </div>
                      )}
                    </div>
                    <div className="text-right font-mono text-xs">
                      {vPromo ? (
                        <>
                          <div className="text-[10px] text-zinc-500 line-through">
                            {currency} {v.sellingPrice.toLocaleString()}
                          </div>
                          <div className="font-bold text-emerald-300">
                            {currency} {vPromo.promoUnitPrice.toLocaleString()}
                          </div>
                        </>
                      ) : (
                        <div className="font-bold text-white">
                          {currency} {v.sellingPrice.toLocaleString()}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 9. Real-Time Bill Transfer Notification Toast */}
      {transferToast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-full bg-[#111422]/95 border border-indigo-500/40 text-white text-xs font-semibold shadow-2xl flex items-center gap-2 backdrop-blur animate-in fade-in duration-150">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{transferToast}</span>
        </div>
      )}

      {/* 10. Stock Limit / Out-of-Stock Guard Toast */}
      {stockAlertToast && (
        <div className="fixed bottom-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-full bg-[#1a1014]/95 border border-rose-500/45 text-rose-100 text-xs font-semibold shadow-2xl flex items-center gap-2 backdrop-blur animate-in fade-in duration-150">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{stockAlertToast}</span>
        </div>
      )}
      {/* 11. Custom Service Quick-Add Modal */}
      {isCustomServiceOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => setIsCustomServiceOpen(false)}
        >
          <form
            onSubmit={handleAddCustomService}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-[#10121a] border border-white/10 shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400">
                  <Wrench className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Add Custom Service</h3>
                  <p className="text-[11px] text-zinc-400">
                    One-off service line — never deducts inventory stock
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsCustomServiceOpen(false)}
                className="p-1.5 rounded-lg bg-white/5 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Service Name *
                </label>
                <input
                  type="text"
                  required
                  value={customServiceName}
                  onChange={(e) => setCustomServiceName(e.target.value)}
                  placeholder="e.g. Data Recovery, Water Damage Cleaning..."
                  className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-xs text-white focus:outline-none focus:border-orange-500"
                  autoFocus
                />
              </div>

              {shopRepairParts.length > 0 && (
                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Repair Part from Stock (Optional)
                  </label>
                  <select
                    value={customServiceRepairPartId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setCustomServiceRepairPartId(nextId);
                      if (nextId) {
                        const picked = repairPartsById.get(nextId);
                        if (picked) setCustomServicePartsCost(String(picked.costPrice));
                      } else {
                        setCustomServicePartsCost("");
                      }
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-xs text-white focus:outline-none focus:border-orange-500"
                  >
                    <option value="">None (labour only / manual cost)</option>
                    {shopRepairParts.map((rp) => {
                      const avail = getSellableStock(rp.stockQuantity, rp.reservedQuantity);
                      return (
                        <option key={rp.id} value={rp.id}>
                          {rp.name} ({rp.sku}) — Cost: {currency} {rp.costPrice.toLocaleString()} • Stock: {avail}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Price ({currency}) *
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    value={customServicePrice}
                    onChange={(e) => setCustomServicePrice(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Repair Parts Cost ({currency}, opt.)
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    disabled={Boolean(customServiceRepairPartId)}
                    value={customServicePartsCost}
                    onChange={(e) => setCustomServicePartsCost(e.target.value)}
                    placeholder="0.00 (optional)"
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-xs font-mono text-white disabled:opacity-60 focus:outline-none focus:border-orange-500"
                  />
                </div>
              </div>

              <label className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/[0.08] cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-zinc-200">
                    Apply {taxLabel} ({taxRatePct}%)
                  </div>
                  <div className="text-[10px] text-zinc-400">
                    Include this service line in bill tax / SST calculation
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={customServiceTaxable}
                  onChange={(e) => setCustomServiceTaxable(e.target.checked)}
                  className="w-4 h-4 accent-orange-500 cursor-pointer"
                />
              </label>
            </div>

            <div className="px-4 py-3 border-t border-white/10 flex items-center justify-end gap-2 bg-white/[0.01]">
              <button
                type="button"
                onClick={() => setIsCustomServiceOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] text-xs font-semibold text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-xs font-bold text-white cursor-pointer"
              >
                Add to Bill
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
