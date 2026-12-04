"use client";

/**
 * components/settings/StockSettingsWorkspace.tsx
 *
 * "Stock Settings" section inside Shop Settings:
 *   1. "Allow negative stock" toggle (off by default) saved per shop or active branch,
 *      with helper text: "When off, items cannot be sold beyond available stock."
 *   2. Negative Stock Data Cleanup: lists every product and variant with stock < 0 so
 *      the shop owner can review and enter the real verified physical quantity for each
 *      item (never silently resetting counts to zero).
 */

import React, { useEffect, useState, useCallback } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Package,
  RefreshCw,
  Save,
  ShieldCheck,
  Building2,
  Store,
} from "lucide-react";
import { useShopAuth } from "@/lib/context/ShopAuthContext";
import {
  fetchEffectiveStockSettings,
  saveStockSettings,
  fetchNegativeStockItems,
  reconcileNegativeStockItem,
} from "@/lib/services/stockSettingsService";
import type { NegativeStockEntry } from "@/lib/stock/oversellPolicy";

interface StockSettingsWorkspaceProps {
  onBack: () => void;
  showToast: (msg: string) => void;
}

export default function StockSettingsWorkspace({
  onBack,
  showToast,
}: StockSettingsWorkspaceProps) {
  const { shop, user, activeBranchId, activeBranchName, branches } = useShopAuth();

  const hasSpecificBranch = Boolean(activeBranchId && activeBranchId !== "ALL");
  const hasMultipleBranches = branches.length > 1;

  const [scope, setScope] = useState<"shop" | "branch">("shop");
  const [allowNegativeStock, setAllowNegativeStock] = useState<boolean>(false);
  const [shopDefaultAllow, setShopDefaultAllow] = useState<boolean>(false);
  const [branchOverrideAllow, setBranchOverrideAllow] = useState<boolean | null>(null);
  const [loadingSettings, setLoadingSettings] = useState<boolean>(true);
  const [savingToggle, setSavingToggle] = useState<boolean>(false);

  // Negative stock review & cleanup state
  const [negativeItems, setNegativeItems] = useState<NegativeStockEntry[]>([]);
  const [loadingNegative, setLoadingNegative] = useState<boolean>(true);
  const [confirmedCounts, setConfirmedCounts] = useState<Record<string, string>>({});
  const [savingRowKey, setSavingRowKey] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState<boolean>(false);
  const [rowError, setRowError] = useState<Record<string, string>>({});

  const loadSettings = useCallback(async () => {
    if (!shop?.shopId) return;
    setLoadingSettings(true);
    try {
      const data = await fetchEffectiveStockSettings(shop.shopId, activeBranchId);
      setShopDefaultAllow(Boolean(data.shopDefault.allowNegativeStock));
      setBranchOverrideAllow(
        data.branchOverride ? Boolean(data.branchOverride.allowNegativeStock) : null
      );
      if (data.branchOverride && hasSpecificBranch) {
        setScope("branch");
        setAllowNegativeStock(Boolean(data.branchOverride.allowNegativeStock));
      } else {
        setScope("shop");
        setAllowNegativeStock(Boolean(data.shopDefault.allowNegativeStock));
      }
    } catch {
      // fallback default false
    } finally {
      setLoadingSettings(false);
    }
  }, [shop?.shopId, activeBranchId, hasSpecificBranch]);

  const loadNegativeItems = useCallback(async () => {
    if (!shop?.shopId) return;
    setLoadingNegative(true);
    try {
      const res = await fetch(
        `/api/stock/negative?shopId=${encodeURIComponent(shop.shopId)}`
      ).catch(() => null);
      if (res && res.ok) {
        const json = (await res.json()) as { items?: NegativeStockEntry[] };
        setNegativeItems(json.items || []);
      } else {
        const direct = await fetchNegativeStockItems(shop.shopId);
        setNegativeItems(direct);
      }
    } catch {
      const direct = await fetchNegativeStockItems(shop.shopId).catch(() => []);
      setNegativeItems(direct);
    } finally {
      setLoadingNegative(false);
    }
  }, [shop?.shopId]);

  useEffect(() => {
    loadSettings();
    loadNegativeItems();
  }, [loadSettings, loadNegativeItems]);

  const handleScopeSwitch = (nextScope: "shop" | "branch") => {
    setScope(nextScope);
    if (nextScope === "branch") {
      setAllowNegativeStock(
        branchOverrideAllow !== null ? branchOverrideAllow : shopDefaultAllow
      );
    } else {
      setAllowNegativeStock(shopDefaultAllow);
    }
  };

  const handleToggleAllowNegative = async (nextVal: boolean) => {
    if (!shop?.shopId) return;
    setAllowNegativeStock(nextVal);
    setSavingToggle(true);
    try {
      const apiRes = await fetch("/api/stock/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopId: shop.shopId,
          branchId: hasSpecificBranch ? activeBranchId : undefined,
          scope,
          allowNegativeStock: nextVal,
        }),
      }).catch(() => null);

      if (!apiRes || !apiRes.ok) {
        await saveStockSettings({
          shopId: shop.shopId,
          branchId: hasSpecificBranch ? activeBranchId : undefined,
          scope,
          allowNegativeStock: nextVal,
          updatedBy: user?.displayName || user?.username,
        });
      }

      if (scope === "branch") {
        setBranchOverrideAllow(nextVal);
      } else {
        setShopDefaultAllow(nextVal);
      }

      showToast(
        nextVal
          ? "Allow negative stock enabled — overselling is now permitted."
          : "Allow negative stock turned off — overselling is blocked."
      );
    } catch (err: unknown) {
      setAllowNegativeStock(!nextVal);
      showToast(
        err instanceof Error ? err.message : "Failed to update stock setting."
      );
    } finally {
      setSavingToggle(false);
    }
  };

  const handleReconcileSingle = async (entry: NegativeStockEntry) => {
    if (!shop?.shopId || !user) return;
    const raw = (confirmedCounts[entry.key] ?? "").trim();
    if (raw === "") {
      setRowError((prev) => ({
        ...prev,
        [entry.key]: "Enter the real physical count first (0 or more).",
      }));
      return;
    }
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0) {
      setRowError((prev) => ({
        ...prev,
        [entry.key]: "Quantity must be a whole number (0 or greater).",
      }));
      return;
    }

    setRowError((prev) => {
      const next = { ...prev };
      delete next[entry.key];
      return next;
    });
    setSavingRowKey(entry.key);

    try {
      const apiRes = await fetch("/api/stock/negative", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopId: shop.shopId,
          productId: entry.productId,
          variantId: entry.variantId,
          confirmedQuantity: parsed,
          reason: "Negative stock cleanup (owner physical count verified)",
        }),
      }).catch(() => null);

      if (!apiRes || !apiRes.ok) {
        await reconcileNegativeStockItem({
          shopId: shop.shopId,
          productId: entry.productId,
          variantId: entry.variantId,
          confirmedQuantity: parsed,
          reason: "Negative stock cleanup (owner physical count verified)",
          user: {
            userId: user.uid,
            username: user.username,
            role: user.role,
            displayName: user.displayName || user.username,
          },
        });
      }

      setNegativeItems((prev) => prev.filter((item) => item.key !== entry.key));
      setConfirmedCounts((prev) => {
        const next = { ...prev };
        delete next[entry.key];
        return next;
      });
      showToast(
        `Updated "${entry.productName}${
          entry.variantLabel ? ` (${entry.variantLabel})` : ""
        }" from ${entry.currentStock} to ${parsed}.`
      );
    } catch (err: unknown) {
      setRowError((prev) => ({
        ...prev,
        [entry.key]:
          err instanceof Error ? err.message : "Failed to save corrected stock.",
      }));
    } finally {
      setSavingRowKey(null);
    }
  };

  const filledEntries = negativeItems.filter((item) => {
    const raw = (confirmedCounts[item.key] ?? "").trim();
    if (raw === "") return false;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0;
  });

  const handleReconcileEntered = async () => {
    if (filledEntries.length === 0) return;
    setSavingAll(true);
    try {
      for (const entry of filledEntries) {
        await handleReconcileSingle(entry);
      }
    } finally {
      setSavingAll(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col p-6 pt-20 max-w-4xl mx-auto w-full space-y-6">
      {/* Header */}
      <div className="pb-4 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">Stock Settings</h2>
          <p className="text-xs text-zinc-400 mt-1">
            Control overselling behavior and review any products with negative stock
          </p>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-zinc-300 text-xs font-medium cursor-pointer"
        >
          Back
        </button>
      </div>

      {/* 1. Oversell Protection Setting Card */}
      <div className="rounded-2xl bg-white/[0.025] border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-300">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Sales Stock Enforcement</span>
          </div>

          {hasSpecificBranch && hasMultipleBranches && (
            <div className="flex items-center p-0.5 rounded-lg bg-black/50 border border-white/10 text-[11px]">
              <button
                type="button"
                onClick={() => handleScopeSwitch("shop")}
                className={`px-2.5 py-1 rounded-md flex items-center gap-1 cursor-pointer transition-colors ${
                  scope === "shop"
                    ? "bg-white/15 text-white font-semibold"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Store className="w-3 h-3" />
                <span>All Branches</span>
              </button>
              <button
                type="button"
                onClick={() => handleScopeSwitch("branch")}
                className={`px-2.5 py-1 rounded-md flex items-center gap-1 cursor-pointer transition-colors ${
                  scope === "branch"
                    ? "bg-white/15 text-white font-semibold"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Building2 className="w-3 h-3" />
                <span>{activeBranchName}</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-4 p-4 rounded-xl bg-black/35 border border-white/[0.07]">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <label
                htmlFor="allow-negative-stock-toggle"
                className="text-sm font-semibold text-white cursor-pointer"
              >
                Allow negative stock
              </label>
              <span
                className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${
                  allowNegativeStock
                    ? "bg-amber-500/15 text-amber-300 border-amber-500/35"
                    : "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                }`}
              >
                {allowNegativeStock ? "ON" : "OFF (Protected)"}
              </span>
            </div>
            <p className="text-xs text-zinc-400">
              When off, items cannot be sold beyond available stock.
            </p>
          </div>

          <button
            id="allow-negative-stock-toggle"
            type="button"
            role="switch"
            aria-checked={allowNegativeStock}
            disabled={loadingSettings || savingToggle}
            onClick={() => handleToggleAllowNegative(!allowNegativeStock)}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
              allowNegativeStock ? "bg-amber-500" : "bg-zinc-700"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                allowNegativeStock ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>

        <div className="text-[11px] text-zinc-500">
          Applies to both the POS checkout interface (product cards, variants, bill quantity
          controls) and server-side payment validation.
        </div>
      </div>

      {/* 2. Negative Stock Data Cleanup & Owner Verification */}
      <div className="rounded-2xl bg-white/[0.025] border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <AlertTriangle
                className={`w-4 h-4 ${
                  negativeItems.length > 0 ? "text-rose-400" : "text-emerald-400"
                }`}
              />
              <h3 className="text-sm font-bold text-white">
                Negative Stock Cleanup ({negativeItems.length})
              </h3>
            </div>
            <p className="text-xs text-zinc-400 mt-1">
              Review products currently below zero and enter each item&apos;s verified physical
              stock count. Counts are never silently reset to zero.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {filledEntries.length > 1 && (
              <button
                type="button"
                disabled={savingAll}
                onClick={handleReconcileEntered}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>
                  {savingAll
                    ? "Updating..."
                    : `Save ${filledEntries.length} Entered Counts`}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={loadNegativeItems}
              disabled={loadingNegative}
              className="px-3 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingNegative ? "animate-spin" : ""}`}
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {loadingNegative ? (
          <div className="py-8 text-center text-xs text-zinc-500">
            Scanning catalog for negative stock items...
          </div>
        ) : negativeItems.length === 0 ? (
          <div className="p-6 rounded-xl bg-emerald-500/[0.05] border border-emerald-500/20 flex items-center gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
            <div>
              <div className="text-xs font-semibold text-emerald-200">
                All stock counts are clean
              </div>
              <div className="text-[11px] text-emerald-300/70">
                No products or variants currently have a negative stock balance.
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            {negativeItems.map((entry) => {
              const inputVal = confirmedCounts[entry.key] ?? "";
              const isSavingThis = savingRowKey === entry.key;
              const errMsg = rowError[entry.key];

              return (
                <div
                  key={entry.key}
                  className="p-3.5 rounded-xl bg-black/40 border border-rose-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Package className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      <span className="text-xs font-bold text-white truncate">
                        {entry.productName}
                      </span>
                      {entry.variantLabel && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/10 text-zinc-200">
                          {entry.variantLabel}
                        </span>
                      )}
                      <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/35">
                        Current: {entry.currentStock}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-500 font-mono">
                      SKU: {entry.sku || "—"}
                      {entry.branchId ? ` · Branch: ${entry.branchName || entry.branchId}` : ""}
                    </div>
                    {errMsg && (
                      <div className="text-[11px] text-rose-400 font-medium">{errMsg}</div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="number"
                      min={0}
                      step={1}
                      value={inputVal}
                      onChange={(e) => {
                        setConfirmedCounts((prev) => ({
                          ...prev,
                          [entry.key]: e.target.value,
                        }));
                        if (rowError[entry.key]) {
                          setRowError((prev) => {
                            const next = { ...prev };
                            delete next[entry.key];
                            return next;
                          });
                        }
                      }}
                      placeholder="Real qty"
                      aria-label={`Confirmed physical stock for ${entry.productName}`}
                      className="w-28 px-3 py-1.5 rounded-lg bg-white/[0.05] border border-white/15 text-xs font-mono text-white placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500"
                    />
                    <button
                      type="button"
                      disabled={isSavingThis || savingAll}
                      onClick={() => handleReconcileSingle(entry)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{isSavingThis ? "Saving..." : "Update"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
