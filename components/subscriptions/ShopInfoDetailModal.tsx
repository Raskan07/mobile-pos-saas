"use client";

/**
 * components/subscriptions/ShopInfoDetailModal.tsx
 *
 * Full Shop Subscription & Account Information Modal opened when clicking a compact shop card
 * on the Root Subscriptions page.
 */

import React, { useEffect, useState } from "react";
import {
  X,
  Store,
  User,
  Phone,
  Mail,
  MapPin,
  Calendar,
  CheckCircle2,
  Clock,
  XCircle,
  Crown,
  HardDrive,
  Building2,
  Users,
  Sliders,
  DollarSign,
  FileText,
  PauseCircle,
  Play,
  Unlock,
  Lock,
  Receipt,
  History,
} from "lucide-react";
import { Shop } from "@/lib/types/shop";
import {
  ShopSubscription,
  SubscriptionPlan,
  SUBSCRIPTION_FEATURE_CATALOG,
  SubscriptionPaymentRecord,
  SubscriptionLifecycleEvent,
} from "@/lib/types/subscription";
import {
  getShopSubscriptionPayments,
  getShopSubscriptionEvents,
} from "@/lib/services/subscriptionService";

interface ShopInfoDetailModalProps {
  shop: Shop;
  sub: ShopSubscription;
  plan?: SubscriptionPlan;
  onClose: () => void;
  onRecordPayment: () => void;
  onManagePlan: () => void;
  onOpenAgreement: () => void;
  onToggleFounding: () => Promise<void>;
  onSuspendOrReactivate: () => void;
}

