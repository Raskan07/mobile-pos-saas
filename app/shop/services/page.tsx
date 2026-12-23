"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2 } from "lucide-react";
import { useShopAuth } from "@/lib/context/ShopAuthContext";
import {
  fetchReceiptSettings,
  getStoredReceiptSettings,
} from "@/lib/services/receiptSettingsService";
import ServiceCatalogueWorkspace from "@/components/settings/ServiceCatalogueWorkspace";

export default function ShopServicesCataloguePage() {
  const router = useRouter();
  const { shop } = useShopAuth();

  const [currency, setCurrency] = useState<string>("LKR");
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!shop?.shopId) return;
    const local = getStoredReceiptSettings(shop.shopId, shop.shopName);
    setCurrency(local.currency || "LKR");
    fetchReceiptSettings(shop.shopId, shop.shopName)
      .then((remote) => setCurrency(remote.currency || "LKR"))
      .catch(() => {});
  }, [shop?.shopId, shop?.shopName]);

  const showToast = (message: string) => {
    setToastMessage(message);
    setTimeout(() => setToastMessage(null), 3200);
  };

  return (
    <div className="min-h-screen bg-[#07080d] text-zinc-100 flex flex-col relative selection:bg-zinc-800">
      {/* Floating Back Arrow to POS Terminal */}
      <button
        type="button"
        onClick={() => router.push("/shop/dashboard")}
        className="fixed top-5 left-5 z-50 w-9 h-9 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] flex items-center justify-center text-zinc-300 hover:text-white transition-all cursor-pointer shadow-lg backdrop-blur-md"
        title="Return to POS Dashboard"
      >
        <ArrowLeft className="w-4 h-4" />
      </button>

      {/* Toast Notification Pill */}
      {toastMessage && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-full bg-zinc-900/95 border border-emerald-500/30 text-white text-xs font-medium shadow-2xl flex items-center gap-2 backdrop-blur animate-in fade-in slide-in-from-bottom-3 duration-200">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      <ServiceCatalogueWorkspace
        onBack={() => router.push("/shop/dashboard")}
        showToast={showToast}
        currency={currency}
      />
    </div>
  );
}
