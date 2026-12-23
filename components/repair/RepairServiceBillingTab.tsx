"use client";

/**
 * components/repair/RepairServiceBillingTab.tsx
 *
 * Live showcase of ALL Repair Billing and Custom/Catalogue Service Billing
 * inside the Repair Workspace, sourced directly from Firestore `sales`.
 * Strictly zero mock data — shows only real completed/returned bills that
 * include linked repair jobs or service/custom-service lines, with full
 * part cost breakdown and receipt reprinting.
 */

import React, { useEffect, useMemo, useState } from "react";
import {
  Receipt,
  Search,
  Wrench,
  Printer,
  Eye,
  X,
  TrendingUp,
  Package,
  Sparkles,
} from "lucide-react";
import { subscribeToSalesByShop } from "@/lib/services/salesService";
import { classifyRepairOrServiceSale } from "@/lib/repair/repairHelpers";
import type { SaleRecord } from "@/lib/types/sale";
import ReceiptModal from "@/app/shop/dashboard/ReceiptModal";

interface RepairServiceBillingTabProps {
  shopId: string;
  shopName: string;
  branchId: string;
  branchName: string;
  currency: string;
}

type BillingFilter = "all" | "repair_jobs" | "custom_services" | "catalogue_services";

export default function RepairServiceBillingTab({
  shopId,
  shopName,
  branchId,
  branchName,
  currency,
}: RepairServiceBillingTabProps) {
  const [allSales, setAllSales] = useState<SaleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<BillingFilter>("all");
  const [inspectSale, setInspectSale] = useState<SaleRecord | null>(null);
  const [reprintSale, setReprintSale] = useState<SaleRecord | null>(null);

  useEffect(() => {
    if (!shopId) return;
    setLoading(true);
    const unsub = subscribeToSalesByShop(
      shopId,
      (list) => {
        setAllSales(list);
        setLoading(false);
      },
      () => setLoading(false),
      branchId
    );
    return () => unsub();
  }, [shopId, branchId]);

  const fmt = (val: number) =>
    `${currency} ${(Number(val) || 0).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  // Filter strictly to Repair & Service bills from live Firestore sales
  const repairAndServiceBills = useMemo(() => {
    return allSales
      .map((sale) => ({ sale, meta: classifyRepairOrServiceSale(sale) }))
      .filter((entry) => entry.meta.isRepairOrService);
  }, [allSales]);

  const counts = useMemo(() => {
    let repairJobs = 0;
    let customServices = 0;
    let catalogueServices = 0;
    let repairRevenue = 0;
    let serviceOnlyRevenue = 0;
    let totalPartsCost = 0;
    let totalGross = 0;

    for (const { sale, meta } of repairAndServiceBills) {
      if (sale.status === "voided") continue;
      const netGrand = Math.max(0, (sale.grandTotal || 0) - (sale.totalRefunded || 0));
      totalGross += netGrand;
      totalPartsCost += meta.partsCost;

      if (meta.hasRepairJob) {
        repairJobs += 1;
        repairRevenue += netGrand;
      } else {
        serviceOnlyRevenue += netGrand;
      }
      if (meta.hasCustomService) customServices += 1;
      if (meta.hasCatalogueService) catalogueServices += 1;
    }

    return {
      all: repairAndServiceBills.length,
      repairJobs,
      customServices,
      catalogueServices,
      repairRevenue,
      serviceOnlyRevenue,
      totalPartsCost,
      totalGross,
    };
  }, [repairAndServiceBills]);

  const filteredBills = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return repairAndServiceBills.filter(({ sale, meta }) => {
      if (filter === "repair_jobs" && !meta.hasRepairJob) return false;
      if (filter === "custom_services" && !meta.hasCustomService) return false;
      if (filter === "catalogue_services" && !meta.hasCatalogueService) return false;

      if (!q) return true;
      return (
        sale.invoiceNumber.toLowerCase().includes(q) ||
        (sale.customer?.name && sale.customer.name.toLowerCase().includes(q)) ||
        (sale.customer?.phone && sale.customer.phone.toLowerCase().includes(q)) ||
        (sale.linkedRepairJobs || []).some((j) => j.jobNumber.toLowerCase().includes(q)) ||
        sale.items.some(
          (it) =>
            it.name.toLowerCase().includes(q) ||
            (it.repairJobNumber && it.repairJobNumber.toLowerCase().includes(q))
        )
      );
    });
  }, [repairAndServiceBills, filter, searchQuery]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-[#07080d]/60">
      {/* Live Financial Summary Strip */}
      <div className="px-5 py-3.5 border-b border-white/[0.07] bg-[#0a0b12]/80 grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="p-3 rounded-xl bg-white/[0.025] border border-white/[0.07]">
          <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
            <Receipt className="w-3.5 h-3.5 text-orange-400" />
            <span>Total Service & Repair Bills</span>
          </div>
          <div className="text-lg font-black font-mono text-white mt-1">{counts.all}</div>
          <div className="text-[10px] text-zinc-500">
            {counts.repairJobs} repair · {counts.customServices} custom svc
          </div>
        </div>

        <div className="p-3 rounded-xl bg-white/[0.025] border border-white/[0.07]">
          <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
            <Wrench className="w-3.5 h-3.5 text-amber-400" />
            <span>Repair Job Billing</span>
          </div>
          <div className="text-lg font-black font-mono text-amber-300 mt-1 truncate">
            {fmt(counts.repairRevenue)}
          </div>
          <div className="text-[10px] text-zinc-500">Linked repair job checkouts</div>
        </div>

        <div className="p-3 rounded-xl bg-white/[0.025] border border-white/[0.07]">
          <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
            <span>Custom & Walk-in Service Billing</span>
          </div>
          <div className="text-lg font-black font-mono text-indigo-300 mt-1 truncate">
            {fmt(counts.serviceOnlyRevenue)}
          </div>
          <div className="text-[10px] text-zinc-500">Direct POS service & custom bills</div>
        </div>

        <div className="p-3 rounded-xl bg-white/[0.025] border border-white/[0.07]">
          <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
            <span>Net After Parts Cost</span>
          </div>
          <div className="text-lg font-black font-mono text-emerald-300 mt-1 truncate">
            {fmt(Math.max(0, counts.totalGross - counts.totalPartsCost))}
          </div>
          <div className="text-[10px] font-mono text-zinc-500 truncate">
            Parts Cost: {fmt(counts.totalPartsCost)}
          </div>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="px-5 py-3 border-b border-white/[0.07] bg-[#0b0c14]/70 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search invoice #, RP job #, customer, service or part..."
            className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-black/50 border border-white/10 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500/50"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {[
            { id: "all" as const, label: `All (${counts.all})` },
            { id: "repair_jobs" as const, label: `Repair Jobs (${counts.repairJobs})` },
            { id: "custom_services" as const, label: `Custom Services (${counts.customServices})` },
            {
              id: "catalogue_services" as const,
              label: `Catalogue Services (${counts.catalogueServices})`,
            },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-all ${
                filter === tab.id
                  ? "bg-orange-500 text-zinc-950 font-bold"
                  : "bg-white/[0.04] text-zinc-400 hover:text-white"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Billing Records Table */}
      <div className="flex-1 overflow-y-auto p-5">
        {loading ? (
          <div className="py-16 text-center text-xs text-zinc-500">
            Loading repair and service billing history...
          </div>
        ) : filteredBills.length === 0 ? (
          <div className="py-16 text-center max-w-md mx-auto space-y-2.5">
            <div className="w-12 h-12 rounded-2xl bg-white/[0.03] border border-white/[0.07] flex items-center justify-center mx-auto text-zinc-500">
              <Receipt className="w-6 h-6" />
            </div>
            <div className="text-sm font-bold text-zinc-200">No Repair or Service Bills Yet</div>
            <p className="text-xs text-zinc-500">
              Completed bills containing Repair Jobs, Service Catalogue items, or Custom Services
              will appear here automatically in real time.
            </p>
          </div>
        ) : (
          <div className="rounded-2xl border border-white/[0.08] bg-[#0c0d16]/70 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-black/40 text-[10px] uppercase tracking-wider text-zinc-400 border-b border-white/[0.07]">
                  <th className="py-3 px-4">Invoice & Date</th>
                  <th className="py-3 px-3">Customer</th>
                  <th className="py-3 px-3">Type & Repair Job</th>
                  <th className="py-3 px-3">Services & Parts Billed</th>
                  <th className="py-3 px-3 text-right">Parts Cost</th>
                  <th className="py-3 px-3 text-right">Total Billed</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filteredBills.map(({ sale, meta }) => (
                  <tr
                    key={sale.saleId}
                    className="hover:bg-white/[0.025] transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="font-mono font-bold text-white">{sale.invoiceNumber}</div>
                      <div className="text-[10px] text-zinc-400">
                        {new Date(sale.createdAt).toLocaleString("en-US", {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </div>
                    </td>

                    <td className="py-3 px-3">
                      <div className="font-semibold text-zinc-200">
                        {sale.customer?.name || "Walk-in Guest"}
                      </div>
                      {sale.customer?.phone && (
                        <div className="text-[10px] font-mono text-zinc-500">
                          {sale.customer.phone}
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-3">
                      <div className="flex items-center gap-1 flex-wrap">
                        {meta.hasRepairJob && (
                          <span className="text-[9.5px] font-bold uppercase px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                            Repair
                          </span>
                        )}
                        {meta.hasCustomService && (
                          <span className="text-[9.5px] font-bold uppercase px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-300 border border-orange-500/30">
                            Custom Service
                          </span>
                        )}
                        {meta.hasCatalogueService && !meta.hasCustomService && (
                          <span className="text-[9.5px] font-bold uppercase px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                            Service
                          </span>
                        )}
                      </div>
                      {sale.linkedRepairJobs && sale.linkedRepairJobs.length > 0 && (
                        <div className="text-[10px] font-mono text-orange-300 mt-0.5">
                          {sale.linkedRepairJobs.map((j) => j.jobNumber).join(", ")}
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-3 max-w-xs">
                      <div className="text-zinc-200 truncate">
                        {sale.items.map((it) => `${it.quantity}× ${it.name}`).join(", ")}
                      </div>
                      <div className="text-[10px] text-zinc-500 capitalize">
                        {sale.paymentMethod}
                        {sale.advancePaidAmount
                          ? ` · Adv ${fmt(sale.advancePaidAmount)}`
                          : ""}
                      </div>
                    </td>

                    <td className="py-3 px-3 text-right font-mono text-zinc-400">
                      {meta.partsCost > 0 ? fmt(meta.partsCost) : "—"}
                    </td>

                    <td className="py-3 px-3 text-right font-mono">
                      <div className="font-black text-emerald-300">{fmt(sale.grandTotal)}</div>
                      {sale.status !== "completed" && (
                        <div className="text-[9.5px] uppercase text-rose-400 font-bold">
                          {sale.status.replace(/_/g, " ")}
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setInspectSale(sale)}
                          className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Details</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setReprintSale(sale)}
                          className="p-1.5 rounded-lg bg-white/[0.06] hover:bg-orange-500/20 text-zinc-300 hover:text-orange-300 cursor-pointer"
                          title="Reprint Receipt"
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Bill Inspector Modal */}
      {inspectSale && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setInspectSale(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-2xl bg-[#10121a] border border-white/10 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
          >
            <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-white font-mono">
                  {inspectSale.invoiceNumber}
                </h3>
                <p className="text-[11px] text-zinc-400">
                  {inspectSale.customer?.name || "Walk-in Guest"} ·{" "}
                  {new Date(inspectSale.createdAt).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectSale(null)}
                className="p-1.5 rounded-lg bg-white/5 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-3 text-xs">
              {inspectSale.linkedRepairJobs && inspectSale.linkedRepairJobs.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {inspectSale.linkedRepairJobs.map((rj) => (
                    <span
                      key={rj.jobId}
                      className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 font-mono text-[11px] font-bold"
                    >
                      {rj.jobNumber} · {rj.deviceLabel}
                    </span>
                  ))}
                </div>
              )}

              <div className="rounded-xl border border-white/[0.08] overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="bg-black/40 text-[10px] uppercase text-zinc-400 border-b border-white/[0.07]">
                      <th className="py-2 px-3">Line Item</th>
                      <th className="py-2 px-2 text-center">Qty</th>
                      <th className="py-2 px-2 text-right">Cost</th>
                      <th className="py-2 px-3 text-right">Billed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {inspectSale.items.map((it, idx) => {
                      const isSvc = it.lineType === "service" || (it.productId || "").startsWith("svc_");
                      return (
                        <tr key={`${it.productId}-${idx}`}>
                          <td className="py-2 px-3">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`text-[9px] font-bold uppercase px-1.5 py-0.2 rounded border ${
                                  isSvc
                                    ? "bg-orange-500/15 text-orange-300 border-orange-500/30"
                                    : "bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
                                }`}
                              >
                                {isSvc ? "Service" : "Part/Prod"}
                              </span>
                              <span className="font-semibold text-white">{it.name}</span>
                            </div>
                          </td>
                          <td className="py-2 px-2 text-center font-mono text-zinc-300">
                            {it.quantity}
                          </td>
                          <td className="py-2 px-2 text-right font-mono text-zinc-400">
                            {!isSvc && it.costPrice ? fmt(it.costPrice * it.quantity) : "—"}
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-white">
                            {fmt(it.subtotal)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="p-3 rounded-xl bg-black/40 border border-white/[0.07] space-y-1">
                <div className="flex justify-between text-zinc-400">
                  <span>Subtotal</span>
                  <span className="font-mono">{fmt(inspectSale.subtotal)}</span>
                </div>
                {inspectSale.discountAmount > 0 && (
                  <div className="flex justify-between text-emerald-400">
                    <span>Discount</span>
                    <span className="font-mono">-{fmt(inspectSale.discountAmount)}</span>
                  </div>
                )}
                {inspectSale.taxAmount > 0 && (
                  <div className="flex justify-between text-zinc-400">
                    <span>Tax</span>
                    <span className="font-mono">{fmt(inspectSale.taxAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-white pt-1.5 border-t border-white/10 text-sm">
                  <span>Grand Total</span>
                  <span className="font-mono">{fmt(inspectSale.grandTotal)}</span>
                </div>
                {inspectSale.advancePaidAmount ? (
                  <>
                    <div className="flex justify-between text-emerald-400">
                      <span>Advance Paid</span>
                      <span className="font-mono">-{fmt(inspectSale.advancePaidAmount)}</span>
                    </div>
                    <div className="flex justify-between font-bold text-orange-300">
                      <span>Balance Collected</span>
                      <span className="font-mono">
                        {fmt(
                          inspectSale.balanceCollected ??
                            Math.max(0, inspectSale.grandTotal - inspectSale.advancePaidAmount)
                        )}
                      </span>
                    </div>
                  </>
                ) : null}
              </div>
            </div>

            <div className="px-4 py-2.5 border-t border-white/10 flex items-center justify-end gap-2 bg-white/[0.01]">
              <button
                type="button"
                onClick={() => {
                  const target = inspectSale;
                  setInspectSale(null);
                  setReprintSale(target);
                }}
                className="h-7 px-3 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-[11.5px] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Reprint Receipt</span>
              </button>
              <button
                type="button"
                onClick={() => setInspectSale(null)}
                className="h-7 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-zinc-200 text-[11.5px] font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reprint Receipt Modal */}
      {reprintSale && (
        <ReceiptModal
          isOpen={true}
          onClose={() => setReprintSale(null)}
          persistedSale={reprintSale}
          shopName={shopName}
          shopId={shopId}
          branchName={branchName}
        />
      )}
    </div>
  );
}
