"use client";

/**
 * components/settings/ServiceCatalogueWorkspace.tsx
 *
 * Multi-tenant Service Catalogue Management screen inside Shop Settings.
 * Allows each shop (and optionally per branch) to configure its own repair & labour
 * services: name, category, default price, taxability, estimated duration, and active state.
 */

import React, { useEffect, useState, useMemo } from "react";
import {
  Wrench,
  Plus,
  Edit3,
  Trash2,
  Clock,
  CheckCircle2,
  X,
  Sparkles,
  Search,
  Percent,
  Package,
} from "lucide-react";
import { useShopAuth } from "@/lib/context/ShopAuthContext";
import {
  SERVICE_CATEGORIES,
  type ServiceCatalogueItem,
} from "@/lib/types/serviceCatalogue";
import {
  subscribeToShopServices,
  createShopService,
  updateShopService,
  deleteShopService,
} from "@/lib/services/serviceCatalogueService";
import {
  subscribeToRepairPartsStock,
  type RepairPartStockItem,
} from "@/lib/services/repairPartsStockService";
import { getSellableStock } from "@/lib/stock/oversellPolicy";

interface ServiceCatalogueWorkspaceProps {
  onBack: () => void;
  showToast: (msg: string) => void;
  currency?: string;
}

export default function ServiceCatalogueWorkspace({
  onBack,
  showToast,
  currency = "LKR",
}: ServiceCatalogueWorkspaceProps) {
  const { shop, user, activeBranchId, activeBranchName, branches } = useShopAuth();

  const [services, setServices] = useState<ServiceCatalogueItem[]>([]);
  const [repairParts, setRepairParts] = useState<RepairPartStockItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [editingService, setEditingService] = useState<ServiceCatalogueItem | null>(null);
  const [isFormOpen, setIsFormOpen] = useState(false);

  // Form state
  const [name, setName] = useState("");
  const [category, setCategory] = useState<string>(SERVICE_CATEGORIES[0]);
  const [description, setDescription] = useState("");
  const [defaultPrice, setDefaultPrice] = useState("");
  const [partsCost, setPartsCost] = useState("");
  const [selectedRepairPartId, setSelectedRepairPartId] = useState<string>("");
  const [repairPartQty, setRepairPartQty] = useState<string>("1");
  const [partPickerSearch, setPartPickerSearch] = useState<string>("");
  const [taxable, setTaxable] = useState(true);
  const [estimatedDurationMinutes, setEstimatedDurationMinutes] = useState("");
  const [branchScope, setBranchScope] = useState<string>("ALL");
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!shop?.shopId) return;
    setLoading(true);
    const unsubServices = subscribeToShopServices(
      shop.shopId,
      undefined,
      (list) => {
        setServices(list);
        setLoading(false);
      },
      true
    );
    const unsubParts = subscribeToRepairPartsStock(
      shop.shopId,
      undefined,
      (parts) => setRepairParts(parts)
    );
    return () => {
      unsubServices();
      unsubParts();
    };
  }, [shop?.shopId]);

  const repairPartsById = useMemo(() => {
    const map = new Map<string, RepairPartStockItem>();
    for (const p of repairParts) map.set(p.id, p);
    return map;
  }, [repairParts]);

  const selectedRepairPart = selectedRepairPartId
    ? repairPartsById.get(selectedRepairPartId) || null
    : null;

  const filteredModalRepairParts = useMemo(() => {
    const q = partPickerSearch.trim().toLowerCase();
    const scoped = repairParts.filter(
      (p) => branchScope === "ALL" || p.branchId === "ALL" || p.branchId === branchScope
    );
    if (!q) return scoped;
    return scoped.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        (p.compatibleModel && p.compatibleModel.toLowerCase().includes(q))
    );
  }, [repairParts, partPickerSearch, branchScope]);

  const effectiveModalPartsCost = useMemo(() => {
    const qty = Math.max(1, Math.floor(Number(repairPartQty) || 1));
    if (selectedRepairPart) {
      return Math.round(selectedRepairPart.costPrice * qty * 100) / 100;
    }
    return partsCost.trim() ? Math.max(0, Number(partsCost) || 0) : 0;
  }, [selectedRepairPart, repairPartQty, partsCost]);

  const filteredServices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return services;
    return services.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        (s.description && s.description.toLowerCase().includes(q))
    );
  }, [services, searchQuery]);

  const openCreateForm = () => {
    setEditingService(null);
    setName("");
    setCategory(SERVICE_CATEGORIES[0]);
    setDescription("");
    setDefaultPrice("");
    setPartsCost("");
    setSelectedRepairPartId("");
    setRepairPartQty("1");
    setPartPickerSearch("");
    setTaxable(true);
    setEstimatedDurationMinutes("30");
    setBranchScope("ALL");
    setActive(true);
    setIsFormOpen(true);
  };

  const openEditForm = (svc: ServiceCatalogueItem) => {
    setEditingService(svc);
    setName(svc.name);
    setCategory(svc.category || SERVICE_CATEGORIES[0]);
    setDescription(svc.description || "");
    setDefaultPrice(String(svc.defaultPrice));
    setSelectedRepairPartId(svc.repairPartId || "");
    setRepairPartQty(String(Math.max(1, svc.repairPartQty || 1)));
    setPartPickerSearch("");
    setPartsCost(svc.partsCost && svc.partsCost > 0 ? String(svc.partsCost) : "");
    setTaxable(svc.taxable !== false);
    setEstimatedDurationMinutes(
      svc.estimatedDurationMinutes ? String(svc.estimatedDurationMinutes) : ""
    );
    setBranchScope(svc.branchId || "ALL");
    setActive(svc.active !== false);
    setIsFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop?.shopId || !user) return;
    const cleanName = name.trim();
    if (!cleanName) {
      showToast("Service name is required.");
      return;
    }

    setSaving(true);
    try {
      const auditUser = {
        userId: user.uid,
        username: user.username,
        role: user.role,
        displayName: user.displayName || user.username,
      };
      const duration = estimatedDurationMinutes.trim()
        ? Math.max(0, Number(estimatedDurationMinutes) || 0)
        : undefined;
      const cleanPartQty = Math.max(1, Math.floor(Number(repairPartQty) || 1));
      const parsedPartsCost = selectedRepairPart
        ? Math.round(selectedRepairPart.costPrice * cleanPartQty * 100) / 100
        : partsCost.trim()
        ? Math.max(0, Number(partsCost) || 0)
        : 0;
      const matchedBranch = branches.find((b) => b.branchId === branchScope);
      const linkedPartPayload = selectedRepairPart
        ? {
            repairPartId: selectedRepairPart.id,
            repairPartName: selectedRepairPart.name,
            repairPartSku: selectedRepairPart.sku,
            repairPartQty: cleanPartQty,
          }
        : selectedRepairPartId && editingService?.repairPartId === selectedRepairPartId
        ? {
            repairPartId: editingService.repairPartId,
            repairPartName: editingService.repairPartName || "",
            repairPartSku: editingService.repairPartSku || "",
            repairPartQty: cleanPartQty,
          }
        : {
            repairPartId: "",
            repairPartName: "",
            repairPartSku: "",
            repairPartQty: 1,
          };

      if (editingService) {
        await updateShopService(shop.shopId, editingService.id, auditUser, {
          name: cleanName,
          category,
          description,
          defaultPrice: Math.max(0, Number(defaultPrice) || 0),
          partsCost: parsedPartsCost,
          ...linkedPartPayload,
          taxable,
          estimatedDurationMinutes: duration ?? 0,
          branchId: branchScope,
          branchName: matchedBranch?.name,
          active,
        });
        showToast(`Updated service "${cleanName}"`);
      } else {
        await createShopService(shop.shopId, auditUser, {
          name: cleanName,
          category,
          description,
          defaultPrice: Math.max(0, Number(defaultPrice) || 0),
          partsCost: parsedPartsCost > 0 ? parsedPartsCost : undefined,
          ...(linkedPartPayload.repairPartId ? linkedPartPayload : {}),
          taxable,
          estimatedDurationMinutes: duration,
          branchId: branchScope,
          branchName: matchedBranch?.name,
          active,
        });
        showToast(`Created service "${cleanName}"`);
      }
      setIsFormOpen(false);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to save service.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col p-6 pt-20 max-w-5xl mx-auto w-full space-y-5">
      {/* Header */}
      <div className="pb-4 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Wrench className="w-5 h-5 text-orange-400" />
            <h2 className="text-xl font-bold text-white">Service Catalogue</h2>
          </div>
          <p className="text-xs text-zinc-400 mt-1">
            Manage labour and repair services billed in the POS Services tab. Optionally link a part from Repair Parts Stock to auto-calculate parts cost and track stock.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={openCreateForm}
            className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Service</span>
          </button>
          <button
            type="button"
            onClick={onBack}
            className="px-4 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-zinc-300 text-xs font-medium cursor-pointer"
          >
            Back
          </button>
        </div>
      </div>

      {/* Search */}
      <div className="relative max-w-md">
        <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search services by name or category..."
          className="w-full pl-9 pr-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500/50"
        />
      </div>

      {/* Services List */}
      {loading ? (
        <div className="py-12 text-center text-xs text-zinc-500">
          Loading service catalogue...
        </div>
      ) : filteredServices.length === 0 ? (
        <div className="p-10 rounded-2xl bg-white/[0.02] border border-white/[0.07] text-center space-y-3">
          <Wrench className="w-8 h-8 text-zinc-600 mx-auto" />
          <div className="text-sm font-semibold text-zinc-300">No services configured yet</div>
          <p className="text-xs text-zinc-500 max-w-md mx-auto">
            Add labour services such as Battery Replacement, Display Replacement, Charging Port
            Repair, or Software Fix so cashiers can bill them alongside products.
          </p>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={openCreateForm}
              className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs cursor-pointer"
            >
              + Add First Service
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredServices.map((svc) => {
            const livePart = svc.repairPartId
              ? repairPartsById.get(svc.repairPartId)
              : undefined;
            const partQty = Math.max(1, svc.repairPartQty || 1);
            const liveAvailable = livePart
              ? getSellableStock(livePart.stockQuantity, livePart.reservedQuantity)
              : undefined;
            const displayPartsCost = livePart
              ? Math.round(livePart.costPrice * partQty * 100) / 100
              : Math.max(0, Number(svc.partsCost) || 0);
            return (
            <div
              key={svc.id}
              className={`p-4 rounded-2xl border transition-all flex items-start justify-between gap-3 ${
                svc.active !== false
                  ? "bg-white/[0.025] border-white/[0.08]"
                  : "bg-black/30 border-white/[0.05] opacity-60"
              }`}
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-bold text-white truncate">{svc.name}</span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-orange-500/15 text-orange-300 border border-orange-500/30">
                    {svc.category}
                  </span>
                  {svc.active === false && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400">
                      Archived
                    </span>
                  )}
                </div>
                {svc.description && (
                  <p className="text-[11px] text-zinc-400 line-clamp-2">{svc.description}</p>
                )}
                {svc.repairPartId && (
                  <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                    <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-sky-500/10 text-sky-300 border border-sky-500/25">
                      <Package className="w-3 h-3" />
                      <span>
                        {livePart?.name || svc.repairPartName || "Linked Part"} ×{partQty}
                      </span>
                    </span>
                    {liveAvailable !== undefined && (
                      <span
                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                          liveAvailable >= partQty
                            ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/25"
                            : "bg-rose-500/10 text-rose-300 border-rose-500/30"
                        }`}
                      >
                        {liveAvailable >= partQty
                          ? `Stock: ${liveAvailable}`
                          : `Out of stock (${liveAvailable})`}
                      </span>
                    )}
                  </div>
                )}
                <div className="flex items-center gap-3 text-[11px] font-mono text-zinc-300 flex-wrap pt-0.5">
                  <span className="font-bold text-emerald-300">
                    {currency} {svc.defaultPrice.toLocaleString()}
                  </span>
                  {displayPartsCost > 0 && (
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25"
                      title="Internal repair parts cost — deducted as COGS in financial reports"
                    >
                      Parts Cost: {currency} {displayPartsCost.toLocaleString()}
                    </span>
                  )}
                  {displayPartsCost > 0 && (
                    <span className="text-[10px] text-zinc-400">
                      Net: {currency} {(svc.defaultPrice - displayPartsCost).toLocaleString()}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 text-zinc-400">
                    <Percent className="w-3 h-3" />
                    {svc.taxable !== false ? "Taxable" : "Tax Exempt"}
                  </span>
                  {svc.estimatedDurationMinutes ? (
                    <span className="inline-flex items-center gap-1 text-zinc-400">
                      <Clock className="w-3 h-3" />
                      {svc.estimatedDurationMinutes} min
                    </span>
                  ) : null}
                  {svc.branchId && svc.branchId !== "ALL" && (
                    <span className="text-zinc-500">
                      Branch: {svc.branchName || svc.branchId}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => openEditForm(svc)}
                  className="p-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-zinc-300 hover:text-white cursor-pointer"
                  title="Edit service"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!shop?.shopId) return;
                    if (!window.confirm(`Delete service "${svc.name}"?`)) return;
                    await deleteShopService(shop.shopId, svc.id);
                    showToast(`Deleted "${svc.name}"`);
                  }}
                  className="p-2 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 cursor-pointer"
                  title="Delete service"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Modal */}
      {isFormOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setIsFormOpen(false)}
        >
          <form
            onSubmit={handleSave}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-[#11131a] border border-white/12 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">
                {editingService ? "Edit Service" : "Add Catalogue Service"}
              </h3>
              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                className="p-1 rounded-lg bg-white/5 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs max-h-[75vh] overflow-y-auto">
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Service Name *</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Battery Replacement"
                  className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white focus:outline-none focus:border-orange-500/60"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">
                    Default Price ({currency}) *
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    required
                    value={defaultPrice}
                    onChange={(e) => setDefaultPrice(e.target.value)}
                    placeholder="2500"
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white font-mono focus:outline-none focus:border-orange-500/60"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Category</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white"
                  >
                    {SERVICE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Optional Repair Part from Repair Parts Stock */}
              <div className="p-3.5 rounded-xl bg-black/40 border border-white/10 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Package className="w-3.5 h-3.5 text-orange-400" />
                    <span className="text-[11px] font-semibold text-white">
                      Repair Part from Stock (Optional)
                    </span>
                  </div>
                  {selectedRepairPartId && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedRepairPartId("");
                        setRepairPartQty("1");
                        setPartsCost("");
                      }}
                      className="text-[10px] text-zinc-400 hover:text-rose-300 cursor-pointer"
                    >
                      Clear part
                    </button>
                  )}
                </div>

                {repairParts.length === 0 ? (
                  <p className="text-[11px] text-zinc-400">
                    No parts in Repair Parts Stock yet. Add parts under{" "}
                    <span className="text-zinc-200 font-medium">Repair → Repair Parts Stock</span>{" "}
                    to link stock &amp; auto-fill cost here, or leave blank for labour-only service.
                  </p>
                ) : (
                  <>
                    <div className="relative">
                      <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={partPickerSearch}
                        onChange={(e) => setPartPickerSearch(e.target.value)}
                        placeholder="Filter Repair Parts Stock by name, SKU, or model..."
                        className="w-full pl-7 pr-2.5 py-1.5 rounded-lg bg-[#0d0f17] border border-white/10 text-[11px] text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500/60"
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-2.5">
                      <div className="col-span-2">
                        <label className="block text-[10px] text-zinc-400 mb-1">
                          Select Part from Repair Parts Stock
                        </label>
                        <select
                          value={selectedRepairPartId}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            setSelectedRepairPartId(nextId);
                            if (nextId) {
                              const picked = repairPartsById.get(nextId);
                              if (picked) {
                                const qty = Math.max(1, Math.floor(Number(repairPartQty) || 1));
                                setPartsCost(String(Math.round(picked.costPrice * qty * 100) / 100));
                              }
                            } else {
                              setPartsCost("");
                            }
                          }}
                          className="w-full px-2.5 py-2 rounded-lg bg-[#0d0f17] border border-white/10 text-xs text-white"
                        >
                          <option value="">None (labour only / manual cost)</option>
                          {filteredModalRepairParts.map((p) => {
                            const avail = getSellableStock(p.stockQuantity, p.reservedQuantity);
                            return (
                              <option key={p.id} value={p.id}>
                                {p.name} ({p.sku}) — Cost: {currency} {p.costPrice.toLocaleString()} • Stock: {avail}
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10px] text-zinc-400 mb-1">
                          {selectedRepairPart ? "Part Qty / Service" : `Manual Cost (${currency})`}
                        </label>
                        {selectedRepairPart ? (
                          <input
                            type="number"
                            min={1}
                            step={1}
                            value={repairPartQty}
                            onChange={(e) => setRepairPartQty(e.target.value)}
                            className="w-full px-2.5 py-2 rounded-lg bg-[#0d0f17] border border-white/10 text-xs text-white font-mono focus:outline-none focus:border-orange-500/60"
                          />
                        ) : (
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={partsCost}
                            onChange={(e) => setPartsCost(e.target.value)}
                            placeholder="0 (opt.)"
                            className="w-full px-2.5 py-2 rounded-lg bg-[#0d0f17] border border-white/10 text-xs text-white font-mono focus:outline-none focus:border-orange-500/60"
                          />
                        )}
                      </div>
                    </div>
                  </>
                )}

                {selectedRepairPart ? (
                  <div className="px-3 py-2 rounded-lg bg-amber-500/[0.08] border border-amber-500/25 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="text-zinc-300">
                      <span className="font-semibold text-white">{selectedRepairPart.name}</span>
                      {" • "}
                      <span>
                        Unit Cost: {currency} {selectedRepairPart.costPrice.toLocaleString()}
                      </span>
                      {" • "}
                      <span className="font-mono text-amber-300">
                        Parts Cost: {currency} {effectiveModalPartsCost.toLocaleString()}
                      </span>
                      <div className="text-[10px] text-zinc-400 mt-0.5">
                        Auto-deducts {Math.max(1, Math.floor(Number(repairPartQty) || 1))} unit(s) from Repair Parts Stock on sale &amp; posts COGS to all reports
                      </div>
                    </div>
                    <span
                      className={`font-mono font-bold ${
                        (Number(defaultPrice) || 0) - effectiveModalPartsCost >= 0
                          ? "text-emerald-300"
                          : "text-rose-400"
                      }`}
                    >
                      Profit: {currency}{" "}
                      {((Number(defaultPrice) || 0) - effectiveModalPartsCost).toLocaleString()}
                    </span>
                  </div>
                ) : effectiveModalPartsCost > 0 ? (
                  <div className="px-3 py-2 rounded-lg bg-amber-500/[0.07] border border-amber-500/20 flex items-center justify-between text-[11px]">
                    <span className="text-zinc-300">
                      Manual parts COGS deducted in P&amp;L, Trial Balance &amp; Profit reports
                    </span>
                    <span
                      className={`font-mono font-bold ${
                        (Number(defaultPrice) || 0) - effectiveModalPartsCost >= 0
                          ? "text-emerald-300"
                          : "text-rose-400"
                      }`}
                    >
                      Profit: {currency}{" "}
                      {((Number(defaultPrice) || 0) - effectiveModalPartsCost).toLocaleString()}
                    </span>
                  </div>
                ) : null}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">
                    Estimated Duration (mins, optional)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={estimatedDurationMinutes}
                    onChange={(e) => setEstimatedDurationMinutes(e.target.value)}
                    placeholder="30"
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Branch Availability</label>
                  <select
                    value={branchScope}
                    onChange={(e) => setBranchScope(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white"
                  >
                    <option value="ALL">All Branches</option>
                    {branches.map((b) => (
                      <option key={b.branchId} value={b.branchId}>
                        {b.name}
                      </option>
                    ))}
                    {branches.length === 0 && activeBranchId && activeBranchId !== "ALL" && (
                      <option value={activeBranchId}>{activeBranchName}</option>
                    )}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">
                  Description (Optional)
                </label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Short description shown to cashiers..."
                  className="w-full px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="p-3 rounded-xl bg-black/40 border border-white/10 flex items-center justify-between cursor-pointer">
                  <div>
                    <div className="font-semibold text-white">Apply Tax / SST</div>
                    <div className="text-[10px] text-zinc-400">Include in taxable total</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={taxable}
                    onChange={(e) => setTaxable(e.target.checked)}
                    className="w-4 h-4 accent-orange-500"
                  />
                </label>

                <label className="p-3 rounded-xl bg-black/40 border border-white/10 flex items-center justify-between cursor-pointer">
                  <div>
                    <div className="font-semibold text-white">Active on POS</div>
                    <div className="text-[10px] text-zinc-400">Show in Services tab</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={active}
                    onChange={(e) => setActive(e.target.checked)}
                    className="w-4 h-4 accent-emerald-500"
                  />
                </label>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-white/10 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                className="px-4 py-2 rounded-xl bg-white/5 text-xs text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{saving ? "Saving..." : editingService ? "Save Changes" : "Create Service"}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
