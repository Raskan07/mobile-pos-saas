"use client";

/**
 * components/settings/StatementsSettingsWorkspace.tsx
 *
 * Financial Statements & Pro Statements Management workspace inside Shop Settings.
 * - Shows live Shop Stock Valuation (products + repair parts stock) driving Balance Sheet & Trial Balance.
 * - Configures required financial figures (Total Liabilities, Owner's Capital [default 0],
 *   Opening Cash & Bank balances, Opening Payables, Fixed Assets).
 * - Unlocks / locks Pro Statements (Trial Balance & GL, Bank & Cash Recon) and manages
 *   lock status across all accounting statements.
 */

import React, { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Scale,
  Lock,
  Unlock,
  CheckCircle2,
  AlertCircle,
  Package,
  ExternalLink,
  Save,
  ShieldCheck,
} from "lucide-react";
import { useShopAuth } from "@/lib/context/ShopAuthContext";
import {
  DEFAULT_LOCKED_PRO_STATEMENTS,
  createDefaultStatementSettings,
  isProStatement,
  isStatementLocked,
  type ShopStatementSettings,
} from "@/lib/types/statementSettings";
import {
  fetchShopStatementSettings,
  getStoredStatementSettings,
  saveShopStatementSettings,
} from "@/lib/services/statementSettingsService";
import { fetchRawAccountingData } from "@/lib/services/accountingReportsService";
import { STATEMENTS_CONFIG } from "@/components/reports/AccountingStatementsSidebar";
import type { AccountingReportType } from "@/lib/types/accountingReport";

interface StatementsSettingsWorkspaceProps {
  onBack: () => void;
  showToast: (msg: string) => void;
  currency?: string;
}

