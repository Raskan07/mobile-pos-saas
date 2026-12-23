"use client";

import React, { useState, useEffect, useMemo, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Building2,
  FileSpreadsheet,
  FileText,
  Layers,
  Lock,
  RefreshCw,
  Settings,
  X,
} from "lucide-react";
import { useShopAuth } from "@/lib/context/ShopAuthContext";
import { useRBAC } from "@/lib/rbac/useRBAC";
import {
  AccountingReportType,
  DateRangePreset,
  ReportDateFilter,
} from "@/lib/types/accountingReport";
import {
  getDateFilter,
  fetchRawAccountingData,
  getCachedRawAccountingData,
  generateMasterAccountingReport,
} from "@/lib/services/accountingReportsService";
import {
  exportAccountingReportToPdf,
  exportAccountingReportToExcel,
} from "@/lib/exporters/accountingReportsExporter";
import AccountingStatementsSidebar, {
  STATEMENTS_CONFIG,
} from "@/components/reports/AccountingStatementsSidebar";
import DateRangeDropdown from "@/components/reports/DateRangeDropdown";
import FinancialStatementsView from "@/components/reports/FinancialStatementsView";
import { IOSSpinner } from "@/components/ui/IOSSpinner";
import { getStoredReceiptSettings, fetchReceiptSettings } from "@/lib/services/receiptSettingsService";
import {
  isStatementLocked,
  type ShopStatementSettings,
} from "@/lib/types/statementSettings";
import {
  fetchShopStatementSettings,
  getStoredStatementSettings,
} from "@/lib/services/statementSettingsService";

function ReportsPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { shop, user, isAuthenticated, isLoading: authLoading } = useShopAuth();
  const { isShopAdmin } = useRBAC();

  // Active Report Type from query param or default to "pnl"
  const initialType = (searchParams.get("report") as AccountingReportType) || "pnl";
  const [activeReport, setActiveReport] = useState<AccountingReportType>(
    STATEMENTS_CONFIG.some((s) => s.id === initialType) ? initialType : "pnl"
  );

  // Open/Close Modal State for Statements Sidebar
  const [isModalOpen, setIsModalOpen] = useState(false);
  // Locked Pro Statement prompt modal
  const [lockedPromptStatement, setLockedPromptStatement] = useState<{
    id: AccountingReportType;
    title: string;
  } | null>(null);

  // Date Filter State
  const [datePreset, setDatePreset] = useState<DateRangePreset>("this_month");
  const [customStart, setCustomStart] = useState<string>(() => {
    const d = new Date();
    d.setDate(1);
    return d.toISOString().split("T")[0];
  });
  const [customEnd, setCustomEnd] = useState<string>(() => {
    return new Date().toISOString().split("T")[0];
  });

  // Raw fetched data state
  const [rawData, setRawData] = useState<{
    sales: any[];
    purchases: any[];
    products: any[];
    customers: any[];
    expenses: any[];
    repairs: any[];
    repairParts: any[];
    services?: any[];
    installments?: any[];
  }>({ sales: [], purchases: [], products: [], customers: [], expenses: [], repairs: [], repairParts: [], services: [], installments: [] });

  const [isLoadingData, setIsLoadingData] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  // Compute Active Date Filter
  const dateFilter: ReportDateFilter = useMemo(() => {
    return getDateFilter(datePreset, customStart, customEnd);
  }, [datePreset, customStart, customEnd]);

  // Current authenticated Shop ID
  const currentShopId = shop?.shopId || "";
  const currentShopName = shop?.shopName || currentShopId || "Store";

  const [shopCurrency, setShopCurrency] = useState<string>(() =>
    getStoredReceiptSettings(currentShopId, currentShopName).currency || "LKR"
  );
  const [statementSettings, setStatementSettings] = useState<ShopStatementSettings>(() =>
    getStoredStatementSettings(currentShopId)
  );

  useEffect(() => {
    if (!currentShopId) return;
    const local = getStoredReceiptSettings(currentShopId, currentShopName);
    setShopCurrency(local.currency || "LKR");
    fetchReceiptSettings(currentShopId, currentShopName).then((remote) => {
      setShopCurrency(remote.currency || "LKR");
    });

    const localStmt = getStoredStatementSettings(currentShopId);
    setStatementSettings(localStmt);
    fetchShopStatementSettings(currentShopId).then((remoteStmt) => {
      setStatementSettings(remoteStmt);
    });
  }, [currentShopId, currentShopName]);

  const lockedStatementIds = useMemo(() => {
    const set = new Set<AccountingReportType>();
    for (const stmt of STATEMENTS_CONFIG) {
      if (isStatementLocked(stmt.id, statementSettings)) {
        set.add(stmt.id);
      }
    }
    return set;
  }, [statementSettings]);

  // If user landed directly via URL on a locked statement, fall back safely and show unlock prompt
  useEffect(() => {
    if (lockedStatementIds.has(activeReport)) {
      const cfg = STATEMENTS_CONFIG.find((s) => s.id === activeReport);
      setLockedPromptStatement({
        id: activeReport,
        title: cfg?.title || "Pro Statement",
      });
      const fallback = STATEMENTS_CONFIG.find((s) => !lockedStatementIds.has(s.id))?.id || "pnl";
      setActiveReport(fallback);
    }
  }, [activeReport, lockedStatementIds]);

  const loadData = async (targetShopId: string, silent = false) => {
    if (!targetShopId) return;
    if (!silent) setIsLoadingData(true);
    try {
      const data = await fetchRawAccountingData(targetShopId);
      setRawData(data);
    } catch (err) {
      console.error("[Reports] Failed to fetch accounting raw data for shop:", targetShopId, err);
    } finally {
      setIsLoadingData(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    if (isAuthenticated && currentShopId) {
      const cached = getCachedRawAccountingData(currentShopId);
      if (cached) {
        setRawData(cached);
        setIsLoadingData(false);
        loadData(currentShopId, true);
      } else {
        loadData(currentShopId, false);
      }
    }
  }, [isAuthenticated, currentShopId]);

  const handleRefresh = () => {
    if (currentShopId) {
      setIsRefreshing(true);
      loadData(currentShopId, true);
    }
  };

  // Handle URL param changes when report changes (blocking locked Pro Statements)
  const handleSelectReport = (reportId: AccountingReportType) => {
    if (lockedStatementIds.has(reportId)) {
      const cfg = STATEMENTS_CONFIG.find((s) => s.id === reportId);
      setLockedPromptStatement({
        id: reportId,
        title: cfg?.title || "Pro Statement",
      });
      return;
    }
    setActiveReport(reportId);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("report", reportId);
      window.history.replaceState({}, "", url.toString());
    }
  };

  // Generate Master Reports Data based strictly on the current shop ID + statement settings
  const masterReport = useMemo(() => {
    return generateMasterAccountingReport(
      currentShopId || "SHOP",
      currentShopName,
      dateFilter,
      {
        ...rawData,
        statementSettings,
      }
    );
  }, [currentShopId, currentShopName, dateFilter, rawData, statementSettings]);

  // Active statement config
  const activeConfig = useMemo(() => {
    return (
      STATEMENTS_CONFIG.find((s) => s.id === activeReport) ||
      STATEMENTS_CONFIG[0]
    );
  }, [activeReport]);

  // Primary Exports in Top Bar
  const handleExportPdf = () => {
    exportAccountingReportToPdf({
      reportType: activeReport,
      reportTitle: activeConfig.title,
      reportData: masterReport,
      operatorName: user?.displayName || user?.username || "Admin",
      currency: shopCurrency,
    });
  };

  const handleExportExcel = () => {
    exportAccountingReportToExcel({
      reportType: activeReport,
      reportTitle: activeConfig.title,
      reportData: masterReport,
      operatorName: user?.displayName || user?.username || "Admin",
      currency: shopCurrency,
    });
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#07080d] flex items-center justify-center">
        <IOSSpinner size={36} color="#ffffff" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#07080d] text-zinc-100 flex flex-col">
      {/* ── Top Header Bar ─────────────────────────────────────────── */}
      <header className="sticky top-0 z-40 bg-[#07080d]/85 backdrop-blur-xl border-b border-white/[0.08] px-3 sm:px-6 py-2.5 flex items-center justify-between gap-3">
        {/* Left: Back Navigation & Title */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => router.push("/shop/dashboard")}
            className="w-8 h-8 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] flex items-center justify-center text-zinc-300 hover:text-white transition-all cursor-pointer active:scale-95"
            title="Return to Dashboard"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm sm:text-base font-bold text-white tracking-tight">
                Reports &amp; SST
              </h1>
              <span className="text-[9px] font-semibold uppercase px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 hidden sm:inline">
                Accounting Engine
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-[10px] text-zinc-400">
              <Building2 className="w-3 h-3 text-zinc-500" />
              <span className="text-zinc-300 font-medium truncate max-w-[120px] sm:max-w-none">
                {currentShopName}
              </span>
              {shop?.shopId && (
                <span className="font-mono text-[9px] text-zinc-500">({shop.shopId})</span>
              )}
            </div>
          </div>
        </div>

        {/* Center / Right: Statements Modal Trigger, Date Range, Refresh, and Exports */}
        <div className="flex items-center gap-2">
          {/* Open/Close Statements Modal Trigger Button */}
          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.1] text-xs font-semibold text-white transition-all cursor-pointer shadow-sm active:scale-95"
            title="Open Accounting Statements Menu"
          >
            <Layers className="w-3.5 h-3.5 text-emerald-400" />
            <span className="text-zinc-400 hidden md:inline">Statement:</span>
            <span className="text-white font-bold max-w-[140px] truncate">{activeConfig.title}</span>
            <span className="text-[9px] font-mono px-1 py-0.2 rounded bg-white/[0.08] text-zinc-300 border border-white/[0.08]">
              {STATEMENTS_CONFIG.length}
            </span>
          </button>

          {/* Date Range Dropdown */}
          <DateRangeDropdown
            preset={datePreset}
            onPresetChange={(newPreset) => setDatePreset(newPreset)}
            customStart={customStart}
            customEnd={customEnd}
            onCustomRangeChange={(start, end) => {
              setCustomStart(start);
              setCustomEnd(end);
            }}
            activeLabel={dateFilter.label}
          />

          {/* Refresh Action */}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="w-8 h-8 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] flex items-center justify-center text-zinc-400 hover:text-white transition-all cursor-pointer disabled:opacity-50 active:scale-95"
            title="Refresh Report Data"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin text-white" : ""}`} />
          </button>

          {/* Export PDF (Primary) */}
          <button
            type="button"
            onClick={handleExportPdf}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 text-rose-300 hover:text-white text-xs font-semibold transition-all cursor-pointer active:scale-95 shadow-sm"
            title="Export Selected Statement as PDF"
          >
            <FileText className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">PDF</span>
          </button>

          {/* Export Excel (Primary) */}
          <button
            type="button"
            onClick={handleExportExcel}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/20 text-emerald-300 hover:text-white text-xs font-semibold transition-all cursor-pointer active:scale-95 shadow-sm"
            title="Export Selected Statement as Excel"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Excel</span>
          </button>
        </div>
      </header>

      {/* ── Open / Close Statements Modal ──────────────────────────── */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-start p-3 sm:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150">
          <div
            className="fixed inset-0"
            onClick={() => setIsModalOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-64 sm:w-72 max-w-[85vw] animate-in slide-in-from-left duration-200">
            <AccountingStatementsSidebar
              selectedReport={activeReport}
              onSelectReport={handleSelectReport}
              lockedStatementIds={lockedStatementIds}
              onClose={() => setIsModalOpen(false)}
            />
          </div>
        </div>
      )}

      {/* ── Locked Pro Statement Modal ─────────────────────────────── */}
      {lockedPromptStatement && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-in fade-in duration-150"
          onClick={() => setLockedPromptStatement(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-[#10121a] border border-white/12 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
                  <Lock className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">
                    {lockedPromptStatement.title} is Locked
                  </h3>
                  <p className="text-[11px] text-amber-300/90">Pro Statement</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLockedPromptStatement(null)}
                className="p-1.5 rounded-lg bg-white/5 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs text-zinc-300 leading-relaxed">
              <p>
                Go to <span className="font-semibold text-white">Settings → Statements &amp; Pro</span>{" "}
                to configure required financial details (such as Total Liabilities, Owner&apos;s Capital,
                and Opening Cash &amp; Bank balances) and unlock Pro Statements.
              </p>
            </div>

            <div className="px-5 py-3.5 border-t border-white/10 flex items-center justify-end gap-2 bg-white/[0.01]">
              <button
                type="button"
                onClick={() => setLockedPromptStatement(null)}
                className="px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-xs font-medium text-zinc-300 cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  setLockedPromptStatement(null);
                  router.push("/shop/settings?view=statements");
                }}
                className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>Go to Settings &amp; Unlock</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Main View (Full-Width / Maximum View Area) ─────────────── */}
      <main className="flex-1 max-w-[1600px] w-full mx-auto p-3 sm:p-5 lg:p-6">
        {isLoadingData ? (
          <div className="rounded-xl bg-white/[0.03] border border-white/[0.08] p-12 flex flex-col items-center justify-center gap-3 text-center">
            <IOSSpinner size={32} color="#ffffff" />
            <div className="space-y-1">
              <p className="text-xs font-semibold text-white">
                Loading Financial Statements...
              </p>
              <p className="text-[11px] text-zinc-400 max-w-sm">
                Reconciling live ledger data, sales, purchases, and tax accounts for{" "}
                <span className="text-zinc-200 font-medium">{currentShopName}</span>.
              </p>
            </div>
          </div>
        ) : (
          <FinancialStatementsView
            reportType={activeReport}
            reportTitle={activeConfig.title}
            reportData={masterReport}
            operatorName={user?.displayName || user?.username || "Admin"}
            currency={shopCurrency}
          />
        )}
      </main>
    </div>
  );
}

export default function ReportsPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#07080d] flex items-center justify-center">
          <IOSSpinner size={36} color="#ffffff" />
        </div>
      }
    >
      <ReportsPageContent />
    </Suspense>
  );
}
