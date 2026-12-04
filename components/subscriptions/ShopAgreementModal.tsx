"use client";

/**
 * components/subscriptions/ShopAgreementModal.tsx
 *
 * Official Skyfox POS <-> Shop SaaS Service & Subscription Agreement Generator.
 * - Auto-populates all shop identity, owner contact, plan pricing, Founding Customer rate,
 *   storage/branch/user quotas, and enabled POS modules directly from the shop's live record.
 * - Allows Root Admin to customize optional metadata (Client NIC/BRN, Provider info,
 *   Effective Date, Notice Period, and Additional Clauses) before printing or saving as PDF.
 * - Prints via an isolated clean A4 iframe so output is razor-sharp with zero dark-theme artifacts.
 */

import React, { useMemo, useState } from "react";
import {
  X,
  Printer,
  FileText,
  SlidersHorizontal,
  CheckCircle2,
  Building2,
  ShieldCheck,
  Crown,
} from "lucide-react";
import { Shop } from "@/lib/types/shop";
import {
  ShopSubscription,
  SubscriptionPlan,
  SUBSCRIPTION_FEATURE_CATALOG,
} from "@/lib/types/subscription";

interface ShopAgreementModalProps {
  shop: Shop;
  sub: ShopSubscription;
  plan?: SubscriptionPlan;
  onClose: () => void;
}

function formatLimit(value: number, unit: string): string {
  if (value === -1) return "Unlimited";
  if (unit === "MB" && value >= 1024 && value % 1024 === 0) {
    return `${value / 1024} GB (${value.toLocaleString()} MB)`;
  }
  return `${value.toLocaleString()} ${unit}`;
}