export default function StatementsSettingsWorkspace({
  onBack,
  showToast,
  currency = "LKR",
}: StatementsSettingsWorkspaceProps) {
  const router = useRouter();
  const { shop, user } = useShopAuth();
  const shopId = shop?.shopId || "";

  const [settings, setSettings] = useState<ShopStatementSettings>(() =>
    getStoredStatementSettings(shopId)
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Form fields (strings so empty vs explicit "0" is distinguishable for required check)
  const [totalLiabilitiesInput, setTotalLiabilitiesInput] = useState("0");
  const [liabilitiesNoteInput, setLiabilitiesNoteInput] = useState("");
  const [ownersCapitalInput, setOwnersCapitalInput] = useState("0");
  const [openingCashInput, setOpeningCashInput] = useState("0");
  const [openingBankInput, setOpeningBankInput] = useState("0");
  const [openingPayableInput, setOpeningPayableInput] = useState("0");
  const [fixedAssetsInput, setFixedAssetsInput] = useState("0");
  const [includeCashInAssets, setIncludeCashInAssets] = useState(false);
  const [includeReceivablesInAssets, setIncludeReceivablesInAssets] = useState(false);

  // Live stock summary from shop inventory
  const [stockSummary, setStockSummary] = useState<{
    skus: number;
    units: number;
    stockCostValue: number;
    loading: boolean;
  }>({ skus: 0, units: 0, stockCostValue: 0, loading: true });

  useEffect(() => {
    if (!shopId) return;
    let active = true;
    setLoading(true);

    fetchShopStatementSettings(shopId)
      .then((loaded) => {
        if (!active) return;
        setSettings(loaded);
        setTotalLiabilitiesInput(String(loaded.totalLiabilities ?? 0));
        setLiabilitiesNoteInput(loaded.liabilitiesNote || "");
        setOwnersCapitalInput(String(loaded.ownersCapital ?? 0));
        setOpeningCashInput(String(loaded.openingCashBalance ?? 0));
        setOpeningBankInput(String(loaded.openingBankBalance ?? 0));
        setOpeningPayableInput(String(loaded.openingAccountsPayable ?? 0));
        setFixedAssetsInput(String(loaded.fixedAssetsValue ?? 0));
        setIncludeCashInAssets(Boolean(loaded.includeLiquidCashInCurrentAssets));
        setIncludeReceivablesInAssets(Boolean(loaded.includeReceivablesInCurrentAssets));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    fetchRawAccountingData(shopId)
      .then((raw) => {
        if (!active) return;
        let skus = 0;
        let units = 0;
        let stockCostValue = 0;
        for (const p of raw.products || []) {
          skus += 1;
          const q = Math.max(0, Number(p.stockQuantity) || 0);
          const c = Math.max(0, Number(p.costPrice) || 0);
          units += q;
          stockCostValue += q * c;
        }
        for (const rp of raw.repairParts || []) {
          skus += 1;
          const rawRp = rp as unknown as {
            stockQuantity?: number;
            inStockQty?: number;
            costPrice?: number;
            costPriceLKR?: number;
          };
          const q = Math.max(0, Number(rawRp.stockQuantity ?? rawRp.inStockQty ?? 0) || 0);
          const c = Math.max(0, Number(rawRp.costPrice ?? rawRp.costPriceLKR ?? 0) || 0);
          units += q;
          stockCostValue += q * c;
        }
        setStockSummary({
          skus,
          units,
          stockCostValue: Math.round(stockCostValue * 100) / 100,
          loading: false,
        });
      })
      .catch(() => {
        if (active) setStockSummary((prev) => ({ ...prev, loading: false }));
      });

    return () => {
      active = false;
    };
  }, [shopId]);

  const validateRequiredFields = (): string | null => {
    if (totalLiabilitiesInput.trim() === "" || Number.isNaN(Number(totalLiabilitiesInput)) || Number(totalLiabilitiesInput) < 0) {
      return "Total Liabilities is required (enter 0 if your shop has no external liabilities).";
    }
    if (ownersCapitalInput.trim() === "" || Number.isNaN(Number(ownersCapitalInput)) || Number(ownersCapitalInput) < 0) {
      return "Owner's Capital must be 0 or greater (default is 0).";
    }
    if (openingCashInput.trim() === "" || Number.isNaN(Number(openingCashInput)) || Number(openingCashInput) < 0) {
      return "Opening Cash Balance is required (enter 0 if starting from zero).";
    }
    if (openingBankInput.trim() === "" || Number.isNaN(Number(openingBankInput)) || Number(openingBankInput) < 0) {
      return "Opening Bank Balance is required (enter 0 if starting from zero).";
    }
    return null;
  };

  const buildPayloadFromForm = (
    overrideLocks?: Partial<Record<AccountingReportType, boolean>>,
    overrideProUnlocked?: boolean
  ): Partial<ShopStatementSettings> => {
    const nextProUnlocked =
      overrideProUnlocked !== undefined ? overrideProUnlocked : settings.proStatementsUnlocked;
    const nextLocks = overrideLocks ?? settings.lockedStatements;

    return {
      proStatementsUnlocked: nextProUnlocked,
      lockedStatements: nextLocks,
      totalLiabilities: Math.max(0, Number(totalLiabilitiesInput) || 0),
      liabilitiesNote: liabilitiesNoteInput.trim(),
      ownersCapital: Math.max(0, Number(ownersCapitalInput) || 0),
      openingCashBalance: Math.max(0, Number(openingCashInput) || 0),
      openingBankBalance: Math.max(0, Number(openingBankInput) || 0),
      openingAccountsPayable: Math.max(0, Number(openingPayableInput) || 0),
      fixedAssetsValue: Math.max(0, Number(fixedAssetsInput) || 0),
      includeLiquidCashInCurrentAssets: includeCashInAssets,
      includeReceivablesInCurrentAssets: includeReceivablesInAssets,
      requiredSetupCompleted: true,
    };
  };

  const handleSaveSettings = async (unlockPro?: boolean) => {
    if (!shopId) return;
    const err = validateRequiredFields();
    if (err) {
      setValidationError(err);
      return;
    }
    setValidationError(null);
    setSaving(true);
    try {
      let nextLocks = { ...settings.lockedStatements };
      let nextPro = settings.proStatementsUnlocked;

      if (unlockPro === true) {
        nextPro = true;
        for (const proId of DEFAULT_LOCKED_PRO_STATEMENTS) {
          nextLocks[proId] = false;
        }
      } else if (unlockPro === false) {
        nextPro = false;
        for (const proId of DEFAULT_LOCKED_PRO_STATEMENTS) {
          nextLocks[proId] = true;
        }
      }

      const saved = await saveShopStatementSettings(
        shopId,
        buildPayloadFromForm(nextLocks, nextPro),
        user?.displayName || user?.username || "Admin"
      );
      setSettings(saved);
      showToast(
        unlockPro === true
          ? "Pro Statements unlocked & balances saved"
          : unlockPro === false
          ? "Pro Statements locked & settings saved"
          : "Statement settings saved"
      );
    } catch (e: unknown) {
      showToast(e instanceof Error ? e.message : "Failed to save statement settings");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleSingleStatement = async (reportId: AccountingReportType) => {
    if (!shopId) return;
    const currentlyLocked = isStatementLocked(reportId, settings);
    if (currentlyLocked && isProStatement(reportId)) {
      const err = validateRequiredFields();
      if (err) {
        setValidationError(err);
        return;
      }
    }
    setValidationError(null);

    const nextLocks: Partial<Record<AccountingReportType, boolean>> = {
      ...settings.lockedStatements,
      [reportId]: !currentlyLocked,
    };
    const anyProUnlocked = DEFAULT_LOCKED_PRO_STATEMENTS.some((id) => nextLocks[id] === false);

    setSaving(true);
    try {
      const saved = await saveShopStatementSettings(
        shopId,
        buildPayloadFromForm(nextLocks, anyProUnlocked),
        user?.displayName || user?.username || "Admin"
      );
      setSettings(saved);
      const label = STATEMENTS_CONFIG.find((s) => s.id === reportId)?.title || reportId;
      showToast(`${label} ${!currentlyLocked ? "locked" : "unlocked"}`);
    } catch (e: unknown) {
      showToast(e instanceof Error ? e.message : "Failed to update statement access");
    } finally {
      setSaving(false);
    }
  };

  const proLockedCount = useMemo(() => {
    return DEFAULT_LOCKED_PRO_STATEMENTS.filter((id) => isStatementLocked(id, settings)).length;
  }, [settings]);

  const effectivePreview = useMemo(() => {
    const base = createDefaultStatementSettings(shopId);
    const totalLiab =
      (Number(totalLiabilitiesInput) || 0) + (Number(openingPayableInput) || 0);
    const ownerCap = Number(ownersCapitalInput) || 0;
    const stockAssets = stockSummary.stockCostValue;
    return {
      stockAssets,
      totalLiab,
      ownerCap: ownerCap ?? base.ownersCapital,
    };
  }, [shopId, totalLiabilitiesInput, openingPayableInput, ownersCapitalInput, stockSummary.stockCostValue]);

  return (
    <div className="flex-1 flex flex-col p-6 pt-20 max-w-5xl mx-auto w-full space-y-5">
      {/* Header */}
      <div className="pb-4 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Scale className="w-5 h-5 text-orange-400" />
            <h2 className="text-xl font-bold text-white">Statements &amp; Pro Management</h2>
          </div>
          <p className="text-xs text-zinc-400 mt-1">
            Configure required financial balances and manage access to Pro Statements (Trial Balance &amp; GL, Bank &amp; Cash Recon)
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => router.push("/shop/reports")}
            className="px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.08] text-zinc-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
            <span>Open Reports</span>
          </button>
          <button
            type="button"
            onClick={onBack}
            className="px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-zinc-300 text-xs font-medium cursor-pointer"
          >
            Back
          </button>
        </div>
      </div>

      {loading ? (
        <div className="py-12 flex items-center justify-center">
          <div className="w-7 h-7 rounded-full border-2 border-orange-500/30 border-t-orange-500 animate-spin" />
        </div>
      ) : (
        <>
          {/* Live Shop Stock Basis & Pro Statements Status Banner */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/[0.08] flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">
                  <Package className="w-3.5 h-3.5 text-amber-400" />
                  <span>Live Shop Stock Valuation (Asset Base)</span>
                </div>
                <div className="text-lg font-bold font-mono text-white">
                  {stockSummary.loading
                    ? "…"
                    : `${currency} ${stockSummary.stockCostValue.toLocaleString("en-US", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}`}
                </div>
                <p className="text-[11px] text-zinc-400">
                  {stockSummary.skus} items • {stockSummary.units.toLocaleString()} units in stock.
                  Balance Sheet Current Assets &amp; Trial Balance Inventory are calculated directly from this stock value.
                </p>
              </div>
            </div>

            <div
              className={`p-4 rounded-2xl border flex flex-col justify-between gap-3 ${
                proLockedCount === 0
                  ? "bg-emerald-500/[0.06] border-emerald-500/25"
                  : "bg-orange-500/[0.06] border-orange-500/25"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                    {proLockedCount === 0 ? (
                      <Unlock className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <Lock className="w-4 h-4 text-orange-400" />
                    )}
                    <span>
                      Pro Statements: {proLockedCount === 0 ? "Unlocked" : "Locked"}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-300 mt-1">
                    {proLockedCount === 0
                      ? "Trial Balance & GL and Bank & Cash Recon are unlocked for this shop."
                      : "Enter required financial details below (Total Liabilities, Owner's Capital, Opening Cash & Bank) to unlock Trial Balance & GL and Bank & Cash Recon."}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {proLockedCount > 0 ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSaveSettings(true)}
                    className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-zinc-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    <span>{saving ? "Saving..." : "Save & Unlock Pro Statements"}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSaveSettings(false)}
                    className="px-3.5 py-2 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/10 text-zinc-200 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5 text-amber-400" />
                    <span>Lock Pro Statements</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {validationError && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{validationError}</span>
            </div>
          )}

          {/* Required Financial Inputs Section */}
          <div className="p-5 rounded-2xl bg-white/[0.025] border border-white/[0.08] space-y-4">
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>Required Statement Inputs</span>
                </h3>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  Owner&apos;s Capital defaults to 0. Enter your shop&apos;s liabilities and opening balances so Balance Sheet, Trial Balance &amp; GL, and Bank &amp; Cash Recon remain accurate.
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSaveSettings()}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? "Saving..." : "Save Inputs"}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 text-xs">
              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Total Liabilities ({currency}) *
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={totalLiabilitiesInput}
                  onChange={(e) => setTotalLiabilitiesInput(e.target.value)}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white font-mono focus:outline-none focus:border-orange-500/60"
                />
                <p className="text-[10px] text-zinc-500 mt-1">
                  Bank loans, credit facilities, or business debt (0 if none)
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Owner&apos;s Capital ({currency}) *
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={ownersCapitalInput}
                  onChange={(e) => setOwnersCapitalInput(e.target.value)}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white font-mono focus:outline-none focus:border-orange-500/60"
                />
                <p className="text-[10px] text-zinc-500 mt-1">
                  Set to 0 by default unless paid-in capital is declared
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Liabilities Description (Optional)
                </label>
                <input
                  type="text"
                  value={liabilitiesNoteInput}
                  onChange={(e) => setLiabilitiesNoteInput(e.target.value)}
                  placeholder="e.g. Business Loan, Supplier Credit"
                  className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white focus:outline-none focus:border-orange-500/60"
                />
                <p className="text-[10px] text-zinc-500 mt-1">
                  Shown on Balance Sheet Liabilities note
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Opening Cash Balance ({currency}) *
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={openingCashInput}
                  onChange={(e) => setOpeningCashInput(e.target.value)}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white font-mono focus:outline-none focus:border-orange-500/60"
                />
                <p className="text-[10px] text-zinc-500 mt-1">
                  Opening till float for Bank &amp; Cash Recon
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Opening Bank Balance ({currency}) *
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={openingBankInput}
                  onChange={(e) => setOpeningBankInput(e.target.value)}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white font-mono focus:outline-none focus:border-orange-500/60"
                />
                <p className="text-[10px] text-zinc-500 mt-1">
                  Starting business bank balance
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Fixed / Store Equipment Assets ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={fixedAssetsInput}
                  onChange={(e) => setFixedAssetsInput(e.target.value)}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white font-mono focus:outline-none focus:border-orange-500/60"
                />
                <p className="text-[10px] text-zinc-500 mt-1">
                  POS hardware, shelves, AC, fixtures (Non-Current Assets)
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Opening Accounts Payable ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={openingPayableInput}
                  onChange={(e) => setOpeningPayableInput(e.target.value)}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white font-mono focus:outline-none focus:border-orange-500/60"
                />
                <p className="text-[10px] text-zinc-500 mt-1">
                  Prior supplier balances outside recorded Purchase Orders
                </p>
              </div>
            </div>

            {/* Balance Sheet Current Assets Scope Toggles */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/[0.06]">
              <label className="p-3 rounded-xl bg-black/40 border border-white/10 flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-white">
                    Include Cash &amp; Bank in Current Assets
                  </div>
                  <div className="text-[10px] text-zinc-400">
                    Off by default so Balance Sheet Current Assets reflects shop stock value only
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={includeCashInAssets}
                  onChange={(e) => setIncludeCashInAssets(e.target.checked)}
                  className="w-4 h-4 accent-orange-500 shrink-0"
                />
              </label>

              <label className="p-3 rounded-xl bg-black/40 border border-white/10 flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-white">
                    Include Receivables in Current Assets
                  </div>
                  <div className="text-[10px] text-zinc-400">
                    Off by default; enable to add customer credit &amp; installment AR to Current Assets
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={includeReceivablesInAssets}
                  onChange={(e) => setIncludeReceivablesInAssets(e.target.checked)}
                  className="w-4 h-4 accent-orange-500 shrink-0"
                />
              </label>
            </div>

            {/* Live Balance Sheet Summary Strip */}
            <div className="px-3.5 py-2.5 rounded-xl bg-black/40 border border-white/[0.07] flex flex-wrap items-center justify-between gap-3 text-[11px] font-mono">
              <span className="text-zinc-400">
                Stock Asset Base:{" "}
                <span className="text-emerald-300 font-bold">
                  {currency} {effectivePreview.stockAssets.toLocaleString()}
                </span>
              </span>
              <span className="text-zinc-400">
                Configured Liabilities:{" "}
                <span className="text-amber-300 font-bold">
                  {currency} {effectivePreview.totalLiab.toLocaleString()}
                </span>
              </span>
              <span className="text-zinc-400">
                Owner&apos;s Capital:{" "}
                <span className="text-white font-bold">
                  {currency} {effectivePreview.ownerCap.toLocaleString()}
                </span>
              </span>
            </div>
          </div>

          {/* Manage All Financial Statements Access */}
          <div className="p-5 rounded-2xl bg-white/[0.025] border border-white/[0.08] space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.07]">
              <div>
                <h3 className="text-sm font-bold text-white">Manage All Statements</h3>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  Lock or unlock individual accounting statements. Trial Balance &amp; GL and Bank &amp; Cash Recon are locked by default.
                </p>
              </div>
              <span className="text-[11px] font-mono text-zinc-400">
                {STATEMENTS_CONFIG.length} Statements
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {STATEMENTS_CONFIG.map((stmt) => {
                const Icon = stmt.icon;
                const locked = isStatementLocked(stmt.id, settings);
                const isPro = isProStatement(stmt.id);
                return (
                  <div
                    key={stmt.id}
                    className={`p-3 rounded-xl border flex items-center justify-between gap-3 transition-colors ${
                      locked
                        ? "bg-black/40 border-amber-500/25"
                        : "bg-white/[0.02] border-white/[0.07]"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                          locked
                            ? "bg-amber-500/10 text-amber-300 border border-amber-500/25"
                            : "bg-white/[0.06] text-zinc-200"
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-white truncate">
                            {stmt.title}
                          </span>
                          {isPro && (
                            <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-300 border border-orange-500/30">
                              Pro
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-zinc-400 truncate">{stmt.description}</p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleToggleSingleStatement(stmt.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 shrink-0 cursor-pointer transition-colors ${
                        locked
                          ? "bg-orange-500/15 hover:bg-orange-500/25 text-orange-300 border border-orange-500/30"
                          : "bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30"
                      }`}
                    >
                      {locked ? (
                        <>
                          <Lock className="w-3 h-3" />
                          <span>Locked</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-3 h-3" />
                          <span>Unlocked</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
