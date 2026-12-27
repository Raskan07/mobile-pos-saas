"use client";

/**
 * app/scanner/page.tsx
 *
 * Phone-First POS Camera Barcode Scanner Page.
 * 1. Authentication gate directly on the scanner page:
 *    - Verify Shop ID -> dynamically loads shop branches
 *    - Choose Branch + enter Username & Password
 *    - Authenticates via POST /api/auth/shop/session (HttpOnly cookie + Firebase Auth custom token)
 * 2. Live Camera Scanner + Running POS Cart:
 *    - Streams back camera via CameraBarcodeScanner (@zxing/browser, 2s cooldown)
 *    - Calls GET /api/product?code=...&branchId=... with Firebase ID Token Bearer header
 *    - Adds scanned items to cart with quantities, +/- controls, running total,
 *      clear unknown-barcode/camera error messages, and 1-tap Cash Checkout via POST /api/sales.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { signInWithCustomToken, signOut as firebaseSignOut } from "firebase/auth";
import {
  AlertCircle,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Keyboard,
  LogOut,
  MessageCircle,
  Minus,
  MonitorSmartphone,
  Package,
  Phone,
  Plus,
  Receipt,
  RefreshCw,
  ScanBarcode,
  Search,
  Send,
  ShoppingCart,
  Trash2,
  X,
} from "lucide-react";
import { auth } from "@/lib/firebase";
import { verifyShopExists, normalizeShopId } from "@/lib/services/shopAuthService";
import { ensureDefaultBranch, getBranches } from "@/lib/services/branchService";
import type { Shop } from "@/lib/types/shop";
import { DEFAULT_BRANCH_ID, type Branch } from "@/lib/types/branch";
import CameraBarcodeScanner from "@/components/scanner/CameraBarcodeScanner";
import {
  addScannedProductToCart,
  calculateScannerCartTotals,
  updateScannerCartQty,
  type ScannedProductDTO,
  type ScannerCartItem,
} from "@/lib/scanner/barcodeScannerHelpers";
import {
  PHONE_SCANNER_HEARTBEAT_INTERVAL_MS,
  type PhoneScanEventRecord,
  type PhoneScannerMode,
} from "@/lib/scanner/phoneBridgeHelpers";
import {
  getOrCreatePhoneScannerSessionId,
  heartbeatPhoneScannerSession,
  markPhoneScannerOffline,
  publishPhoneBarcodeFillEvent,
  publishPhoneScanEvent,
  subscribeToPhoneSessionEvents,
  upsertPhoneScannerSession,
} from "@/lib/services/phoneScannerBridgeService";
import type { SaleRecord } from "@/lib/types/sale";
import { fetchReceiptSettings } from "@/lib/services/receiptSettingsService";
import {
  DEFAULT_RECEIPT_SETTINGS,
  type ReceiptSettings,
} from "@/lib/types/receiptSettings";
import {
  initiateWhatsAppEReceiptHandoff,
  type PublicDigitalReceiptItem,
} from "@/lib/services/whatsappReceiptService";

type ScannerPageTab = "pos_billing" | "add_barcode" | "bills";
type BillsDateFilter = "all" | "today" | "7d";

interface ActiveScannerSession {
  shopId: string;
  shopName: string;
  branchId: string;
  branchName: string;
  uid: string;
  username: string;
  displayName: string;
  role: string;
}

interface ScanFeedback {
  kind: "success" | "error" | "warning";
  message: string;
}

export default function MobileScannerPage() {
  // ── Session State ──────────────────────────────────────────────────────────
  const [checkingSession, setCheckingSession] = useState(true);
  const [session, setSession] = useState<ActiveScannerSession | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);

  // ── Login Form State (Shop ID -> Branch + Username + Password) ─────────────
  const [loginStep, setLoginStep] = useState<1 | 2>(1);
  const [shopIdInput, setShopIdInput] = useState("");
  const [verifiedShop, setVerifiedShop] = useState<Shop | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState<string>(DEFAULT_BRANCH_ID);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // ── Scanner, Live Shop Products & Cart State ──────────────────────────────
  const [cart, setCart] = useState<ScannerCartItem[]>([]);
  const [shopProducts, setShopProducts] = useState<ScannedProductDTO[]>([]);
  const [loadingShopProducts, setLoadingShopProducts] = useState(false);
  const [shopProductsError, setShopProductsError] = useState<string | null>(null);
  const [activeBottomTab, setActiveBottomTab] = useState<"cart" | "products">("cart");
  const [productSearch, setProductSearch] = useState("");
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [manualCode, setManualCode] = useState("");
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null);
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [lastInvoice, setLastInvoice] = useState<{
    invoiceNumber: string;
    total: number;
    itemCount: number;
  } | null>(null);

  // ── Phone-to-POS Live Bridge State ────────────────────────────────────────
  const [pageTab, setPageTab] = useState<ScannerPageTab>("pos_billing");
  const [scannerMode, setScannerMode] = useState<PhoneScannerMode>("pos_billing");
  const [sendToPosEnabled, setSendToPosEnabled] = useState(true);
  const [posBridgeOnline, setPosBridgeOnline] = useState(false);
  const [recentBridgeEvents, setRecentBridgeEvents] = useState<PhoneScanEventRecord[]>([]);
  const bridgeSessionIdRef = useRef<string>("");
  const scannerModeRef = useRef<PhoneScannerMode>("pos_billing");
  scannerModeRef.current = scannerMode;

  // ── Bills & WhatsApp E-Receipt State ──────────────────────────────────────
  const [shopBills, setShopBills] = useState<SaleRecord[]>([]);
  const [loadingBills, setLoadingBills] = useState(false);
  const [billsError, setBillsError] = useState<string | null>(null);
  const [billsSearch, setBillsSearch] = useState("");
  const [billsDateFilter, setBillsDateFilter] = useState<BillsDateFilter>("all");
  const [expandedBillId, setExpandedBillId] = useState<string | null>(null);
  const [receiptSettings, setReceiptSettings] = useState<ReceiptSettings | null>(null);
  const [whatsappModalBill, setWhatsappModalBill] = useState<SaleRecord | null>(null);
  const [whatsappPhoneInput, setWhatsappPhoneInput] = useState("");
  const [whatsappSending, setWhatsappSending] = useState(false);
  const [whatsappError, setWhatsappError] = useState<string | null>(null);
  const [whatsappLastResult, setWhatsappLastResult] = useState<{
    saleId: string;
    publicReceiptUrl: string;
    whatsappUrl: string;
    normalizedPhone: string;
  } | null>(null);
  const [copiedReceiptLink, setCopiedReceiptLink] = useState(false);

  const showFeedback = useCallback((next: ScanFeedback) => {
    setFeedback(next);
  }, []);

  // Build auth headers using Firebase Auth ID token when signed in
  const getAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {};
    if (auth.currentUser) {
      try {
        const idToken = await auth.currentUser.getIdToken();
        if (idToken) {
          headers.Authorization = `Bearer ${idToken}`;
        }
      } catch {
        // Fall back to HttpOnly session cookie
      }
    }
    return headers;
  }, []);

  // Fetch real shop + branch products from Firestore via GET /api/product?list=1&branchId=...
  const fetchShopBranchProducts = useCallback(
    async (activeSession: ActiveScannerSession) => {
      setLoadingShopProducts(true);
      setShopProductsError(null);
      try {
        const headers = await getAuthHeaders();
        const params = new URLSearchParams({
          list: "1",
          branchId: activeSession.branchId,
        });
        const res = await fetch(`/api/product?${params.toString()}`, {
          method: "GET",
          headers,
          credentials: "include",
          cache: "no-store",
        });
        const data = await res.json().catch(() => null);
        if (res.status === 401) {
          setSession(null);
          return;
        }
        if (!res.ok) {
          setShopProductsError(
            data?.error || "Could not load products for this branch."
          );
          return;
        }
        setShopProducts(Array.isArray(data?.products) ? data.products : []);
      } catch {
        setShopProductsError("Network error loading shop products.");
      } finally {
        setLoadingShopProducts(false);
      }
    },
    [getAuthHeaders]
  );

  // Fetch real shop + branch bills from Firestore via GET /api/sales?branchId=...
  const fetchShopBranchBills = useCallback(
    async (activeSession: ActiveScannerSession) => {
      setLoadingBills(true);
      setBillsError(null);
      try {
        const headers = await getAuthHeaders();
        const params = new URLSearchParams({
          branchId: activeSession.branchId,
          limit: "200",
        });
        const res = await fetch(`/api/sales?${params.toString()}`, {
          method: "GET",
          headers,
          credentials: "include",
          cache: "no-store",
        });
        const data = await res.json().catch(() => null);
        if (res.status === 401) {
          setSession(null);
          return;
        }
        if (!res.ok) {
          setBillsError(data?.error || "Could not load bills for this branch.");
          return;
        }
        setShopBills(Array.isArray(data?.sales) ? (data.sales as SaleRecord[]) : []);
      } catch {
        setBillsError("Network error loading bills.");
      } finally {
        setLoadingBills(false);
      }
    },
    [getAuthHeaders]
  );

  // Auto-load live shop + branch products, bills & receipt settings whenever session changes
  useEffect(() => {
    if (!session) {
      setShopProducts([]);
      setShopProductsError(null);
      setShopBills([]);
      setBillsError(null);
      setReceiptSettings(null);
      return;
    }
    void fetchShopBranchProducts(session);
    void fetchShopBranchBills(session);
    void fetchReceiptSettings(session.shopId, session.shopName)
      .then((settings) => setReceiptSettings(settings))
      .catch(() => {});
  }, [session, fetchShopBranchProducts, fetchShopBranchBills]);

  // Real-time Phone Presence Heartbeat & POS Bridge Subscription
  useEffect(() => {
    if (!session) {
      setPosBridgeOnline(false);
      setRecentBridgeEvents([]);
      bridgeSessionIdRef.current = "";
      return;
    }

    const sid = getOrCreatePhoneScannerSessionId(session.uid || session.username);
    bridgeSessionIdRef.current = sid;

    let cancelled = false;
    const registerPresence = async () => {
      try {
        await upsertPhoneScannerSession({
          sessionId: sid,
          shopId: session.shopId,
          branchId: session.branchId,
          branchName: session.branchName,
          userId: session.uid || session.username,
          username: session.username,
          displayName: session.displayName || session.username,
          role: session.role,
          mode: scannerModeRef.current,
        });
        if (!cancelled) setPosBridgeOnline(true);
      } catch {
        if (!cancelled) setPosBridgeOnline(false);
      }
    };

    void registerPresence();

    const heartbeatTimer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void heartbeatPhoneScannerSession(
        session.shopId,
        sid,
        session.branchId,
        session.branchName,
        scannerModeRef.current
      )
        .then(() => {
          if (!cancelled) setPosBridgeOnline(true);
        })
        .catch(() => {});
    }, PHONE_SCANNER_HEARTBEAT_INTERVAL_MS);

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void heartbeatPhoneScannerSession(
          session.shopId,
          sid,
          session.branchId,
          session.branchName,
          scannerModeRef.current
        ).catch(() => {});
      }
    };

    const handlePageHide = () => {
      void markPhoneScannerOffline(session.shopId, sid).catch(() => {});
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handlePageHide);

    const unsubEvents = subscribeToPhoneSessionEvents(session.shopId, sid, (events) => {
      if (!cancelled) setRecentBridgeEvents(events);
    });

    return () => {
      cancelled = true;
      clearInterval(heartbeatTimer);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handlePageHide);
      unsubEvents();
    };
  }, [session]);

  // Auto-dismiss feedback toast after 3.5s
  useEffect(() => {
    if (!feedback) return;
    const t = setTimeout(() => setFeedback(null), 3600);
    return () => clearTimeout(t);
  }, [feedback]);

  // Check for existing active shop session on mount
  useEffect(() => {
    let active = true;
    const checkSession = async () => {
      try {
        const res = await fetch("/api/auth/shop/session", {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        });
        if (!res.ok) {
          if (active) setCheckingSession(false);
          return;
        }
        const data = await res.json();
        if (active && data?.authenticated && data.session?.shopId) {
          const s = data.session;
          setSession({
            shopId: s.shopId,
            shopName: s.shopName || s.shopId,
            branchId: s.branchId || DEFAULT_BRANCH_ID,
            branchName: s.branchName || "Main Branch",
            uid: s.uid,
            username: s.username,
            displayName: s.displayName || s.username,
            role: s.role || "cashier",
          });
          // Load branches for quick branch display
          try {
            const list = await getBranches(s.shopId);
            if (active && list.length > 0) setBranches(list);
          } catch {
            // ignore branch preload error
          }
        }
      } catch {
        // stay on login screen
      } finally {
        if (active) setCheckingSession(false);
      }
    };
    void checkSession();
    return () => {
      active = false;
    };
  }, []);

  // ── Login Step 1: Verify Shop ID & load branches ──────────────────────────
  const handleVerifyShop = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanShopId = normalizeShopId(shopIdInput);
    if (!cleanShopId) {
      setLoginError("Please enter your Shop ID.");
      return;
    }

    setLoginBusy(true);
    setLoginError(null);
    try {
      const shop = await verifyShopExists(cleanShopId);
      if (!shop) {
        setLoginError(`Shop "${cleanShopId}" was not found. Check your Shop ID and try again.`);
        return;
      }
      if (shop.status === "suspended" || shop.subscription?.status === "suspended") {
        setLoginError("This shop account is currently suspended.");
        return;
      }

      setVerifiedShop(shop);
      setShopIdInput(shop.shopId);

      // Load real shop branches (with safe Main Branch fallback if branch read is restricted)
      let branchList: Branch[] = [];
      try {
        branchList = await getBranches(shop.shopId);
        if (branchList.length === 0) {
          const def = await ensureDefaultBranch(shop.shopId, shop.shopName, shop.address, shop.phone);
          branchList = [def];
        }
      } catch {
        branchList = [
          {
            id: DEFAULT_BRANCH_ID,
            branchId: DEFAULT_BRANCH_ID,
            shopId: shop.shopId,
            name: "Main Branch",
            code: "MAIN",
            isDefault: true,
            status: "active",
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        ];
      }
      const activeBranches = branchList.filter((b) => b.status !== "inactive");
      const finalBranches = activeBranches.length > 0 ? activeBranches : branchList;
      setBranches(finalBranches);
      setSelectedBranchId(finalBranches[0]?.branchId || DEFAULT_BRANCH_ID);
      setLoginStep(2);
    } catch (err: unknown) {
      setLoginError(
        err instanceof Error ? err.message : "Could not verify Shop ID. Check your connection."
      );
    } finally {
      setLoginBusy(false);
    }
  };

  // ── Login Step 2: Authenticate with Branch + Username + Password ──────────
  const handleShopLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifiedShop) return;
    if (!username.trim() || !password) {
      setLoginError("Enter your username and password.");
      return;
    }

    const chosenBranch = branches.find((b) => b.branchId === selectedBranchId);
    const branchId = chosenBranch?.branchId || selectedBranchId || DEFAULT_BRANCH_ID;
    const branchName = chosenBranch?.name || "Main Branch";

    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await fetch("/api/auth/shop/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          shopId: verifiedShop.shopId,
          username: username.trim(),
          password,
          selectedBranchId: branchId,
          selectedBranchName: branchName,
        }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.authenticated) {
        if (data?.error) {
          throw new Error(data.error);
        }
        if (res.status >= 500) {
          throw new Error(`Server error (HTTP ${res.status}). Please try again.`);
        }
        throw new Error(`Login failed (HTTP ${res.status}). Please check your credentials.`);
      }

      // Sign into Firebase Auth with the server-minted custom token when configured,
      // enabling Firebase Authentication ID tokens on /api/product calls.
      if (typeof data.firebaseCustomToken === "string" && data.firebaseCustomToken) {
        try {
          await signInWithCustomToken(auth, data.firebaseCustomToken);
        } catch {
          // Session cookie remains active as fallback
        }
      }

      setSession({
        shopId: data.shop?.shopId || verifiedShop.shopId,
        shopName: data.shop?.shopName || verifiedShop.shopName,
        branchId,
        branchName,
        uid: data.user?.uid || "",
        username: data.user?.username || username.trim(),
        displayName: data.user?.displayName || data.user?.username || username.trim(),
        role: data.user?.role || "cashier",
      });
      setPassword("");
      setLoginError(null);
    } catch (err: unknown) {
      setLoginError(err instanceof Error ? err.message : "Login failed. Please try again.");
    } finally {
      setLoginBusy(false);
    }
  };

  const handleSignOut = async () => {
    if (session && bridgeSessionIdRef.current) {
      try {
        await markPhoneScannerOffline(session.shopId, bridgeSessionIdRef.current);
      } catch {
        // ignore
      }
    }
    try {
      await fetch("/api/auth/shop/session", {
        method: "DELETE",
        credentials: "include",
      });
    } catch {
      // ignore
    }
    try {
      await firebaseSignOut(auth);
    } catch {
      // ignore
    }
    setSession(null);
    setCart([]);
    setShopProducts([]);
    setShopProductsError(null);
    setShopBills([]);
    setBillsError(null);
    setBillsSearch("");
    setExpandedBillId(null);
    setWhatsappModalBill(null);
    setWhatsappLastResult(null);
    setPageTab("pos_billing");
    setPosBridgeOnline(false);
    setRecentBridgeEvents([]);
    setProductSearch("");
    setActiveBottomTab("cart");
    setLastInvoice(null);
    setLoginStep(1);
    setPassword("");
    setFeedback(null);
  };

  // Switch active branch inside scanner session (reloads live branch products & updates scan scope)
  const handleSwitchBranch = (nextBranchId: string) => {
    if (!session || nextBranchId === session.branchId) return;
    const found = branches.find((b) => b.branchId === nextBranchId);
    setSession({
      ...session,
      branchId: nextBranchId,
      branchName: found?.name || nextBranchId,
    });
    setCart([]);
    setLastInvoice(null);
    showFeedback({
      kind: "success",
      message: `Switched branch to ${found?.name || nextBranchId}`,
    });
  };

  // Broadcast a verified scanned product directly to the Computer POS Billing Terminal
  const broadcastProductToPos = useCallback(
    async (product: ScannedProductDTO, rawCode: string) => {
      if (!session || !sendToPosEnabled) return false;
      const sid =
        bridgeSessionIdRef.current ||
        getOrCreatePhoneScannerSessionId(session.uid || session.username);
      bridgeSessionIdRef.current = sid;
      try {
        await publishPhoneScanEvent({
          shopId: session.shopId,
          branchId: session.branchId,
          branchName: session.branchName,
          sessionId: sid,
          scannedByUserId: session.uid || session.username,
          scannedByUsername: session.username,
          scannedByDisplayName: session.displayName || session.username,
          code: rawCode || product.barcode || product.sku || product.code,
          product,
          quantity: 1,
        });
        setPosBridgeOnline(true);
        return true;
      } catch {
        return false;
      }
    },
    [session, sendToPosEnabled]
  );

  // Switch between POS Billing Mode, Add Barcode Mode, and Bills & WhatsApp Mode
  const handleSelectPageTab = useCallback(
    (nextTab: ScannerPageTab) => {
      setPageTab(nextTab);
      if (nextTab === "bills") {
        if (session) {
          void fetchShopBranchBills(session);
        }
        return;
      }

      setScannerMode(nextTab);
      scannerModeRef.current = nextTab;
      if (session && bridgeSessionIdRef.current) {
        void heartbeatPhoneScannerSession(
          session.shopId,
          bridgeSessionIdRef.current,
          session.branchId,
          session.branchName,
          nextTab
        ).catch(() => {});
      }
      showFeedback({
        kind: "success",
        message:
          nextTab === "add_barcode"
            ? "Add Barcode mode active — scan any barcode to fill the laptop Add Product form."
            : "POS Billing mode active — scans look up products and send to POS cart.",
      });
    },
    [session, fetchShopBranchBills, showFeedback]
  );

  // Open WhatsApp Receipt Modal for a selected bill
  const openWhatsAppReceiptModal = useCallback((bill: SaleRecord) => {
    setWhatsappModalBill(bill);
    setWhatsappPhoneInput(bill.whatsappTargetPhone || bill.customer?.phone || "");
    setWhatsappError(null);
    setWhatsappLastResult(
      bill.eReceiptUrl
        ? {
            saleId: bill.saleId,
            publicReceiptUrl: bill.eReceiptUrl,
            whatsappUrl: "",
            normalizedPhone: bill.whatsappTargetPhone || "",
          }
        : null
    );
    setCopiedReceiptLink(false);
  }, []);

  // Generate secure digital e-receipt and open WhatsApp with pre-filled receipt message
  const handleSendBillViaWhatsApp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !whatsappModalBill || whatsappSending) return;

    const cleanPhone = whatsappPhoneInput.trim();
    if (!cleanPhone) {
      setWhatsappError("Enter the customer's WhatsApp phone number.");
      return;
    }

    setWhatsappSending(true);
    setWhatsappError(null);
    try {
      const settingsToUse =
        receiptSettings ||
        (await fetchReceiptSettings(session.shopId, session.shopName).catch(
          () => ({
            ...DEFAULT_RECEIPT_SETTINGS,
            headerTitle: session.shopName,
            shopId: session.shopId,
          })
        ));

      const bill = whatsappModalBill;
      const safeItems: PublicDigitalReceiptItem[] = (bill.items || []).map((item) => ({
        ...(item.lineType ? { lineType: item.lineType } : {}),
        ...(item.repairJobNumber ? { repairJobNumber: item.repairJobNumber } : {}),
        name: item.name,
        ...(item.variant ? { variant: item.variant } : {}),
        ...(item.sku ? { sku: item.sku } : {}),
        quantity: Number(item.quantity) || 1,
        unitPrice: Number(item.unitPrice) || 0,
        ...(typeof item.originalUnitPrice === "number"
          ? { originalUnitPrice: item.originalUnitPrice }
          : {}),
        ...(item.promotion?.promotionName
          ? { promotionName: item.promotion.promotionName }
          : {}),
        discount: Number(item.discount) || 0,
        subtotal: Number(item.subtotal) || 0,
      }));

      const discountLabel =
        bill.discountAmount > 0
          ? bill.discountSetting?.type === "percentage" && bill.discountSetting?.value
            ? `${bill.discountSetting.value}%`
            : "Discount"
          : undefined;

      const result = await initiateWhatsAppEReceiptHandoff({
        saleId: bill.saleId,
        existingToken: bill.eReceiptToken,
        shopId: session.shopId,
        shopName: bill.shopName || session.shopName,
        branchName: bill.branchName || session.branchName,
        invoiceNumber: bill.invoiceNumber,
        createdAt: bill.createdAt,
        cashierName: bill.cashierName || session.displayName,
        cashierId: bill.cashierId || session.uid,
        paymentMethod: bill.paymentMethod || "cash",
        customerName: bill.customer?.name || "Walk-in Customer",
        customerPhone: cleanPhone,
        items: safeItems,
        itemCount: bill.itemCount || safeItems.reduce((acc, it) => acc + it.quantity, 0),
        subtotal: Number(bill.subtotal) || 0,
        promotionSavings: bill.promotionSummary?.totalPromotionDiscount,
        discountLabel,
        discountAmount: Number(bill.discountAmount) || 0,
        taxName: "Tax",
        taxRateDisplay: Math.round((Number(bill.taxRate) || 0) * 10000) / 100,
        taxAmount: Number(bill.taxAmount) || 0,
        grandTotal: Number(bill.grandTotal ?? bill.total) || 0,
        advancePaidAmount: bill.advancePaidAmount,
        balanceCollected: bill.balanceCollected,
        cashReceived: bill.cashReceived,
        change: bill.change,
        currency: "LKR",
        receiptSettings: settingsToUse,
      });

      setWhatsappLastResult({
        saleId: bill.saleId,
        publicReceiptUrl: result.publicReceiptUrl,
        whatsappUrl: result.whatsappUrl,
        normalizedPhone: result.normalizedPhone,
      });

      // Update local bill list immediately so WhatsApp Sent badge appears
      setShopBills((prev) =>
        prev.map((s) =>
          s.saleId === bill.saleId
            ? {
                ...s,
                eReceiptToken: result.token,
                eReceiptUrl: result.publicReceiptUrl,
                whatsappHandoffStatus: "handoff_initiated",
                whatsappHandoffInitiatedAt: result.handoffInitiatedAt,
                whatsappHandoffCount: (s.whatsappHandoffCount || 0) + 1,
                whatsappTargetPhone: result.normalizedPhone,
              }
            : s
        )
      );

      setWhatsappModalBill((prev) =>
        prev && prev.saleId === bill.saleId
          ? {
              ...prev,
              eReceiptToken: result.token,
              eReceiptUrl: result.publicReceiptUrl,
              whatsappHandoffStatus: "handoff_initiated",
              whatsappTargetPhone: result.normalizedPhone,
            }
          : prev
      );

      // Launch WhatsApp directly (popup with mobile same-tab fallback)
      const popup = window.open(result.whatsappUrl, "_blank", "noopener,noreferrer");
      if (!popup) {
        window.location.href = result.whatsappUrl;
      }

      showFeedback({
        kind: "success",
        message: `WhatsApp opened for ${bill.invoiceNumber}`,
      });
    } catch (err: unknown) {
      setWhatsappError(
        err instanceof Error ? err.message : "Could not prepare WhatsApp receipt."
      );
    } finally {
      setWhatsappSending(false);
    }
  };

  const filteredBills = useMemo(() => {
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayMs = startOfToday.getTime();
    const sevenDaysMs = now - 7 * 24 * 60 * 60 * 1000;
    const q = billsSearch.trim().toLowerCase();

    return shopBills.filter((bill) => {
      if (billsDateFilter === "today" && (bill.createdAt || 0) < todayMs) {
        return false;
      }
      if (billsDateFilter === "7d" && (bill.createdAt || 0) < sevenDaysMs) {
        return false;
      }
      if (!q) return true;
      return (
        (bill.invoiceNumber || "").toLowerCase().includes(q) ||
        (bill.customer?.name || "").toLowerCase().includes(q) ||
        (bill.customer?.phone || "").toLowerCase().includes(q) ||
        (bill.whatsappTargetPhone || "").toLowerCase().includes(q) ||
        (bill.cashierName || "").toLowerCase().includes(q) ||
        (bill.paymentMethod || "").toLowerCase().includes(q) ||
        (bill.items || []).some(
          (it) =>
            (it.name || "").toLowerCase().includes(q) ||
            (it.sku || "").toLowerCase().includes(q)
        )
      );
    });
  }, [shopBills, billsSearch, billsDateFilter]);

  // Send raw barcode directly to the laptop's Add / Edit Product Barcode field
  const sendRawBarcodeToAddProduct = useCallback(
    async (rawCode: string) => {
      if (!session) return;
      const code = rawCode.trim();
      if (!code) return;

      const sid =
        bridgeSessionIdRef.current ||
        getOrCreatePhoneScannerSessionId(session.uid || session.username);
      bridgeSessionIdRef.current = sid;

      setIsLookingUp(true);
      try {
        await publishPhoneBarcodeFillEvent({
          shopId: session.shopId,
          branchId: session.branchId,
          branchName: session.branchName,
          sessionId: sid,
          scannedByUserId: session.uid || session.username,
          scannedByUsername: session.username,
          scannedByDisplayName: session.displayName || session.username,
          code,
        });
        setPosBridgeOnline(true);
        showFeedback({
          kind: "success",
          message: `Barcode ${code} sent to laptop Add Product form`,
        });
      } catch {
        showFeedback({
          kind: "error",
          message: "Could not send barcode to laptop. Check your connection.",
        });
      } finally {
        setIsLookingUp(false);
      }
    },
    [session, showFeedback]
  );

  // ── Barcode Lookup via Protected GET /api/product (or Direct Fill in Add Barcode Mode) ─
  const lookupAndAddBarcode = useCallback(
    async (rawCode: string) => {
      if (!session) return;
      const code = rawCode.trim();
      if (!code) return;

      // In Add Barcode mode, stream raw code directly to the laptop Add Product input
      if (scannerModeRef.current === "add_barcode") {
        await sendRawBarcodeToAddProduct(code);
        return;
      }

      setIsLookingUp(true);
      setLastInvoice(null);
      try {
        const headers = await getAuthHeaders();

        const params = new URLSearchParams({
          code,
          branchId: session.branchId,
        });

        const res = await fetch(`/api/product?${params.toString()}`, {
          method: "GET",
          headers,
          credentials: "include",
          cache: "no-store",
        });

        const data = await res.json().catch(() => ({}));

        if (res.status === 401) {
          showFeedback({
            kind: "error",
            message: "Session expired. Please sign in again.",
          });
          setSession(null);
          return;
        }

        if (res.status === 400) {
          showFeedback({
            kind: "warning",
            message: data?.error || `Invalid barcode "${code}".`,
          });
          return;
        }

        if (res.status === 404) {
          showFeedback({
            kind: "error",
            message: data?.error || `Unknown barcode: ${code}`,
          });
          return;
        }

        if (!res.ok) {
          showFeedback({
            kind: "error",
            message: data?.error || "Failed to look up product.",
          });
          return;
        }

        const product = data as ScannedProductDTO;
        setCart((prev) => addScannedProductToCart(prev, product));
        setActiveBottomTab("cart");

        const sentToPos = await broadcastProductToPos(product, code);
        showFeedback({
          kind: "success",
          message: `${sentToPos ? "Sent to POS • " : "Added "}${product.name}${
            product.variantLabel ? ` (${product.variantLabel})` : ""
          } • ${product.currency || "LKR"} ${Number(product.price || 0).toLocaleString()}`,
        });
      } catch {
        showFeedback({
          kind: "error",
          message: "Network error looking up barcode. Check your connection.",
        });
      } finally {
        setIsLookingUp(false);
      }
    },
    [session, getAuthHeaders, broadcastProductToPos, sendRawBarcodeToAddProduct, showFeedback]
  );

  const recentBarcodeFillEvents = useMemo(
    () => recentBridgeEvents.filter((e) => e.kind === "add_barcode"),
    [recentBridgeEvents]
  );

  const handleAddCatalogProduct = useCallback(
    async (product: ScannedProductDTO) => {
      setLastInvoice(null);
      setCart((prev) => addScannedProductToCart(prev, product));
      const sentToPos = await broadcastProductToPos(
        product,
        product.barcode || product.sku || product.code
      );
      showFeedback({
        kind: "success",
        message: `${sentToPos ? "Sent to POS • " : "Added "}${product.name}${
          product.variantLabel ? ` (${product.variantLabel})` : ""
        } • ${product.currency || "LKR"} ${Number(product.price || 0).toLocaleString()}`,
      });
    },
    [broadcastProductToPos, showFeedback]
  );

  const filteredShopProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return shopProducts;
    return shopProducts.filter((p) => {
      return (
        p.name.toLowerCase().includes(q) ||
        (p.barcode || "").toLowerCase().includes(q) ||
        (p.sku || "").toLowerCase().includes(q) ||
        (p.variantLabel || "").toLowerCase().includes(q) ||
        (p.brand || "").toLowerCase().includes(q) ||
        (p.categoryName || "").toLowerCase().includes(q)
      );
    });
  }, [shopProducts, productSearch]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    const code = manualCode.trim();
    setManualCode("");
    void lookupAndAddBarcode(code);
  };

  const totals = useMemo(() => calculateScannerCartTotals(cart), [cart]);
  const currency = cart[0]?.product.currency || "LKR";

  // ── Complete Cash Sale directly from Phone Scanner via POST /api/sales ────
  const handleCompleteSale = async () => {
    if (!session || cart.length === 0 || isCheckingOut) return;
    setIsCheckingOut(true);
    try {
      const items = cart.map((c) => ({
        lineType: "product" as const,
        productId: c.product.id,
        name: c.product.name,
        variant: c.product.variantLabel || "",
        variantId: c.product.variantId || "",
        sku: c.product.sku || c.product.code,
        barcode: c.product.barcode || c.product.code,
        unitPrice: c.product.price,
        costPrice: c.product.costPrice || 0,
        quantity: c.quantity,
        discount: 0,
        subtotal: Math.round(c.product.price * c.quantity * 100) / 100,
        taxable: true,
        categoryName: c.product.categoryName || "",
        brand: c.product.brand || "",
        imageUrl: c.product.imageUrl || "",
      }));

      const res = await fetch("/api/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          shopId: session.shopId,
          shopName: session.shopName,
          branchId: session.branchId,
          branchName: session.branchName,
          cashier: {
            userId: session.uid,
            username: session.username,
            displayName: session.displayName,
            role: session.role,
          },
          items,
          subtotal: totals.runningTotal,
          discountSetting: { type: "fixed", value: 0 },
          discountAmount: 0,
          taxRate: 0,
          taxAmount: 0,
          grandTotal: totals.runningTotal,
          paymentMethod: "cash",
          cashReceived: totals.runningTotal,
          notes: "Mobile Camera Scanner Checkout",
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showFeedback({
          kind: "error",
          message: data?.error || "Could not complete sale.",
        });
        return;
      }

      setLastInvoice({
        invoiceNumber: data?.sale?.invoiceNumber || "INV-DONE",
        total: totals.runningTotal,
        itemCount: totals.totalItems,
      });
      setCart([]);
      // Refresh live branch stock & bills list after checkout
      void fetchShopBranchProducts(session);
      void fetchShopBranchBills(session);
      showFeedback({
        kind: "success",
        message: `Sale completed (${data?.sale?.invoiceNumber || "Saved"})`,
      });
    } catch {
      showFeedback({
        kind: "error",
        message: "Network error completing sale. Please try again.",
      });
    } finally {
      setIsCheckingOut(false);
    }
  };

  // ── Loading Screen ─────────────────────────────────────────────────────────
  if (checkingSession) {
    return (
      <main className="min-h-dvh bg-[#07080d] flex items-center justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-orange-500/30 border-t-orange-500 animate-spin" />
      </main>
    );
  }

  // ── Unauthenticated: Phone-First Shop ID + Branch + Username + Password ───
  if (!session) {
    return (
      <main className="min-h-dvh bg-[#07080d] text-zinc-100 flex flex-col justify-between p-5 max-w-md mx-auto">
        <div className="pt-8 space-y-6">
          {/* Brand Header */}
          <div className="flex flex-col items-center text-center space-y-3">
            <Image
              src="/assets/logo.png"
              alt="Skyfox POS"
              width={140}
              height={46}
              priority
              className="h-9 w-auto object-contain"
            />
            <div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-orange-500/15 border border-orange-500/30 text-orange-300 text-[11px] font-semibold">
                <ScanBarcode className="w-3.5 h-3.5" />
                <span>Mobile Barcode Scanner</span>
              </div>
              <h1 className="text-lg font-bold text-white mt-2">
                {loginStep === 1 ? "Sign in to your Shop" : verifiedShop?.shopName || "Select Branch & Sign In"}
              </h1>
              <p className="text-xs text-zinc-400 mt-0.5">
                {loginStep === 1
                  ? "Enter your Shop ID to load branches"
                  : `Shop ID: ${verifiedShop?.shopId}`}
              </p>
            </div>
          </div>

          {loginError && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-200 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{loginError}</span>
            </div>
          )}

          {/* Step 1: Shop ID */}
          {loginStep === 1 ? (
            <form onSubmit={handleVerifyShop} className="space-y-4">
              <div>
                <label
                  htmlFor="scanner-shop-id"
                  className="block text-xs font-semibold text-zinc-300 mb-1.5"
                >
                  Shop ID
                </label>
                <input
                  id="scanner-shop-id"
                  type="text"
                  autoCapitalize="characters"
                  autoComplete="organization"
                  required
                  value={shopIdInput}
                  onChange={(e) => setShopIdInput(e.target.value.toUpperCase())}
                  placeholder="e.g. SHP-4413"
                  className="w-full h-12 px-4 rounded-xl bg-[#11131c] border border-white/15 text-base font-mono text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500"
                />
              </div>

              <button
                type="submit"
                disabled={loginBusy}
                className="w-full h-12 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-zinc-950 font-bold text-sm flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99] transition-transform"
              >
                <span>{loginBusy ? "Checking Shop…" : "Continue"}</span>
                {!loginBusy && <ArrowRight className="w-4 h-4" />}
              </button>
            </form>
          ) : (
            /* Step 2: Choose Branch + Username + Password */
            <form onSubmit={handleShopLogin} className="space-y-3.5">
              <div>
                <label
                  htmlFor="scanner-branch"
                  className="block text-xs font-semibold text-zinc-300 mb-1.5"
                >
                  Choose Branch
                </label>
                <div className="relative">
                  <Building2 className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <select
                    id="scanner-branch"
                    value={selectedBranchId}
                    onChange={(e) => setSelectedBranchId(e.target.value)}
                    className="w-full h-12 pl-10 pr-4 rounded-xl bg-[#11131c] border border-white/15 text-sm text-white focus:outline-none focus:border-orange-500"
                  >
                    {branches.map((b) => (
                      <option key={b.branchId} value={b.branchId}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="scanner-username"
                  className="block text-xs font-semibold text-zinc-300 mb-1.5"
                >
                  Username
                </label>
                <input
                  id="scanner-username"
                  type="text"
                  autoCapitalize="none"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Enter username"
                  className="w-full h-12 px-4 rounded-xl bg-[#11131c] border border-white/15 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500"
                />
              </div>

              <div>
                <label
                  htmlFor="scanner-password"
                  className="block text-xs font-semibold text-zinc-300 mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="scanner-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full h-12 pl-4 pr-11 rounded-xl bg-[#11131c] border border-white/15 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-zinc-400 hover:text-white cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loginBusy}
                className="w-full h-12 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-zinc-950 font-bold text-sm flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99] transition-transform mt-2"
              >
                <span>{loginBusy ? "Signing In…" : "Open Camera Scanner"}</span>
                {!loginBusy && <ScanBarcode className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={() => {
                  setLoginStep(1);
                  setLoginError(null);
                  setPassword("");
                }}
                className="w-full py-2.5 text-xs text-zinc-400 hover:text-white cursor-pointer"
              >
                ← Change Shop ID
              </button>
            </form>
          )}
        </div>

        <p className="text-center text-[11px] text-zinc-500 pb-4">
          Use over HTTPS on your phone to enable the back camera.
        </p>
      </main>
    );
  }

  // ── Authenticated: Phone-First Live Camera Scanner + Running Cart ─────────
  return (
    <main className="min-h-dvh bg-[#07080d] text-zinc-100 flex flex-col max-w-lg mx-auto">
      {/* Compact Sticky Top Bar */}
      <header className="sticky top-0 z-30 bg-[#0b0d15]/95 backdrop-blur-xl border-b border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <ScanBarcode className="w-4 h-4 text-orange-400 shrink-0" />
            <span className="text-sm font-bold text-white truncate">
              {session.shopName}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 truncate mt-0.5">
            <span className="font-mono text-orange-300/90 shrink-0">{session.shopId}</span>
            <span>•</span>
            {branches.length > 1 ? (
              <select
                aria-label="Active Branch"
                value={session.branchId}
                onChange={(e) => handleSwitchBranch(e.target.value)}
                className="bg-white/[0.06] border border-white/10 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-200 focus:outline-none focus:border-orange-500 max-w-[130px] truncate"
              >
                {branches.map((b) => (
                  <option key={b.branchId} value={b.branchId} className="bg-[#11131c]">
                    {b.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="truncate">{session.branchName}</span>
            )}
            <span>•</span>
            <span className="truncate">{session.displayName}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={handleSignOut}
          aria-label="Sign out"
          className="h-9 px-3 rounded-xl bg-white/[0.06] hover:bg-rose-500/20 border border-white/10 text-xs font-semibold text-zinc-200 hover:text-rose-200 flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </header>

      {/* Mode Switcher + Camera Viewfinder / Live Bridge / Manual Entry */}
      <section className="px-3.5 pt-3 space-y-2.5 shrink-0">
        {/* 3-Option Mode Selector: POS Billing | Add Barcode | Bills (WhatsApp) */}
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#11131c] border border-white/[0.08]">
          <button
            type="button"
            onClick={() => handleSelectPageTab("pos_billing")}
            className={`h-9 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
              pageTab === "pos_billing"
                ? "bg-orange-500 text-zinc-950 shadow-sm"
                : "text-zinc-300 hover:text-white"
            }`}
          >
            <ShoppingCart className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">POS Billing</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectPageTab("add_barcode")}
            className={`h-9 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
              pageTab === "add_barcode"
                ? "bg-emerald-500 text-zinc-950 shadow-sm"
                : "text-zinc-300 hover:text-white"
            }`}
          >
            <ScanBarcode className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Add Barcode</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectPageTab("bills")}
            className={`h-9 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
              pageTab === "bills"
                ? "bg-[#25D366] text-zinc-950 shadow-sm"
                : "text-zinc-300 hover:text-white"
            }`}
          >
            <Receipt className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Bills</span>
            {shopBills.length > 0 && (
              <span
                className={`px-1.5 py-0.2 rounded-full text-[9px] font-mono ${
                  pageTab === "bills"
                    ? "bg-black/20 text-zinc-950 font-bold"
                    : "bg-white/[0.08] text-zinc-300"
                }`}
              >
                {shopBills.length}
              </span>
            )}
          </button>
        </div>

        {/* Camera & Live POS Bridge only shown in POS Billing and Add Barcode modes */}
        {pageTab !== "bills" && (
          <>
            {/* Live Computer POS Terminal Bridge Banner */}
            <div className="px-3 py-2 rounded-xl bg-[#11131c] border border-white/[0.08] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="relative flex h-2.5 w-2.5 shrink-0">
                  {(scannerMode === "add_barcode" || sendToPosEnabled) && posBridgeOnline && (
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  )}
                  <span
                    className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                      (scannerMode === "add_barcode" || sendToPosEnabled) && posBridgeOnline
                        ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
                        : scannerMode === "add_barcode" || sendToPosEnabled
                        ? "bg-amber-400"
                        : "bg-zinc-500"
                    }`}
                  />
                </span>
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-white flex items-center gap-1.5 truncate">
                    <MonitorSmartphone className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate">
                      {scannerMode === "add_barcode"
                        ? posBridgeOnline
                          ? "Add Barcode → Laptop Product Form"
                          : "Connecting to Laptop…"
                        : sendToPosEnabled
                        ? posBridgeOnline
                          ? "Live Linked to POS Billing"
                          : "Connecting to POS Billing…"
                        : "POS Live Sync Paused"}
                    </span>
                  </div>
                  {recentBridgeEvents.length > 0 && (
                    <div className="text-[10px] text-zinc-400 truncate">
                      Last:{" "}
                      <span className="text-zinc-200 font-medium font-mono">
                        {recentBridgeEvents[0].kind === "add_barcode"
                          ? recentBridgeEvents[0].code
                          : recentBridgeEvents[0].product?.name || recentBridgeEvents[0].code}
                      </span>{" "}
                      •{" "}
                      <span
                        className={
                          recentBridgeEvents[0].status === "consumed"
                            ? "text-emerald-400"
                            : "text-amber-300"
                        }
                      >
                        {recentBridgeEvents[0].status === "consumed"
                          ? recentBridgeEvents[0].kind === "add_barcode"
                            ? "Filled on Laptop"
                            : "Added on POS"
                          : recentBridgeEvents[0].kind === "add_barcode"
                          ? "Open Add Product on Laptop…"
                          : "Waiting for POS…"}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {scannerMode === "pos_billing" ? (
                <button
                  type="button"
                  onClick={() => setSendToPosEnabled((v) => !v)}
                  className={`h-7 px-2.5 rounded-lg text-[10px] font-bold border shrink-0 cursor-pointer transition-colors ${
                    sendToPosEnabled
                      ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/25"
                      : "bg-white/[0.06] border-white/10 text-zinc-300 hover:text-white"
                  }`}
                >
                  {sendToPosEnabled ? "Auto-Send ON" : "Auto-Send OFF"}
                </button>
              ) : (
                <span className="px-2 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-bold shrink-0">
                  Fill Mode
                </span>
              )}
            </div>

            <CameraBarcodeScanner
              onScan={lookupAndAddBarcode}
              isLookingUp={isLookingUp}
            />

            {/* Manual Barcode Fallback Input */}
            <form onSubmit={handleManualSubmit} className="flex items-center gap-2">
              <div className="relative flex-1">
                <Keyboard className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  placeholder={
                    scannerMode === "add_barcode"
                      ? "Or type barcode to fill on laptop…"
                      : "Or type barcode / SKU…"
                  }
                  className="w-full h-10 pl-9 pr-3 rounded-xl bg-[#11131c] border border-white/10 text-xs font-mono text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500"
                />
              </div>
              <button
                type="submit"
                disabled={isLookingUp || !manualCode.trim()}
                className={`h-10 px-4 rounded-xl disabled:opacity-40 border text-xs font-semibold cursor-pointer ${
                  scannerMode === "add_barcode"
                    ? "bg-emerald-500 hover:bg-emerald-400 border-emerald-400 text-zinc-950 font-bold"
                    : "bg-white/[0.08] hover:bg-white/[0.14] border-white/10 text-white"
                }`}
              >
                {scannerMode === "add_barcode" ? "Send" : "Add"}
              </button>
            </form>
          </>
        )}

        {/* Live Scan Feedback Toast */}
        {feedback && (
          <div
            role="status"
            className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
              feedback.kind === "success"
                ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
                : feedback.kind === "warning"
                ? "bg-amber-500/15 border-amber-500/35 text-amber-200"
                : "bg-rose-500/15 border-rose-500/35 text-rose-200"
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {feedback.kind === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              )}
              <span className="truncate">{feedback.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Dismiss message"
              className="p-0.5 text-zinc-400 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Completed Sale Confirmation Banner */}
        {lastInvoice && (
          <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between gap-2 text-xs">
            <div>
              <div className="font-bold text-emerald-300">
                Sale Recorded • {lastInvoice.invoiceNumber}
              </div>
              <div className="text-[11px] text-zinc-300 font-mono">
                {lastInvoice.itemCount} item(s) • {currency}{" "}
                {lastInvoice.total.toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setLastInvoice(null)}
              className="text-[11px] text-zinc-400 hover:text-white cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}
      </section>

      {/* Bottom Area: Bills & WhatsApp OR Add Barcode History OR Scanned Cart & Live Products */}
      {pageTab === "bills" ? (
        <section className="flex-1 px-3.5 py-3 space-y-2.5 overflow-y-auto pb-8">
          {/* Search + Refresh Bar */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={billsSearch}
                onChange={(e) => setBillsSearch(e.target.value)}
                placeholder="Search invoice #, customer, phone, item…"
                className="w-full h-9 pl-9 pr-3 rounded-xl bg-[#11131c] border border-white/10 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#25D366]"
              />
            </div>
            <button
              type="button"
              disabled={loadingBills}
              onClick={() => void fetchShopBranchBills(session)}
              aria-label="Refresh bills"
              className="h-9 px-3 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs font-semibold text-zinc-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingBills ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </button>
          </div>

          {/* Date Filter Chips + Total Count */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: "all", label: "All Bills" },
                  { id: "today", label: "Today" },
                  { id: "7d", label: "7 Days" },
                ] as const
              ).map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setBillsDateFilter(chip.id)}
                  className={`h-7 px-2.5 rounded-lg text-[11px] font-semibold border cursor-pointer transition-colors ${
                    billsDateFilter === chip.id
                      ? "bg-[#25D366]/20 border-[#25D366]/50 text-emerald-200"
                      : "bg-white/[0.04] border-white/10 text-zinc-400 hover:text-white"
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>
            <span className="text-[11px] font-mono text-zinc-400">
              {filteredBills.length} {filteredBills.length === 1 ? "bill" : "bills"}
            </span>
          </div>

          {billsError && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{billsError}</span>
            </div>
          )}

          {loadingBills && shopBills.length === 0 ? (
            <div className="py-12 rounded-2xl bg-white/[0.02] border border-white/[0.06] flex flex-col items-center justify-center gap-2">
              <div className="w-6 h-6 rounded-full border-2 border-[#25D366]/30 border-t-[#25D366] animate-spin" />
              <p className="text-xs text-zinc-400">
                Loading bills for {session.shopId} ({session.branchName})…
              </p>
            </div>
          ) : filteredBills.length === 0 ? (
            <div className="py-10 rounded-2xl bg-white/[0.02] border border-white/[0.06] text-center px-4 space-y-1.5">
              <Receipt className="w-7 h-7 text-zinc-600 mx-auto" />
              <p className="text-xs font-semibold text-zinc-300">No bills found</p>
              <p className="text-[11px] text-zinc-500">
                {shopBills.length === 0
                  ? `Completed POS bills for ${session.branchName} will appear here.`
                  : "Try clearing the search or switching the date filter."}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredBills.map((bill) => {
                const isExpanded = expandedBillId === bill.saleId;
                const billTotal = Number(bill.grandTotal ?? bill.total ?? 0);
                const billDate = bill.createdAt
                  ? new Date(bill.createdAt).toLocaleString("en-US", {
                      month: "short",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })
                  : "";
                const customerLabel = bill.customer?.name || "Walk-in Customer";
                const phoneDisplay = bill.whatsappTargetPhone || bill.customer?.phone || "";
                const isWaSent = bill.whatsappHandoffStatus === "handoff_initiated";

                return (
                  <div
                    key={bill.saleId}
                    className="p-3.5 rounded-2xl bg-[#11131c] border border-white/[0.08] space-y-2.5"
                  >
                    {/* Header Row: Invoice # + Status + Total */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-mono font-bold text-white">
                            {bill.invoiceNumber || bill.saleId}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-white/[0.07] text-[10px] font-semibold uppercase text-zinc-300">
                            {bill.paymentMethod || "cash"}
                          </span>
                          {isWaSent && (
                            <span className="px-1.5 py-0.5 rounded bg-[#25D366]/15 border border-[#25D366]/35 text-[10px] font-semibold text-emerald-300">
                              WhatsApp Sent
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span>{billDate}</span>
                          <span>•</span>
                          <span className="text-zinc-300">{customerLabel}</span>
                          {phoneDisplay && (
                            <>
                              <span>•</span>
                              <span className="font-mono text-zinc-400">{phoneDisplay}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-sm font-mono font-black text-emerald-300">
                          LKR{" "}
                          {billTotal.toLocaleString("en-US", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </div>
                        <div className="text-[10px] text-zinc-500">
                          {bill.itemCount || bill.items?.length || 0}{" "}
                          {(bill.itemCount || bill.items?.length || 0) === 1 ? "item" : "items"} •{" "}
                          {bill.cashierName || "Cashier"}
                        </div>
                      </div>
                    </div>

                    {/* Expanded Bill Line Items */}
                    {isExpanded && (
                      <div className="pt-2 border-t border-white/[0.07] space-y-1.5">
                        {(bill.items || []).map((item, idx) => (
                          <div
                            key={`${bill.saleId}_${idx}`}
                            className="flex items-start justify-between gap-2 text-[11px]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-zinc-200 font-medium truncate">
                                {item.name}
                              </div>
                              <div className="text-[10px] text-zinc-500 font-mono">
                                {item.quantity} × LKR{" "}
                                {Number(item.unitPrice || 0).toLocaleString("en-US", {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}
                                {item.variant ? ` • ${item.variant}` : ""}
                              </div>
                            </div>
                            <span className="font-mono text-zinc-200 shrink-0">
                              LKR{" "}
                              {Number(item.subtotal || 0).toLocaleString("en-US", {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </span>
                          </div>
                        ))}
                        {bill.discountAmount > 0 && (
                          <div className="flex justify-between text-[11px] text-amber-300 pt-1 border-t border-white/[0.05]">
                            <span>Discount</span>
                            <span className="font-mono">
                              - LKR{" "}
                              {Number(bill.discountAmount).toLocaleString("en-US", {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </span>
                          </div>
                        )}
                        {bill.taxAmount > 0 && (
                          <div className="flex justify-between text-[11px] text-zinc-400">
                            <span>Tax</span>
                            <span className="font-mono">
                              LKR{" "}
                              {Number(bill.taxAmount).toLocaleString("en-US", {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Action Row: View Items + Send WhatsApp Receipt */}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedBillId((prev) =>
                            prev === bill.saleId ? null : bill.saleId
                          )
                        }
                        className="h-9 px-3 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[11px] font-semibold text-zinc-300 flex items-center gap-1 cursor-pointer"
                      >
                        {isExpanded ? (
                          <>
                            <ChevronUp className="w-3.5 h-3.5" />
                            <span>Hide Items</span>
                          </>
                        ) : (
                          <>
                            <ChevronDown className="w-3.5 h-3.5" />
                            <span>View Items</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => openWhatsAppReceiptModal(bill)}
                        className="h-9 px-3.5 rounded-xl bg-[#25D366] hover:bg-[#22c35e] text-zinc-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer active:scale-[0.98] transition-transform"
                      >
                        <MessageCircle className="w-4 h-4" />
                        <span>{isWaSent ? "Resend WhatsApp" : "Send via WhatsApp"}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : pageTab === "add_barcode" ? (
        <section className="flex-1 px-3.5 py-3 space-y-2.5 overflow-y-auto pb-8">
          <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 space-y-1">
            <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
              <ScanBarcode className="w-4 h-4 shrink-0" />
              <span>Add Barcode to Laptop Product Form</span>
            </div>
            <p className="text-[11px] text-zinc-300 leading-relaxed">
              Open <span className="font-semibold text-white">Products → Add Product</span> on your
              laptop, then scan any product or variant barcode with your phone camera. The code will
              automatically fill the Barcode input field.
            </p>
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs font-bold text-zinc-200">
              Recent Barcodes Sent ({recentBarcodeFillEvents.length})
            </span>
          </div>

          {recentBarcodeFillEvents.length === 0 ? (
            <div className="py-8 rounded-2xl bg-white/[0.02] border border-white/[0.06] text-center px-4">
              <p className="text-xs font-semibold text-zinc-300">Ready to Scan New Barcode</p>
              <p className="text-[11px] text-zinc-500 mt-1">
                Point your camera at any product box or label to auto-fill it on your laptop.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {recentBarcodeFillEvents.map((evt) => (
                <div
                  key={evt.eventId}
                  className="p-3 rounded-2xl bg-[#11131c] border border-white/[0.08] flex items-center justify-between gap-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-mono font-bold text-white truncate">
                      {evt.code}
                    </div>
                    <div className="flex items-center gap-2 text-[10px] mt-0.5">
                      <span
                        className={`font-semibold ${
                          evt.status === "consumed" ? "text-emerald-400" : "text-amber-300"
                        }`}
                      >
                        {evt.status === "consumed"
                          ? "✓ Filled on Laptop"
                          : "Waiting for Add Product form…"}
                      </span>
                      <span className="text-zinc-500">
                        {new Date(evt.createdAt).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                        })}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void sendRawBarcodeToAddProduct(evt.code)}
                    className="h-8 px-3 rounded-xl bg-white/[0.06] hover:bg-emerald-500/20 border border-white/10 text-[11px] font-semibold text-zinc-200 hover:text-emerald-200 cursor-pointer shrink-0"
                  >
                    Resend
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : (
      <section className="flex-1 px-3.5 py-3 space-y-2.5 overflow-y-auto pb-28">
        {/* 2-Tab Switcher: Scanned Cart vs Live Shop Branch Products */}
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex p-1 rounded-xl bg-[#11131c] border border-white/[0.08]">
            <button
              type="button"
              onClick={() => setActiveBottomTab("cart")}
              className={`h-8 px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeBottomTab === "cart"
                  ? "bg-orange-500 text-zinc-950"
                  : "text-zinc-300 hover:text-white"
              }`}
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>Cart</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                  activeBottomTab === "cart"
                    ? "bg-black/20 text-zinc-950 font-bold"
                    : "bg-white/[0.08] text-zinc-300"
                }`}
              >
                {totals.totalItems}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveBottomTab("products")}
              className={`h-8 px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeBottomTab === "products"
                  ? "bg-orange-500 text-zinc-950"
                  : "text-zinc-300 hover:text-white"
              }`}
            >
              <Package className="w-3.5 h-3.5" />
              <span>Products</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                  activeBottomTab === "products"
                    ? "bg-black/20 text-zinc-950 font-bold"
                    : "bg-white/[0.08] text-zinc-300"
                }`}
              >
                {shopProducts.length}
              </span>
            </button>
          </div>

          {activeBottomTab === "cart" ? (
            cart.length > 0 && (
              <button
                type="button"
                onClick={() => setCart([])}
                className="text-[11px] text-zinc-400 hover:text-rose-300 cursor-pointer"
              >
                Clear all
              </button>
            )
          ) : (
            <button
              type="button"
              disabled={loadingShopProducts}
              onClick={() => void fetchShopBranchProducts(session)}
              aria-label="Refresh shop products"
              className="h-8 px-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[11px] text-zinc-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3 h-3 ${loadingShopProducts ? "animate-spin" : ""}`}
              />
              <span>Refresh</span>
            </button>
          )}
        </div>

        {activeBottomTab === "cart" ? (
          cart.length === 0 ? (
            <div className="py-10 rounded-2xl bg-white/[0.02] border border-white/[0.06] flex flex-col items-center justify-center text-center px-4 gap-2">
              <Package className="w-7 h-7 text-zinc-600" />
              <p className="text-xs font-semibold text-zinc-300">Ready to Scan</p>
              <p className="text-[11px] text-zinc-500 max-w-xs">
                Point the back camera at any barcode from{" "}
                <span className="text-zinc-300 font-medium">{session.branchName}</span>{" "}
                ({shopProducts.length} active products loaded) to add it to the cart.
              </p>
              {shopProducts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveBottomTab("products")}
                  className="mt-1 h-8 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[11px] font-semibold text-orange-300 cursor-pointer"
                >
                  Browse {shopProducts.length} Branch Products →
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {cart.map((item) => (
                <div
                  key={item.key}
                  className="p-3 rounded-2xl bg-[#11131c] border border-white/[0.08] flex items-center justify-between gap-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold text-white truncate">
                      {item.product.name}
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 mt-0.5 flex-wrap">
                      {item.product.variantLabel && (
                        <span className="text-orange-300/90">{item.product.variantLabel}</span>
                      )}
                      <span className="font-mono text-zinc-500">
                        {item.product.barcode || item.product.sku || item.product.code}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-zinc-300 mt-1">
                      {item.product.currency || currency}{" "}
                      {item.product.price.toLocaleString("en-US", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}{" "}
                      × {item.quantity} ={" "}
                      <span className="font-bold text-emerald-300">
                        {item.product.currency || currency}{" "}
                        {(item.product.price * item.quantity).toLocaleString("en-US", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                    </div>
                  </div>

                  {/* Thumb-Friendly Quantity Stepper */}
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      aria-label={`Decrease quantity of ${item.product.name}`}
                      onClick={() =>
                        setCart((prev) => updateScannerCartQty(prev, item.key, -1))
                      }
                      className="w-9 h-9 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 flex items-center justify-center text-white cursor-pointer active:scale-95"
                    >
                      {item.quantity === 1 ? (
                        <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                      ) : (
                        <Minus className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <span className="w-7 text-center text-xs font-mono font-bold text-white">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      aria-label={`Increase quantity of ${item.product.name}`}
                      onClick={() =>
                        setCart((prev) => updateScannerCartQty(prev, item.key, 1))
                      }
                      className="w-9 h-9 rounded-xl bg-orange-500/20 hover:bg-orange-500/30 border border-orange-500/35 flex items-center justify-center text-orange-300 cursor-pointer active:scale-95"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : (
          /* Live Shop + Branch Products Tab */
          <div className="space-y-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                placeholder={`Search ${session.branchName} products, barcode, SKU…`}
                className="w-full h-9 pl-9 pr-3 rounded-xl bg-[#11131c] border border-white/10 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500"
              />
            </div>

            {shopProductsError && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                <span>{shopProductsError}</span>
              </div>
            )}

            {loadingShopProducts && shopProducts.length === 0 ? (
              <div className="py-10 rounded-2xl bg-white/[0.02] border border-white/[0.06] flex flex-col items-center justify-center gap-2">
                <div className="w-6 h-6 rounded-full border-2 border-orange-500/30 border-t-orange-500 animate-spin" />
                <p className="text-[11px] text-zinc-400">
                  Loading products for {session.shopId} ({session.branchName})…
                </p>
              </div>
            ) : filteredShopProducts.length === 0 ? (
              <div className="py-8 rounded-2xl bg-white/[0.02] border border-white/[0.06] text-center px-4">
                <p className="text-xs font-semibold text-zinc-300">
                  No matching products found
                </p>
                <p className="text-[11px] text-zinc-500 mt-1">
                  {shopProducts.length === 0
                    ? `No products are registered under ${session.shopId} (${session.branchName}) yet.`
                    : "Try searching by product name, barcode, or SKU."}
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {filteredShopProducts.map((product) => {
                  const itemKey = product.variantId
                    ? `${product.id}::${product.variantId}`
                    : product.id;
                  const inCartQty =
                    cart.find((c) => c.key === itemKey)?.quantity || 0;
                  const stockQty =
                    typeof product.stock === "number" ? product.stock : undefined;

                  return (
                    <div
                      key={itemKey}
                      className="p-3 rounded-2xl bg-[#11131c] border border-white/[0.08] flex items-center justify-between gap-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold text-white truncate">
                            {product.name}
                          </span>
                          {inCartQty > 0 && (
                            <span className="px-1.5 py-0.5 rounded-md bg-orange-500/20 text-orange-300 text-[10px] font-mono font-bold shrink-0">
                              ×{inCartQty}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 mt-0.5 flex-wrap">
                          {product.variantLabel && (
                            <span className="text-orange-300/90">
                              {product.variantLabel}
                            </span>
                          )}
                          <span className="font-mono text-zinc-500">
                            {product.barcode || product.sku || product.id}
                          </span>
                          {stockQty !== undefined && (
                            <span
                              className={`font-mono text-[10px] px-1.5 py-0.2 rounded ${
                                stockQty > 0
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : "bg-rose-500/15 text-rose-300"
                              }`}
                            >
                              Stock: {stockQty}
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-mono font-bold text-emerald-300 mt-1">
                          {product.currency || currency}{" "}
                          {product.price.toLocaleString("en-US", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </div>
                      </div>

                      <button
                        type="button"
                        aria-label={`Add ${product.name} to cart`}
                        onClick={() => handleAddCatalogProduct(product)}
                        className="h-9 px-3 rounded-xl bg-orange-500/20 hover:bg-orange-500/30 border border-orange-500/35 text-orange-300 text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer active:scale-95"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>
      )}

      {/* Sticky Bottom Total & Checkout Bar (POS Billing Mode Only) */}
      {pageTab === "pos_billing" && (
      <footer className="fixed bottom-0 left-0 right-0 z-30 bg-[#0b0d15]/95 backdrop-blur-xl border-t border-white/10">
        <div className="max-w-lg mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-zinc-400 font-semibold">
              Total ({totals.totalItems} {totals.totalItems === 1 ? "item" : "items"})
            </div>
            <div className="text-lg font-black font-mono text-white leading-tight">
              {currency}{" "}
              {totals.runningTotal.toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </div>
          </div>

          <button
            type="button"
            disabled={cart.length === 0 || isCheckingOut}
            onClick={handleCompleteSale}
            className="h-11 px-5 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-40 text-zinc-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer active:scale-[0.98] transition-all"
          >
            <span>{isCheckingOut ? "Processing…" : "Complete Cash Sale"}</span>
            {!isCheckingOut && <ArrowRight className="w-4 h-4" />}
          </button>
        </div>
      </footer>
      )}

      {/* WhatsApp Receipt Send Modal */}
      {whatsappModalBill && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-3">
          <div className="w-full max-w-md rounded-2xl bg-[#11131c] border border-white/15 p-4 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5 text-sm font-bold text-white">
                  <MessageCircle className="w-4 h-4 text-[#25D366]" />
                  <span>Send Bill Receipt via WhatsApp</span>
                </div>
                <p className="text-[11px] text-zinc-400 mt-0.5 font-mono">
                  {whatsappModalBill.invoiceNumber} • LKR{" "}
                  {Number(
                    whatsappModalBill.grandTotal ?? whatsappModalBill.total ?? 0
                  ).toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWhatsappModalBill(null)}
                aria-label="Close WhatsApp modal"
                className="p-1 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {whatsappError && (
              <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                <span>{whatsappError}</span>
              </div>
            )}

            <form onSubmit={handleSendBillViaWhatsApp} className="space-y-3">
              <div>
                <label
                  htmlFor="wa-customer-phone"
                  className="block text-xs font-semibold text-zinc-300 mb-1.5"
                >
                  Customer WhatsApp Number
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="wa-customer-phone"
                    type="tel"
                    inputMode="tel"
                    required
                    value={whatsappPhoneInput}
                    onChange={(e) => setWhatsappPhoneInput(e.target.value)}
                    placeholder="e.g. 0771234567 or +94771234567"
                    className="w-full h-11 pl-10 pr-3 rounded-xl bg-[#090b12] border border-white/15 text-sm font-mono text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#25D366]"
                  />
                </div>
                <p className="text-[10px] text-zinc-500 mt-1">
                  Local Sri Lankan numbers (077…) are automatically formatted to +94.
                </p>
              </div>

              <button
                type="submit"
                disabled={whatsappSending || !whatsappPhoneInput.trim()}
                className="w-full h-11 rounded-xl bg-[#25D366] hover:bg-[#22c35e] disabled:opacity-50 text-zinc-950 font-bold text-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                <Send className="w-4 h-4" />
                <span>
                  {whatsappSending ? "Preparing Receipt…" : "Open WhatsApp & Send Receipt"}
                </span>
              </button>
            </form>

            {whatsappLastResult?.publicReceiptUrl && (
              <div className="pt-2 border-t border-white/[0.08] space-y-2">
                <div className="text-[10px] text-zinc-400">Digital Receipt Link</div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    readOnly
                    value={whatsappLastResult.publicReceiptUrl}
                    className="flex-1 h-9 px-2.5 rounded-lg bg-[#090b12] border border-white/10 text-[11px] font-mono text-zinc-300"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(
                        whatsappLastResult.publicReceiptUrl
                      );
                      setCopiedReceiptLink(true);
                      setTimeout(() => setCopiedReceiptLink(false), 2000);
                    }}
                    className="h-9 px-3 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-white/10 text-[11px] font-semibold text-white flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {copiedReceiptLink ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