export function ShopAgreementModal({
  shop,
  sub,
  plan,
  onClose,
}: ShopAgreementModalProps) {
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const agreementRef = useMemo(() => {
    const ymd = todayIso.replace(/-/g, "");
    return `AGR-${shop.shopId}-${ymd}`;
  }, [shop.shopId, todayIso]);

  const [showOptions, setShowOptions] = useState(false);
  const [providerName, setProviderName] = useState("Skyfox POS Technologies");
  const [providerAddress, setProviderAddress] = useState("Colombo, Sri Lanka");
  const [providerContact, setProviderContact] = useState("support@skyfoxpos.com");
  const [providerRepresentative, setProviderRepresentative] = useState("Root Administration");

  const [effectiveDate, setEffectiveDate] = useState(todayIso);
  const [clientRegNo, setClientRegNo] = useState("");
  const [noticePeriodDays, setNoticePeriodDays] = useState("30");
  const [setupFee, setSetupFee] = useState("0");
  const [customClauses, setCustomClauses] = useState("");

  const enabledFeatures = useMemo(
    () =>
      SUBSCRIPTION_FEATURE_CATALOG.filter(
        (f) => f.alwaysEnabled || sub.effectiveFeatures?.[f.key] !== false
      ),
    [sub.effectiveFeatures]
  );

  const disabledFeatures = useMemo(
    () =>
      SUBSCRIPTION_FEATURE_CATALOG.filter(
        (f) => !f.alwaysEnabled && sub.effectiveFeatures?.[f.key] === false
      ),
    [sub.effectiveFeatures]
  );

  const billingUnitLabel = sub.billingCycle === "annual" ? "year" : "month";
  const standardRate =
    sub.billingCycle === "annual"
      ? plan?.annualPrice ?? sub.standardPrice
      : plan?.monthlyPrice ?? sub.standardPrice;

  const formattedEffectiveDate = useMemo(() => {
    try {
      return new Date(`${effectiveDate}T00:00:00`).toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "long",
        year: "numeric",
      });
    } catch {
      return effectiveDate;
    }
  }, [effectiveDate]);

  const formattedNextDue = useMemo(() => {
    try {
      return new Date(sub.currentPeriodEnd).toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "long",
        year: "numeric",
      });
    } catch {
      return "—";
    }
  }, [sub.currentPeriodEnd]);

  const handlePrintAgreement = () => {
    const sourceEl = document.getElementById("skyfox-shop-agreement-document");
    if (!sourceEl) {
      window.print();
      return;
    }

    const existing = document.getElementById("skyfox-agreement-print-iframe");
    if (existing?.parentNode) existing.parentNode.removeChild(existing);

    const headStyles = Array.from(
      document.querySelectorAll('link[rel="stylesheet"], style')
    )
      .filter((node) => {
        if (node.tagName === "STYLE") {
          const css = node.textContent || "";
          if (/visibility\s*:\s*hidden/i.test(css)) return false;
        }
        return true;
      })
      .map((n) => n.outerHTML)
      .join("\n");

    const iframe = document.createElement("iframe");
    iframe.id = "skyfox-agreement-print-iframe";
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.position = "fixed";
    iframe.style.left = "-9999px";
    iframe.style.top = "0";
    iframe.style.width = "210mm";
    iframe.style.height = "1200px";
    iframe.style.border = "0";
    iframe.style.pointerEvents = "none";
    document.body.appendChild(iframe);

    const printWin = iframe.contentWindow;
    const doc = printWin?.document;
    if (!printWin || !doc) {
      iframe.parentNode?.removeChild(iframe);
      window.print();
      return;
    }

    const clone = sourceEl.cloneNode(true) as HTMLElement;
    clone.id = "agreement-print-root";

    doc.open();
    doc.write(`<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${agreementRef} - ${shop.shopName.replace(/[<>&"]/g, "")}</title>
    ${headStyles}
    <style>
      @page {
        size: A4 portrait;
        margin: 14mm 15mm;
      }
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
        color: #111827 !important;
        font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
        visibility: visible !important;
      }
      #agreement-print-root {
        width: 100% !important;
        max-width: 100% !important;
        margin: 0 !important;
        padding: 0 !important;
        border: none !important;
        border-radius: 0 !important;
        box-shadow: none !important;
        background: #ffffff !important;
        color: #111827 !important;
        visibility: visible !important;
      }
      #agreement-print-root * {
        visibility: visible !important;
      }
      .avoid-break {
        break-inside: avoid;
        page-break-inside: avoid;
      }
    </style>
  </head>
  <body>
    ${clone.outerHTML}
  </body>
</html>`);
    doc.close();

    const cleanup = () => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    };
    printWin.addEventListener("afterprint", cleanup, { once: true });

    let fired = false;
    const runPrint = () => {
      if (fired) return;
      fired = true;
      try {
        printWin.focus();
        printWin.print();
      } catch {
        cleanup();
        window.print();
      }
    };

    const pendingLinks = Array.from(
      doc.querySelectorAll('link[rel="stylesheet"]')
    ).filter((l) => !(l as HTMLLinkElement).sheet);

    if (pendingLinks.length === 0) {
      setTimeout(runPrint, 120);
    } else {
      let rem = pendingLinks.length;
      const done = () => {
        rem -= 1;
        if (rem <= 0) setTimeout(runPrint, 100);
      };
      pendingLinks.forEach((l) => {
        l.addEventListener("load", done, { once: true });
        l.addEventListener("error", done, { once: true });
      });
      setTimeout(runPrint, 700);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl rounded-2xl bg-[#11131a] border border-white/15 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Action Bar */}
        <div className="px-5 py-3.5 border-b border-white/10 bg-[#161822] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-white truncate">
                  POS Service & Subscription Agreement
                </h3>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-white/[0.08] text-orange-300 font-semibold shrink-0">
                  {agreementRef}
                </span>
              </div>
              <p className="text-[11px] text-zinc-400 truncate">
                {shop.shopName} ({shop.shopId}) · {sub.planName} ({sub.currency}{" "}
                {sub.effectiveBillingAmount.toLocaleString()}/{billingUnitLabel})
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowOptions((prev) => !prev)}
              className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all ${
                showOptions
                  ? "bg-orange-500/20 border-orange-500/40 text-orange-200"
                  : "bg-white/[0.06] hover:bg-white/[0.1] border-white/10 text-zinc-200"
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Customize Details</span>
            </button>

            <button
              type="button"
              onClick={handlePrintAgreement}
              className="px-3.5 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow-lg shadow-orange-500/20"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print / Save PDF</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Collapsible Customization Drawer */}
        {showOptions && (
          <div className="px-5 py-4 bg-black/50 border-b border-white/10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs shrink-0">
            <div>
              <label className="block text-[10px] text-zinc-400 mb-1">
                POS Provider Legal Name
              </label>
              <input
                type="text"
                value={providerName}
                onChange={(e) => setProviderName(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/[0.05] border border-white/10 text-white"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-400 mb-1">
                Provider Signatory Name
              </label>
              <input
                type="text"
                value={providerRepresentative}
                onChange={(e) => setProviderRepresentative(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/[0.05] border border-white/10 text-white"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-400 mb-1">
                Provider Contact / Email
              </label>
              <input
                type="text"
                value={providerContact}
                onChange={(e) => setProviderContact(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/[0.05] border border-white/10 text-white"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-400 mb-1">
                Provider Address
              </label>
              <input
                type="text"
                value={providerAddress}
                onChange={(e) => setProviderAddress(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/[0.05] border border-white/10 text-white"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-400 mb-1">
                Effective Date
              </label>
              <input
                type="date"
                value={effectiveDate}
                onChange={(e) => setEffectiveDate(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/[0.05] border border-white/10 text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-400 mb-1">
                Client BRN / Owner NIC (Optional)
              </label>
              <input
                type="text"
                value={clientRegNo}
                onChange={(e) => setClientRegNo(e.target.value)}
                placeholder="e.g. BRN-12345 / NIC"
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/[0.05] border border-white/10 text-white"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-400 mb-1">
                One-Time Setup Fee ({sub.currency})
              </label>
              <input
                type="number"
                min={0}
                value={setupFee}
                onChange={(e) => setSetupFee(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/[0.05] border border-white/10 text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-400 mb-1">
                Termination Notice (Days)
              </label>
              <input
                type="number"
                min={0}
                value={noticePeriodDays}
                onChange={(e) => setNoticePeriodDays(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/[0.05] border border-white/10 text-white font-mono"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-4">
              <label className="block text-[10px] text-zinc-400 mb-1">
                Additional Custom Terms / Special Notes (Optional)
              </label>
              <textarea
                rows={2}
                value={customClauses}
                onChange={(e) => setCustomClauses(e.target.value)}
                placeholder="Add any custom hardware support, onboarding training, or special billing clauses..."
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/[0.05] border border-white/10 text-white"
              />
            </div>
          </div>
        )}

        {/* Scrollable Formal A4 White Agreement Preview */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-7 bg-[#090a0f]">
          <div
            id="skyfox-shop-agreement-document"
            className="mx-auto max-w-[780px] bg-white text-zinc-900 rounded-xl shadow-2xl p-7 sm:p-10 space-y-6 text-[12px] leading-relaxed"
          >
            {/* Document Letterhead */}
            <div className="border-b-2 border-zinc-900 pb-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div>
                <div className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-500">
                  <ShieldCheck className="w-3.5 h-3.5 text-zinc-900" />
                  Official SaaS & POS Subscription Contract
                </div>
                <h1 className="text-xl font-black tracking-tight text-zinc-950 mt-1 uppercase">
                  POS Software Service Agreement
                </h1>
                <p className="text-xs text-zinc-600 mt-0.5">
                  Between <strong>{providerName}</strong> and{" "}
                  <strong>{shop.shopName}</strong> ({shop.shopId})
                </p>
              </div>
              <div className="text-left sm:text-right text-[11px] font-mono space-y-0.5 shrink-0">
                <div className="font-bold text-zinc-950">{agreementRef}</div>
                <div className="text-zinc-600">Effective: {formattedEffectiveDate}</div>
                <div className="text-zinc-600 uppercase">
                  Status: {sub.status.replace("_", " ")}
                </div>
              </div>
            </div>

            {/* 1. Contracting Parties */}
            <section className="space-y-2.5 avoid-break">
              <h2 className="text-xs font-black uppercase tracking-wider text-zinc-950 border-b border-zinc-200 pb-1">
                1. Contracting Parties
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-3.5 rounded-lg bg-zinc-50 border border-zinc-200 space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                    Service Provider (POS Platform)
                  </div>
                  <div className="text-sm font-bold text-zinc-950">{providerName}</div>
                  <div className="text-zinc-700">Representative: {providerRepresentative}</div>
                  <div className="text-zinc-700">Location: {providerAddress}</div>
                  <div className="text-zinc-700">Contact: {providerContact}</div>
                </div>

                <div className="p-3.5 rounded-lg bg-zinc-50 border border-zinc-200 space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 flex items-center justify-between">
                    <span>Client / Subscribing Shop</span>
                    <span className="font-mono text-zinc-900 font-bold">{shop.shopId}</span>
                  </div>
                  <div className="text-sm font-bold text-zinc-950">{shop.shopName}</div>
                  <div className="text-zinc-700">
                    Proprietor / Owner: <strong>{shop.ownerName}</strong>
                  </div>
                  <div className="text-zinc-700">
                    Phone: {shop.phone || "—"}
                    {shop.email ? ` · ${shop.email}` : ""}
                  </div>
                  <div className="text-zinc-700">
                    Address: {shop.address || "Registered Business Premises"}
                  </div>
                  {clientRegNo.trim() && (
                    <div className="text-zinc-700">
                      BRN / NIC: <span className="font-mono">{clientRegNo.trim()}</span>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* 2. Subscription Plan, Pricing & Billing Schedule */}
            <section className="space-y-2.5 avoid-break">
              <h2 className="text-xs font-black uppercase tracking-wider text-zinc-950 border-b border-zinc-200 pb-1">
                2. Subscription Plan, Pricing & Payment Schedule
              </h2>
              <div className="overflow-hidden rounded-lg border border-zinc-200">
                <table className="w-full text-left border-collapse text-[11.5px]">
                  <tbody className="divide-y divide-zinc-200">
                    <tr>
                      <td className="px-3.5 py-2 bg-zinc-50 font-semibold text-zinc-600 w-44">
                        Subscribed Plan
                      </td>
                      <td className="px-3.5 py-2 font-bold text-zinc-950">
                        {sub.planName}
                        {sub.isFoundingCustomer && (
                          <span className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold">
                            <Crown className="w-3 h-3" />
                            Founding Customer Lifetime Rate
                          </span>
                        )}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3.5 py-2 bg-zinc-50 font-semibold text-zinc-600">
                        Billing Cycle & Fee
                      </td>
                      <td className="px-3.5 py-2 font-mono">
                        <strong className="text-zinc-950 text-xs">
                          {sub.currency} {sub.effectiveBillingAmount.toLocaleString()} /{" "}
                          {billingUnitLabel}
                        </strong>
                        {standardRate > sub.effectiveBillingAmount && (
                          <span className="ml-2 text-zinc-500 line-through">
                            {sub.currency} {standardRate.toLocaleString()}/{billingUnitLabel}
                          </span>
                        )}
                        <span className="ml-2 text-zinc-600 capitalize">
                          ({sub.billingCycle} billing)
                        </span>
                      </td>
                    </tr>
                    {Number(setupFee) > 0 && (
                      <tr>
                        <td className="px-3.5 py-2 bg-zinc-50 font-semibold text-zinc-600">
                          One-Time Onboarding / Setup
                        </td>
                        <td className="px-3.5 py-2 font-mono font-bold text-zinc-950">
                          {sub.currency} {Number(setupFee).toLocaleString()}
                        </td>
                      </tr>
                    )}
                    <tr>
                      <td className="px-3.5 py-2 bg-zinc-50 font-semibold text-zinc-600">
                        Next Billing Due Date
                      </td>
                      <td className="px-3.5 py-2 font-semibold text-zinc-900">
                        {formattedNextDue}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3.5 py-2 bg-zinc-50 font-semibold text-zinc-600">
                        Grace Period Policy
                      </td>
                      <td className="px-3.5 py-2 text-zinc-800">
                        <strong>{sub.gracePeriodDays ?? 7} calendar days</strong> following the
                        due date before automated terminal suspension.
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>

            {/* 3. Resource Quotas & Service Allocations */}
            <section className="space-y-2.5 avoid-break">
              <h2 className="text-xs font-black uppercase tracking-wider text-zinc-950 border-b border-zinc-200 pb-1">
                3. Allocated System Quotas & Resource Limits
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-lg bg-zinc-50 border border-zinc-200">
                  <div className="text-[10px] font-bold uppercase text-zinc-500">
                    Cloud Storage
                  </div>
                  <div className="text-xs font-black font-mono text-zinc-950 mt-0.5">
                    {formatLimit(sub.limits.maxStorageMB, "MB")}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-zinc-50 border border-zinc-200">
                  <div className="text-[10px] font-bold uppercase text-zinc-500">
                    Branch Limit
                  </div>
                  <div className="text-xs font-black font-mono text-zinc-950 mt-0.5">
                    {formatLimit(sub.limits.maxBranches, "Branches")}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-zinc-50 border border-zinc-200">
                  <div className="text-[10px] font-bold uppercase text-zinc-500">
                    Staff User Accounts
                  </div>
                  <div className="text-xs font-black font-mono text-zinc-950 mt-0.5">
                    {formatLimit(sub.limits.maxUsers, "Users")}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-zinc-50 border border-zinc-200">
                  <div className="text-[10px] font-bold uppercase text-zinc-500">
                    Tenant Isolation
                  </div>
                  <div className="text-xs font-black font-mono text-zinc-950 mt-0.5">
                    Dedicated ({shop.shopId})
                  </div>
                </div>
              </div>
            </section>

            {/* 4. Included POS Software Modules & Capabilities */}
            <section className="space-y-2.5 avoid-break">
              <h2 className="text-xs font-black uppercase tracking-wider text-zinc-950 border-b border-zinc-200 pb-1 flex items-center justify-between">
                <span>4. Licensed POS Modules & Feature Entitlements</span>
                <span className="font-mono text-[10px] text-zinc-600 font-semibold">
                  {enabledFeatures.length} of {SUBSCRIPTION_FEATURE_CATALOG.length} Enabled
                </span>
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 text-[11px]">
                {enabledFeatures.map((feat) => (
                  <div key={feat.key} className="flex items-center gap-1.5 text-zinc-800">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                    <span className="font-medium">{feat.label}</span>
                  </div>
                ))}
              </div>
              {disabledFeatures.length > 0 && (
                <p className="text-[10.5px] text-zinc-500 pt-1">
                  <strong>Excluded from current tier:</strong>{" "}
                  {disabledFeatures.map((f) => f.label).join(", ")} (available upon plan upgrade).
                </p>
              )}
            </section>

            {/* 5. Terms & Conditions */}
            <section className="space-y-2 avoid-break">
              <h2 className="text-xs font-black uppercase tracking-wider text-zinc-950 border-b border-zinc-200 pb-1">
                5. Terms, Data Ownership & Service Conditions
              </h2>
              <ol className="list-decimal pl-5 space-y-1.5 text-[11.5px] text-zinc-800">
                <li>
                  <strong>License Grant & Scope:</strong> {providerName} grants {shop.shopName}{" "}
                  a non-exclusive, non-transferable license to access and operate the Skyfox POS
                  cloud application for retail point-of-sale, inventory, repair, and accounting
                  operations within the limits stated in Sections 2–4.
                </li>
                <li>
                  <strong>Multi-Tenant Data Isolation & Ownership:</strong> All business records
                  (sales, invoices, inventory, customer profiles, repair tickets, and financial
                  ledgers) remain strictly isolated under tenant identifier{" "}
                  <strong className="font-mono">{shop.shopId}</strong> and remain the exclusive
                  property of {shop.shopName}.
                </li>
                <li>
                  <strong>Payments, Grace Period & Suspension:</strong> Recurring subscription fees
                  are due on or before each billing renewal date. If payment is not received within
                  the {sub.gracePeriodDays ?? 7}-day grace period, POS terminal access may be
                  temporarily suspended with a real-time administrative notice until the overdue
                  balance is settled, upon which service is immediately restored with all shop data
                  preserved.
                </li>
                <li>
                  <strong>Founding Customer & Plan Modifications:</strong> Where Founding Customer
                  pricing is enabled, the locked subscription rate applies continuously while the
                  account remains active in good standing. Quota upgrades or feature additions may
                  be enabled by mutual agreement without service interruption.
                </li>
                <li>
                  <strong>Client Responsibilities:</strong> The Client is responsible for local
                  internet connectivity, thermal printer/barcode scanner hardware, staff credential
                  security, and compliance with applicable local tax (SST/VAT) regulations.
                </li>
                <li>
                  <strong>Confidentiality & Termination:</strong> Either party may terminate this
                  Agreement by providing{" "}
                  <strong>{Number(noticePeriodDays) || 30} days</strong> written notice. Upon
                  termination and settlement of outstanding dues, {providerName} will facilitate
                  reasonable export of the Client&apos;s transactional data.
                </li>
                {customClauses.trim() && (
                  <li>
                    <strong>Special Conditions:</strong> {customClauses.trim()}
                  </li>
                )}
              </ol>
            </section>

            {/* 6. Dual Signature Block */}
            <section className="pt-4 border-t border-zinc-300 avoid-break">
              <p className="text-[11px] text-zinc-600 mb-6">
                IN WITNESS WHEREOF, both parties acknowledge and agree to the terms, subscription
                pricing, quotas, and module entitlements set forth in this Agreement as of{" "}
                <strong>{formattedEffectiveDate}</strong>.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-8 pt-2">
                <div className="space-y-2">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                    For & On Behalf of Service Provider
                  </div>
                  <div className="h-14 border-b border-dashed border-zinc-400" />
                  <div className="text-xs font-bold text-zinc-950">{providerName}</div>
                  <div className="text-[11px] text-zinc-600">
                    Authorized Signatory: {providerRepresentative}
                  </div>
                  <div className="text-[11px] text-zinc-500">Date: ______________________</div>
                </div>

                <div className="space-y-2">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                    <Building2 className="w-3 h-3" />
                    <span>For & On Behalf of Subscribing Shop</span>
                  </div>
                  <div className="h-14 border-b border-dashed border-zinc-400" />
                  <div className="text-xs font-bold text-zinc-950">
                    {shop.shopName} ({shop.shopId})
                  </div>
                  <div className="text-[11px] text-zinc-600">
                    Owner / Representative: {shop.ownerName}
                  </div>
                  <div className="text-[11px] text-zinc-500">Date: ______________________</div>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
