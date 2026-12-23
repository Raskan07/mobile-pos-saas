"use client";

/**
 * components/repair/RepairPartsStockTab.tsx
 *
 * Dedicated Repair Parts Stock management tab inside the Repair Workspace.
 * Stores repair spare parts directly under `shops/{shopId}/repair_parts/{partId}`
 * with unit cost, selling price, physical quantity, reserved quantity, and low-stock alerts.
 * Strictly Firestore-backed — zero mock or seeded items.
 */

import React, { useMemo, useState } from "react";
import {
  Package,
  Plus,
  Search,
  Edit3,
  Trash2,
  X,
  ArrowUpDown,
} from "lucide-react";
import {
  REPAIR_PARTS_CATEGORIES,
  createRepairPartStock,
  updateRepairPartStock,
  adjustRepairPartStockQuantity,
  deleteRepairPartStock,
  type RepairPartStockItem,
} from "@/lib/services/repairPartsStockService";
import { getSellableStock } from "@/lib/stock/oversellPolicy";
import type { AuditUser } from "@/lib/types/catalog";

interface RepairPartsStockTabProps {
  shopId: string;
  branchId: string;
  user: AuditUser;
  currency: string;
  parts: RepairPartStockItem[];
  loading: boolean;
  isManager: boolean;
  onToast: (message: string) => void;
}