export function ShopInfoDetailModal({
  shop,
  sub,
  onClose,
  onRecordPayment,
  onManagePlan,
  onOpenAgreement,
  onToggleFounding,
  onSuspendOrReactivate,
}: ShopInfoDetailModalProps) {
  const [payments, setPayments] = useState<SubscriptionPaymentRecord[]>([]);
  const [events, setEvents] = useState<SubscriptionLifecycleEvent[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [togglingFounding, setTogglingFounding] = useState(false);

  useEffect(() => {
    let active = true;
    setLoadingHistory(true);
    Promise.all([
      getShopSubscriptionPayments(shop.shopId),
      getShopSubscriptionEvents(shop.shopId),
    ])
      .then(([p, e]) => {
        if (!active) return;
        setPayments(p);
        setEvents(e);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingHistory(false);
      });
    return () => {
      active = false;
    };
  }, [shop.shopId]);

  const storageUsed = sub.usage?.storageUsedMB || 0;
  const storageLimit = sub.limits.maxStorageMB;
  const storagePct =
    storageLimit > 0 ? Math.min(100, Math.round((storageUsed / storageLimit) * 100)) : 0;

  const branchesUsed = sub.usage?.branchCount || 1;
  const branchesLimit = sub.limits.maxBranches;

  const usersUsed = sub.usage?.userCount ?? shop.staffCount ?? 1;
  const usersLimit = sub.limits.maxUsers;

  const enabledFeatures = SUBSCRIPTION_FEATURE_CATALOG.filter(
    (f) => f.alwaysEnabled || sub.effectiveFeatures?.[f.key] !== false
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl rounded-2xl bg-[#11131a] border border-white/12 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="px-5 py-4 border-b border-white/10 bg-[#151822] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400 shrink-0">
              <Store className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-white truncate">{shop.shopName}</h3>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-white/[0.08] border border-white/12 text-orange-300 font-bold">
                  {shop.shopId}
                </span>
                {sub.status === "active" || sub.status === "trial" ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    <CheckCircle2 className="w-3 h-3" />
                    ACTIVE
                  </span>
                ) : sub.status === "grace_period" ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                    <Clock className="w-3 h-3" />
                    GRACE PERIOD
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40">
                    <XCircle className="w-3 h-3" />
                    SUSPENDED
                  </span>
                )}
              </div>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                Registered {new Date(shop.createdAt).toLocaleDateString()} · Last updated{" "}
                {new Date(shop.updatedAt || shop.createdAt).toLocaleDateString()}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Details Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {/* Suspension Notice Banner if Suspended */}
          {sub.status === "suspended" && sub.suspensionReason && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200">
              <div className="text-[10px] font-bold uppercase tracking-wider text-rose-300 mb-0.5">
                Active Suspension Notice
              </div>
              <p className="text-xs leading-relaxed">{sub.suspensionReason}</p>
            </div>
          )}

          {/* Row 1: Shop Profile & Subscription Billing */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Shop Identity & Contact */}
            <div className="p-4 rounded-xl bg-white/[0.025] border border-white/[0.08] space-y-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Shop & Owner Information
              </div>
              <div className="space-y-2 text-zinc-300">
                <div className="flex items-center gap-2">
                  <User className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <span className="text-zinc-400">Owner:</span>
                  <strong className="text-white">{shop.ownerName || "—"}</strong>
                </div>
                <div className="flex items-center gap-2">
                  <Phone className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <span className="text-zinc-400">Phone:</span>
                  <strong className="text-white font-mono">{shop.phone || "—"}</strong>
                </div>
                {shop.email && (
                  <div className="flex items-center gap-2">
                    <Mail className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    <span className="text-zinc-400">Email:</span>
                    <strong className="text-white truncate">{shop.email}</strong>
                  </div>
                )}
                <div className="flex items-start gap-2">
                  <MapPin className="w-3.5 h-3.5 text-zinc-500 shrink-0 mt-0.5" />
                  <span className="text-zinc-400 shrink-0">Address:</span>
                  <span className="text-zinc-200">{shop.address || "Not specified"}</span>
                </div>
              </div>
            </div>

            {/* Subscription & Billing */}
            <div className="p-4 rounded-xl bg-white/[0.025] border border-white/[0.08] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                  Subscription & Billing
                </span>
                <button
                  type="button"
                  disabled={togglingFounding}
                  onClick={async () => {
                    setTogglingFounding(true);
                    try {
                      await onToggleFounding();
                    } finally {
                      setTogglingFounding(false);
                    }
                  }}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border transition-all cursor-pointer ${
                    sub.isFoundingCustomer
                      ? "bg-orange-500/20 text-orange-300 border-orange-500/45"
                      : "bg-white/[0.05] text-zinc-400 hover:text-white border-white/10"
                  }`}
                >
                  <Crown className="w-3 h-3 text-orange-400" />
                  <span>
                    {sub.isFoundingCustomer ? "Founding Rate Locked" : "Enable Founding Rate"}
                  </span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                <div>
                  <div className="text-[10px] text-zinc-500">Current Plan</div>
                  <div className="font-bold text-white mt-0.5">{sub.planName}</div>
                </div>
                <div>
                  <div className="text-[10px] text-zinc-500">Recurring Fee</div>
                  <div className="font-bold font-mono text-orange-300 mt-0.5">
                    {sub.currency} {sub.effectiveBillingAmount.toLocaleString()}/
                    {sub.billingCycle === "annual" ? "yr" : "mo"}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-zinc-500 flex items-center gap-1">
                    <Calendar className="w-3 h-3" /> Next Due Date
                  </div>
                  <div className="font-mono font-semibold text-zinc-200 mt-0.5">
                    {new Date(sub.currentPeriodEnd).toLocaleDateString()}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-zinc-500">Grace / Collected</div>
                  <div className="font-mono font-semibold text-zinc-200 mt-0.5">
                    {sub.gracePeriodDays ?? 7}d · {sub.currency}{" "}
                    {(sub.totalPaidAmount || 0).toLocaleString()}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Row 2: Resource Usage & Quotas */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded-xl bg-black/40 border border-white/[0.08]">
              <div className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                <HardDrive className="w-3.5 h-3.5 text-orange-400" />
                <span>Storage Usage</span>
              </div>
              <div className="font-mono font-bold text-white mt-1">
                {storageUsed} / {storageLimit === -1 ? "∞" : `${storageLimit} MB`}
              </div>
              {storageLimit > 0 && (
                <div className="mt-1.5 h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      storagePct > 85 ? "bg-rose-500" : "bg-orange-400"
                    }`}
                    style={{ width: `${storagePct}%` }}
                  />
                </div>
              )}
            </div>

            <div className="p-3 rounded-xl bg-black/40 border border-white/[0.08]">
              <div className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                <Building2 className="w-3.5 h-3.5 text-indigo-400" />
                <span>Branches</span>
              </div>
              <div className="font-mono font-bold text-white mt-1">
                {branchesUsed} / {branchesLimit === -1 ? "∞" : branchesLimit}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-black/40 border border-white/[0.08]">
              <div className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                <Users className="w-3.5 h-3.5 text-emerald-400" />
                <span>Staff Users</span>
              </div>
              <div className="font-mono font-bold text-white mt-1">
                {usersUsed} / {usersLimit === -1 ? "∞" : usersLimit}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-black/40 border border-white/[0.08]">
              <div className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                <Sliders className="w-3.5 h-3.5 text-amber-400" />
                <span>Enabled Features</span>
              </div>
              <div className="font-mono font-bold text-emerald-300 mt-1">
                {enabledFeatures.length} / {SUBSCRIPTION_FEATURE_CATALOG.length}
              </div>
            </div>
          </div>

          {/* Row 3: Feature Entitlements Overview */}
          <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.07] space-y-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
              Module Entitlements ({enabledFeatures.length}/{SUBSCRIPTION_FEATURE_CATALOG.length})
            </div>
            <div className="flex flex-wrap gap-1.5">
              {SUBSCRIPTION_FEATURE_CATALOG.map((feat) => {
                const enabled = feat.alwaysEnabled || sub.effectiveFeatures?.[feat.key] !== false;
                return (
                  <span
                    key={feat.key}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-medium border ${
                      enabled
                        ? "bg-emerald-500/[0.08] border-emerald-500/25 text-emerald-200"
                        : "bg-black/30 border-white/[0.06] text-zinc-500 line-through"
                    }`}
                  >
                    {enabled ? (
                      <Unlock className="w-2.5 h-2.5 text-emerald-400" />
                    ) : (
                      <Lock className="w-2.5 h-2.5 text-zinc-600" />
                    )}
                    <span>{feat.label}</span>
                  </span>
                );
              })}
            </div>
          </div>

          {/* Row 4: Recent Payments & Lifecycle History */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.07] space-y-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                <Receipt className="w-3.5 h-3.5 text-emerald-400" />
                <span>Recent Payments ({payments.length})</span>
              </div>
              {loadingHistory ? (
                <p className="text-[11px] text-zinc-500">Loading payment ledger...</p>
              ) : payments.length === 0 ? (
                <p className="text-[11px] text-zinc-500">No payments recorded yet.</p>
              ) : (
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                  {payments.slice(0, 8).map((p) => (
                    <div
                      key={p.paymentId}
                      className="px-2.5 py-1.5 rounded-lg bg-black/40 border border-white/[0.07] flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="truncate text-zinc-200">
                        <strong className="text-emerald-300 font-mono">
                          {p.currency} {p.amount.toLocaleString()}
                        </strong>{" "}
                        · {p.referenceNumber}
                      </span>
                      <span className="text-zinc-500 font-mono shrink-0">
                        {new Date(p.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.07] space-y-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-orange-400" />
                <span>Lifecycle Events ({events.length})</span>
              </div>
              {loadingHistory ? (
                <p className="text-[11px] text-zinc-500">Loading audit events...</p>
              ) : events.length === 0 ? (
                <p className="text-[11px] text-zinc-500">No lifecycle events recorded yet.</p>
              ) : (
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                  {events.slice(0, 8).map((ev) => (
                    <div
                      key={ev.eventId}
                      className="px-2.5 py-1.5 rounded-lg bg-black/40 border border-white/[0.07] flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="truncate text-zinc-300">{ev.summary || ev.type}</span>
                      <span className="text-zinc-500 font-mono shrink-0">
                        {new Date(ev.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer Action Bar */}
        <div className="px-5 py-3.5 border-t border-white/10 bg-[#151822] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenAgreement();
            }}
            className="px-3.5 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Service Agreement</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onRecordPayment();
              }}
              className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <DollarSign className="w-3.5 h-3.5" />
              <span>Record Payment</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onManagePlan();
              }}
              className="px-3.5 py-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/12 text-white font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Sliders className="w-3.5 h-3.5 text-orange-400" />
              <span>Manage Plan</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onSuspendOrReactivate();
              }}
              className={`px-3.5 py-2 rounded-xl border font-semibold text-xs flex items-center gap-1.5 cursor-pointer ${
                sub.status === "suspended"
                  ? "bg-emerald-500/20 hover:bg-emerald-500/30 border-emerald-500/40 text-emerald-300"
                  : "bg-rose-500/15 hover:bg-rose-500/25 border-rose-500/35 text-rose-300"
              }`}
            >
              {sub.status === "suspended" ? (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>Reactivate</span>
                </>
              ) : (
                <>
                  <PauseCircle className="w-3.5 h-3.5" />
                  <span>Suspend</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