export default function RepairPartsStockTab({
  shopId,
  branchId,
  user,
  currency,
  parts,
  loading,
  isManager,
  onToast,
}: RepairPartsStockTabProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");

  // Add / Edit Part Modal
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingPart, setEditingPart] = useState<RepairPartStockItem | null>(null);
  const [partName, setPartName] = useState("");
  const [partSku, setPartSku] = useState("");
  const [partCategory, setPartCategory] = useState<string>(REPAIR_PARTS_CATEGORIES[0]);
  const [partModel, setPartModel] = useState("");
  const [partCost, setPartCost] = useState("");
  const [partSell, setPartSell] = useState("");
  const [partQty, setPartQty] = useState("");
  const [partMinStock, setPartMinStock] = useState("2");
  const [partSupplier, setPartSupplier] = useState("");
  const [partNotes, setPartNotes] = useState("");
  const [saving, setSaving] = useState(false);

  // Quick Restock / Adjust Qty Modal
  const [adjustPart, setAdjustPart] = useState<RepairPartStockItem | null>(null);
  const [adjustMode, setAdjustMode] = useState<"add" | "set">("add");
  const [adjustQty, setAdjustQty] = useState("1");
  const [adjustCost, setAdjustCost] = useState("");
  const [adjustReason, setAdjustReason] = useState("");
  const [adjusting, setAdjusting] = useState(false);

  const fmt = (val: number) =>
    `${currency} ${(Number(val) || 0).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  const filteredParts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return parts.filter((p) => {
      if (selectedCategory !== "ALL" && p.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        (p.compatibleModel && p.compatibleModel.toLowerCase().includes(q)) ||
        (p.supplierName && p.supplierName.toLowerCase().includes(q))
      );
    });
  }, [parts, searchQuery, selectedCategory]);

  const openCreateModal = () => {
    setEditingPart(null);
    setPartName("");
    setPartSku("");
    setPartCategory(REPAIR_PARTS_CATEGORIES[0]);
    setPartModel("");
    setPartCost("");
    setPartSell("");
    setPartQty("1");
    setPartMinStock("2");
    setPartSupplier("");
    setPartNotes("");
    setIsFormOpen(true);
  };

  const openEditModal = (p: RepairPartStockItem) => {
    setEditingPart(p);
    setPartName(p.name);
    setPartSku(p.sku);
    setPartCategory(p.category || REPAIR_PARTS_CATEGORIES[0]);
    setPartModel(p.compatibleModel || "");
    setPartCost(String(p.costPrice));
    setPartSell(String(p.sellingPrice));
    setPartQty(String(p.stockQuantity));
    setPartMinStock(String(p.minStockLevel ?? 2));
    setPartSupplier(p.supplierName || "");
    setPartNotes(p.notes || "");
    setIsFormOpen(true);
  };

  const handleSavePart = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = partName.trim();
    if (!cleanName) return;

    setSaving(true);
    try {
      const payload = {
        name: cleanName,
        sku: partSku.trim() || undefined,
        category: partCategory,
        compatibleModel: partModel.trim(),
        costPrice: Math.max(0, Number(partCost) || 0),
        sellingPrice: Math.max(0, Number(partSell) || 0),
        stockQuantity: Math.max(0, Math.round(Number(partQty) || 0)),
        minStockLevel: Math.max(0, Math.round(Number(partMinStock) || 0)),
        supplierName: partSupplier.trim(),
        notes: partNotes.trim(),
      };

      if (editingPart) {
        await updateRepairPartStock(shopId, editingPart.id, user, payload);
        onToast(`Updated repair part "${cleanName}".`);
      } else {
        await createRepairPartStock(shopId, branchId, user, payload);
        onToast(`Added "${cleanName}" to Repair Parts Stock.`);
      }
      setIsFormOpen(false);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to save repair part.");
    } finally {
      setSaving(false);
    }
  };

  const openAdjustModal = (p: RepairPartStockItem) => {
    setAdjustPart(p);
    setAdjustMode("add");
    setAdjustQty("1");
    setAdjustCost(String(p.costPrice));
    setAdjustReason("");
  };

  const handleConfirmAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustPart) return;
    setAdjusting(true);
    try {
      const qtyNum = Math.round(Number(adjustQty) || 0);
      const nextCost =
        adjustCost.trim() !== "" ? Math.max(0, Number(adjustCost) || 0) : undefined;
      const res = await adjustRepairPartStockQuantity(shopId, branchId, adjustPart.id, user, {
        mode: adjustMode,
        quantity: qtyNum,
        newCostPrice: nextCost,
        reason: adjustReason.trim() || undefined,
      });
      onToast(
        `Updated "${adjustPart.name}" stock: ${res.previousStock} → ${res.newStock} units.`
      );
      setAdjustPart(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to update part stock.");
    } finally {
      setAdjusting(false);
    }
  };

  const handleDeletePart = async (p: RepairPartStockItem) => {
    if (p.reservedQuantity > 0) {
      onToast(
        `Cannot delete "${p.name}" while ${p.reservedQuantity} unit(s) are reserved on active repair jobs.`
      );
      return;
    }
    if (!window.confirm(`Delete "${p.name}" from Repair Parts Stock?`)) return;
    try {
      await deleteRepairPartStock(shopId, p.id);
      onToast(`Deleted repair part "${p.name}".`);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : "Failed to delete repair part.");
    }
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-[#07080d]/60">
      {/* Filter & Action Toolbar */}
      <div className="px-5 py-3 border-b border-white/[0.07] bg-[#0b0c14]/70 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 flex-1 min-w-[220px] max-w-md relative">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search repair part name, SKU, model or supplier..."
            className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-black/50 border border-white/10 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500/50"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => setSelectedCategory("ALL")}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap cursor-pointer ${
              selectedCategory === "ALL"
                ? "bg-orange-500 text-zinc-950 font-bold"
                : "bg-white/[0.04] text-zinc-400 hover:text-white"
            }`}
          >
            All ({parts.length})
          </button>
          {REPAIR_PARTS_CATEGORIES.map((cat) => {
            const count = parts.filter((p) => p.category === cat).length;
            if (count === 0 && selectedCategory !== cat) return null;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap cursor-pointer ${
                  selectedCategory === cat
                    ? "bg-orange-500 text-zinc-950 font-bold"
                    : "bg-white/[0.04] text-zinc-400 hover:text-white"
                }`}
              >
                {cat} ({count})
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="px-3.5 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow-md shadow-orange-500/20 shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Repair Part</span>
        </button>
      </div>

      {/* Parts Table */}
      <div className="flex-1 overflow-y-auto p-5">
        {loading ? (
          <div className="py-16 text-center text-xs text-zinc-500">
            Loading repair parts stock...
          </div>
        ) : filteredParts.length === 0 ? (
          <div className="py-16 text-center max-w-md mx-auto space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-white/[0.03] border border-white/[0.07] flex items-center justify-center mx-auto text-zinc-500">
              <Package className="w-6 h-6" />
            </div>
            <div className="text-sm font-bold text-zinc-200">
              {parts.length === 0
                ? "No Repair Parts in Stock Yet"
                : "No matching repair parts found"}
            </div>
            <p className="text-xs text-zinc-500">
              {parts.length === 0
                ? "Store your spare parts (screens, batteries, charging ports, ICs) with unit cost and stock quantity here so technicians can reserve and bill them directly on repair jobs."
                : "Try another search term or select All categories."}
            </p>
            {parts.length === 0 && (
              <button
                type="button"
                onClick={openCreateModal}
                className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs cursor-pointer"
              >
                + Add First Repair Part
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-2xl border border-white/[0.08] bg-[#0c0d16]/70 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-black/40 text-[10px] uppercase tracking-wider text-zinc-400 border-b border-white/[0.07]">
                  <th className="py-3 px-4">Part & Model</th>
                  <th className="py-3 px-3">SKU / Category</th>
                  <th className="py-3 px-3 text-right">Unit Cost</th>
                  <th className="py-3 px-3 text-right">Sell Price</th>
                  <th className="py-3 px-3 text-center">Quantity</th>
                  <th className="py-3 px-3 text-right">Stock Cost Value</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filteredParts.map((part) => {
                  const avail = getSellableStock(part.stockQuantity, part.reservedQuantity);
                  const isOut = avail <= 0;
                  const isLow = !isOut && avail <= (part.minStockLevel ?? 2);
                  const unitMargin = part.sellingPrice - part.costPrice;
                  const totalPartCost = Math.max(0, part.stockQuantity) * part.costPrice;

                  return (
                    <tr
                      key={part.id}
                      className="hover:bg-white/[0.025] transition-colors"
                    >
                      <td className="py-3 px-4">
                        <div className="font-bold text-white">{part.name}</div>
                        <div className="text-[10.5px] text-zinc-400 flex items-center gap-2 flex-wrap mt-0.5">
                          {part.compatibleModel && (
                            <span className="text-indigo-300">{part.compatibleModel}</span>
                          )}
                          {part.supplierName && (
                            <span className="text-zinc-500">Supplier: {part.supplierName}</span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        <div className="font-mono text-[11px] text-zinc-200">{part.sku}</div>
                        <div className="text-[10px] text-zinc-500">{part.category}</div>
                      </td>

                      <td className="py-3 px-3 text-right font-mono font-semibold text-amber-300">
                        {fmt(part.costPrice)}
                      </td>

                      <td className="py-3 px-3 text-right font-mono">
                        <div className="font-bold text-white">{fmt(part.sellingPrice)}</div>
                        <div
                          className={`text-[10px] ${
                            unitMargin >= 0 ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          {unitMargin >= 0 ? "+" : ""}
                          {fmt(unitMargin)}
                        </div>
                      </td>

                      <td className="py-3 px-3 text-center">
                        <div className="inline-flex flex-col items-center">
                          <span
                            className={`px-2 py-0.5 rounded-full font-mono font-bold text-[11px] border ${
                              isOut
                                ? "bg-rose-500/15 text-rose-300 border-rose-500/35"
                                : isLow
                                ? "bg-amber-500/15 text-amber-300 border-amber-500/35"
                                : "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                            }`}
                          >
                            {avail} avail
                          </span>
                          <span className="text-[10px] font-mono text-zinc-500 mt-0.5">
                            Total {part.stockQuantity}
                            {part.reservedQuantity > 0 ? ` · ${part.reservedQuantity} rsv` : ""}
                          </span>
                        </div>
                      </td>

                      <td className="py-3 px-3 text-right font-mono font-bold text-zinc-200">
                        {fmt(totalPartCost)}
                      </td>

                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openAdjustModal(part)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                            title="Restock or adjust quantity"
                          >
                            <ArrowUpDown className="w-3 h-3" />
                            <span>Stock</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(part)}
                            className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.12] text-zinc-300 hover:text-white cursor-pointer"
                            title="Edit part details & cost"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          {isManager && (
                            <button
                              type="button"
                              onClick={() => handleDeletePart(part)}
                              className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300 cursor-pointer"
                              title="Delete part"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Repair Part Modal */}
      {isFormOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setIsFormOpen(false)}
        >
          <form
            onSubmit={handleSavePart}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-[#10121a] border border-white/10 shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-white">
                  {editingPart ? "Edit Repair Part" : "Add Repair Part to Stock"}
                </h3>
                <p className="text-[11px] text-zinc-400">
                  Track purchase cost, selling price, and live spare part quantity
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                className="p-1.5 rounded-lg bg-white/5 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 max-h-[75vh] overflow-y-auto text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Part Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={partName}
                    onChange={(e) => setPartName(e.target.value)}
                    placeholder="e.g. OLED Display Assembly, Battery Cell, Charging IC..."
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white focus:outline-none focus:border-orange-500"
                    autoFocus
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Category
                  </label>
                  <select
                    value={partCategory}
                    onChange={(e) => setPartCategory(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white focus:outline-none focus:border-orange-500"
                  >
                    {REPAIR_PARTS_CATEGORIES.map((c) => (
                      <option key={c} value={c} className="bg-zinc-900">
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    SKU / Part Code (auto if empty)
                  </label>
                  <input
                    type="text"
                    value={partSku}
                    onChange={(e) => setPartSku(e.target.value)}
                    placeholder="PRT-1001"
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 font-mono text-white focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Unit Cost ({currency}) *
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    value={partCost}
                    onChange={(e) => setPartCost(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 font-mono text-white focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Selling Price ({currency}) *
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    value={partSell}
                    onChange={(e) => setPartSell(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 font-mono text-white focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Stock Quantity *
                  </label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={partQty}
                    onChange={(e) => setPartQty(e.target.value)}
                    placeholder="0"
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 font-mono text-white focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Low-Stock Alert Level
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={partMinStock}
                    onChange={(e) => setPartMinStock(e.target.value)}
                    placeholder="2"
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 font-mono text-white focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Compatible Device Model
                  </label>
                  <input
                    type="text"
                    value={partModel}
                    onChange={(e) => setPartModel(e.target.value)}
                    placeholder="e.g. Galaxy S24 / Pixel 8..."
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Supplier
                  </label>
                  <input
                    type="text"
                    value={partSupplier}
                    onChange={(e) => setPartSupplier(e.target.value)}
                    placeholder="Supplier name (optional)"
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Notes
                  </label>
                  <input
                    type="text"
                    value={partNotes}
                    onChange={(e) => setPartNotes(e.target.value)}
                    placeholder="Quality grade, warranty terms, bin location..."
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white focus:outline-none focus:border-orange-500"
                  />
                </div>
              </div>
            </div>

            <div className="px-4 py-2.5 border-t border-white/10 flex items-center justify-end gap-2 bg-white/[0.01]">
              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                className="h-7 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-[11.5px] font-semibold text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="h-7 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 text-[11.5px] font-bold cursor-pointer disabled:opacity-50"
              >
                {saving ? "Saving..." : editingPart ? "Save Changes" : "Add to Stock"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Quick Restock / Adjust Quantity Modal */}
      {adjustPart && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setAdjustPart(null)}
        >
          <form
            onSubmit={handleConfirmAdjust}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-[#10121a] border border-white/10 shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-white">Adjust Part Stock</h3>
                <p className="text-[11px] text-zinc-400">
                  {adjustPart.name} · Current: {adjustPart.stockQuantity} units (
                  {adjustPart.reservedQuantity} reserved)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdjustPart(null)}
                className="p-1.5 rounded-lg bg-white/5 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-black/50 border border-white/10">
                <button
                  type="button"
                  onClick={() => setAdjustMode("add")}
                  className={`py-1.5 rounded-lg font-semibold cursor-pointer ${
                    adjustMode === "add"
                      ? "bg-emerald-600 text-white"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  Restock (+ Add)
                </button>
                <button
                  type="button"
                  onClick={() => setAdjustMode("set")}
                  className={`py-1.5 rounded-lg font-semibold cursor-pointer ${
                    adjustMode === "set"
                      ? "bg-orange-500 text-zinc-950 font-bold"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  Set Exact Qty
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    {adjustMode === "add" ? "Units to Add *" : "New Physical Quantity *"}
                  </label>
                  <input
                    type="number"
                    required
                    value={adjustQty}
                    onChange={(e) => setAdjustQty(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 font-mono text-white focus:outline-none focus:border-emerald-500"
                    autoFocus
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Unit Cost ({currency})
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={adjustCost}
                    onChange={(e) => setAdjustCost(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 font-mono text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Reason / Supplier Note
                </label>
                <input
                  type="text"
                  value={adjustReason}
                  onChange={(e) => setAdjustReason(e.target.value)}
                  placeholder="e.g. New batch received, physical audit..."
                  className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            <div className="px-4 py-2.5 border-t border-white/10 flex items-center justify-end gap-2 bg-white/[0.01]">
              <button
                type="button"
                onClick={() => setAdjustPart(null)}
                className="h-7 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-[11.5px] font-semibold text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={adjusting}
                className="h-7 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11.5px] font-bold cursor-pointer disabled:opacity-50"
              >
                {adjusting ? "Updating..." : "Confirm Stock Update"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
