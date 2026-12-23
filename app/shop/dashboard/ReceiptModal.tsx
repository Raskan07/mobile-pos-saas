"use client";

import React, { useMemo, useState, useEffect } from "react";
import {
  CheckCircle2,
  Printer,
  RotateCcw,
  Store,
  X,
  CloudCheck,
  MessageCircle,
  ExternalLink,
  Copy,
  Check,
  Phone,
  ShieldCheck,
  Info,
} from "lucide-react";
import { CartItem, DiscountSetting } from "./posData";
import { SaleRecord } from "@/lib/types/sale";
import { ReceiptSettings } from "@/lib/types/receiptSettings";
import {
  getStoredReceiptSettings,
  fetchReceiptSettings,
} from "@/lib/services/receiptSettingsService";
import {
  initiateWhatsAppEReceiptHandoff,
  InitiateWhatsAppHandoffResult,
  normalizeWhatsAppPhone,
} from "@/lib/services/whatsappReceiptService";
import {
  buildInlineThermalPrintCss,
  printThermalElement,
} from "@/lib/utils/thermalPrint";

interface ReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNewSale?: () => void;
  persistedSale?: SaleRecord | null;
  customer?: {
    customerId?: string;
    name?: string;
    phone?: string;
    email?: string;
  } | null;
  cart?: CartItem[];
  subtotal?: number;
  discountSetting?: DiscountSetting;
  discountAmount?: number;
  taxAmount?: number;
  grandTotal?: number;
  advancePaidAmount?: number;
  balanceCollected?: number;
  paymentMethod?: "Cash" | "Card" | string;
  cashTendered?: number;
  changeDue?: number;
  cashierName?: string;
  shopName?: string;
  shopId?: string;
  branchName?: string;
}

export default function ReceiptModal({
  isOpen,
  onClose,
  onNewSale,
  persistedSale,
  customer,
  cart = [],
  subtotal = 0,
  discountSetting = { type: "fixed", value: 0 },
  discountAmount = 0,
  taxAmount = 0,
  grandTotal = 0,
  advancePaidAmount = 0,
  balanceCollected,
  paymentMethod = "Cash",
  cashTendered,
  changeDue,
  cashierName = "Staff",
  shopName = "SKYFOX POS",
  shopId = "DEFAULT",
  branchName = "Main Branch",
}: ReceiptModalProps) {
  // Always pull immutable values from the persisted Firestore SaleRecord if available
  const finalShopName = persistedSale?.shopName || shopName;
  const finalShopId = persistedSale?.shopId || shopId;
  const finalBranchName = persistedSale?.branchName || branchName;
  const finalCashierName = persistedSale?.cashierName || cashierName;
  const finalSubtotal = persistedSale ? persistedSale.subtotal : subtotal;
  const finalDiscountAmount = persistedSale ? persistedSale.discountAmount : discountAmount;
  const finalTaxAmount = persistedSale ? persistedSale.taxAmount : taxAmount;
  const finalGrandTotal = persistedSale ? persistedSale.grandTotal : grandTotal;
  const finalAdvancePaid = persistedSale
    ? persistedSale.advancePaidAmount || 0
    : advancePaidAmount || 0;
  const finalBalanceCollected = persistedSale
    ? persistedSale.balanceCollected ?? Math.max(0, finalGrandTotal - finalAdvancePaid)
    : balanceCollected ?? Math.max(0, finalGrandTotal - finalAdvancePaid);
  const finalPaymentMethod = persistedSale
    ? persistedSale.paymentMethod === "cash"
      ? "Cash"
      : persistedSale.paymentMethod === "card"
      ? "Card"
      : persistedSale.paymentMethod
    : paymentMethod;
  const finalCashTendered =
    persistedSale?.cashReceived !== undefined ? persistedSale.cashReceived : cashTendered;
  const finalChangeDue =
    persistedSale?.change !== undefined ? persistedSale.change : changeDue;

  // Retrieve saved customer name & phone from completed sale record or attached customer
  const savedCustomerName =
    persistedSale?.customer?.name || customer?.name || "";
  const savedCustomerPhone =
    persistedSale?.customer?.phone || customer?.phone || "";

  // Load customizable receipt layout settings for this shop (Firestore + local cache)
  const [fetchedSettings, setFetchedSettings] = useState<ReceiptSettings | null>(null);

  // WhatsApp E-Receipt Handoff State
  const [whatsappPhone, setWhatsappPhone] = useState<string>(savedCustomerPhone);
  const [isEditingPhone, setIsEditingPhone] = useState<boolean>(false);
  const [isInitiatingWhatsApp, setIsInitiatingWhatsApp] = useState<boolean>(false);
  const [handoffResult, setHandoffResult] =
    useState<InitiateWhatsAppHandoffResult | null>(null);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen || !finalShopId) return;
    let active = true;
    fetchReceiptSettings(finalShopId, finalShopName).then((remote) => {
      if (active) setFetchedSettings(remote);
    });
    return () => {
      active = false;
    };
  }, [isOpen, finalShopId, finalShopName]);

  // Reset WhatsApp state and populate saved customer phone whenever a sale completes / modal opens
  useEffect(() => {
    if (isOpen) {
      setWhatsappPhone(savedCustomerPhone);
      setIsEditingPhone(false);
      setIsInitiatingWhatsApp(false);
      setHandoffResult(null);
      setHandoffError(null);
      setCopiedLink(false);
    }
  }, [isOpen, persistedSale?.saleId, savedCustomerPhone]);

  const receiptSettings: ReceiptSettings = useMemo(() => {
    if (fetchedSettings && fetchedSettings.shopId === finalShopId) {
      return fetchedSettings;
    }
    return getStoredReceiptSettings(finalShopId, finalShopName);
  }, [fetchedSettings, finalShopId, finalShopName, isOpen]);

  const currency = receiptSettings.currency || "LKR";
  const formatMoney = (amount: number) =>
    `${currency} ${amount.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  const receiptMeta = useMemo(() => {
    const dateObj = persistedSale ? new Date(persistedSale.createdAt) : new Date();
    const invoiceNo =
      persistedSale?.invoiceNumber ||
      `INV-${dateObj.getFullYear()}${String(dateObj.getMonth() + 1).padStart(
        2,
        "0"
      )}${String(dateObj.getDate()).padStart(2, "0")}-${Math.floor(
        1000 + Math.random() * 9000
      )}`;
    const formattedDate = dateObj.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "2-digit",
    });
    const formattedTime = dateObj.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
    });
    return {
      invoiceNo,
      formattedDate,
      formattedTime,
      createdAt: dateObj.getTime(),
    };
  }, [isOpen, persistedSale]);

  // Unified printable line items from immutable snapshot or active cart fallback
  const printableItems = useMemo(() => {
    if (persistedSale && persistedSale.items.length > 0) {
      return persistedSale.items.map((item, idx) => ({
        key: `${item.productId}-${idx}`,
        lineType: (item.lineType === "service" ? "service" : "product") as "product" | "service",
        repairJobNumber: item.repairJobNumber,
        name: item.name,
        variant: item.variant || "",
        sku: item.sku,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        originalUnitPrice: item.originalUnitPrice,
        promotionName: item.promotion?.promotionName,
        promotionDiscountLabel: item.promotion?.discountLabel,
        discount: item.discount || 0,
        subtotal: item.subtotal,
      }));
    }
    return cart.map((item, idx) => {
      const unitPrice = item.isWarrantyZero ? 0 : item.customPrice ?? item.product.price;
      const lineGross = unitPrice * item.quantity;
      const itemDisc =
        item.itemDiscountType === "percentage"
          ? Math.min(lineGross, (lineGross * (item.itemDiscountValue || 0)) / 100)
          : Math.min(lineGross, item.itemDiscountValue || 0);
      return {
        key: `${item.lineKey || item.product.id}-${idx}`,
        lineType: (item.lineType === "service" ? "service" : "product") as "product" | "service",
        repairJobNumber: item.repairJobNumber,
        name: item.product.name,
        variant: item.variant || item.product.specs,
        sku: item.product.sku,
        quantity: item.quantity,
        unitPrice,
        originalUnitPrice: undefined as number | undefined,
        promotionName: undefined as string | undefined,
        promotionDiscountLabel: undefined as string | undefined,
        discount: Math.round(itemDisc * 100) / 100,
        subtotal: Math.max(0, Math.round((lineGross - itemDisc) * 100) / 100),
      };
    });
  }, [persistedSale, cart]);

  const totalItems = persistedSale
    ? persistedSale.itemCount
    : cart.reduce((acc, i) => acc + i.quantity, 0);

  if (!isOpen) return null;

  const activeDiscountSetting = persistedSale?.discountSetting || discountSetting;
  const taxRateDisplay = persistedSale
    ? Math.round((persistedSale.taxRate || 0) * 100)
    : receiptSettings.taxRate ?? 0;

  const normalizedCustomerPhone = normalizeWhatsAppPhone(whatsappPhone);
  const hasCustomerPhone = normalizedCustomerPhone.length >= 8;

  const handlePrint = () => {
    printThermalElement("pos-receipt-print-area", {
      paperWidth: receiptSettings.paperWidth || "80mm",
      fontSize: receiptSettings.fontSize || "normal",
      title: receiptMeta.invoiceNo,
    });
  };

  const handleSendWhatsAppReceipt = async () => {
    if (!hasCustomerPhone) {
      setHandoffError("Please enter a valid customer phone number.");
      return;
    }

    setHandoffError(null);
    setIsInitiatingWhatsApp(true);

    try {
      const discountLabel =
        activeDiscountSetting.scope === "item"
          ? "Per-Item"
          : activeDiscountSetting.type === "percentage"
          ? `${activeDiscountSetting.value}%`
          : undefined;

      const result = await initiateWhatsAppEReceiptHandoff({
        saleId: persistedSale?.saleId,
        existingToken: handoffResult?.token || persistedSale?.eReceiptToken,
        shopId: finalShopId,
        shopName: finalShopName,
        branchName: finalBranchName,
        invoiceNumber: receiptMeta.invoiceNo,
        createdAt: receiptMeta.createdAt,
        cashierName: finalCashierName,
        cashierId: persistedSale?.cashierId,
        paymentMethod: String(finalPaymentMethod),
        customerName: savedCustomerName || undefined,
        customerPhone: whatsappPhone,
        items: printableItems.map((it) => ({
          lineType: it.lineType,
          repairJobNumber: it.repairJobNumber,
          name: it.name,
          variant: it.variant,
          sku: it.sku,
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          originalUnitPrice: it.originalUnitPrice,
          promotionName: it.promotionName,
          promotionDiscountLabel: it.promotionDiscountLabel,
          discount: it.discount,
          subtotal: it.subtotal,
        })),
        itemCount: totalItems,
        subtotal: finalSubtotal,
        promotionSavings: persistedSale?.promotionSummary?.totalPromotionDiscount,
        discountLabel,
        discountAmount: finalDiscountAmount,
        taxName: receiptSettings.taxName || "Tax / SST",
        taxRateDisplay,
        taxAmount: finalTaxAmount,
        grandTotal: finalGrandTotal,
        advancePaidAmount: finalAdvancePaid > 0 ? finalAdvancePaid : undefined,
        balanceCollected: finalAdvancePaid > 0 ? finalBalanceCollected : undefined,
        cashReceived: finalCashTendered,
        change: finalChangeDue,
        currency,
        receiptSettings,
      });

      setHandoffResult(result);
      setIsEditingPhone(false);

      // Redirect / open WhatsApp with the pre-filled message and secure digital receipt URL
      window.open(result.whatsappUrl, "_blank", "noopener,noreferrer");
    } catch (err: any) {
      setHandoffError(
        err?.message || "Failed to initiate WhatsApp receipt handoff."
      );
    } finally {
      setIsInitiatingWhatsApp(false);
    }
  };

  const handleCopyReceiptLink = async () => {
    if (!handoffResult?.publicReceiptUrl) return;
    try {
      await navigator.clipboard.writeText(handoffResult.publicReceiptUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      // Fallback ignored
    }
  };

  return (
    <>
      {/* Print-Only Stylesheet: 80mm/58mm fit (70mm/48mm printhead) + 100% pure black crisp thermal text */}
      <style
        dangerouslySetInnerHTML={{
          __html: buildInlineThermalPrintCss(
            "#pos-receipt-print-area",
            receiptSettings.paperWidth || "80mm",
            receiptSettings.fontSize || "normal"
          ),
        }}
      />

      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-150">
        <div className="w-full max-w-md rounded-2xl bg-[#11131a] border border-white/10 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
          {/* Success Top Banner */}
          <div className="no-print px-5 py-4 bg-emerald-500/10 border-b border-emerald-500/20 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
                <CheckCircle2 className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <h3 className="text-sm font-bold text-white leading-tight">
                    Sale Completed
                  </h3>
                  {persistedSale && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                      <CloudCheck className="w-2.5 h-2.5" />
                      Synced
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-emerald-400 font-mono">
                  {receiptMeta.invoiceNo}
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Thermal Receipt Preview (Sized & styled for high-clarity 80mm / 58mm output) */}
          <div className="flex-1 min-h-0 overflow-y-auto p-5 bg-[#0c0d13]">
            <div
              id="pos-receipt-print-area"
              style={{ backgroundColor: "#ffffff", color: "#000000" }}
              className={`mx-auto h-fit bg-white text-black rounded-xl p-4 shadow-xl font-sans tabular-nums leading-snug transition-all ${
                receiptSettings.paperWidth === "58mm"
                  ? "w-[250px] max-w-full text-[11px]"
                  : "w-[320px] max-w-full text-[12px]"
              }`}
            >
              {/* Store Branding Header */}
              <div
                className={`border-b border-dashed border-black pb-3 mb-2.5 flex flex-col ${
                  receiptSettings.alignment === "left"
                    ? "items-start text-left"
                    : "items-center text-center"
                }`}
              >
                {receiptSettings.showLogo &&
                  (receiptSettings.logoUrl ? (
                    <div className="mb-2">
                      <img
                        src={receiptSettings.logoUrl}
                        alt="Store Logo"
                        className="max-h-14 max-w-[160px] object-contain"
                      />
                    </div>
                  ) : (
                    <div className="thermal-invert-badge w-8 h-8 rounded-lg bg-black text-white flex items-center justify-center mb-1.5">
                      <Store className="w-4 h-4" />
                    </div>
                  ))}
                {receiptSettings.showShopName && (
                  <h2 className="text-[16px] font-black tracking-tight uppercase text-black leading-tight">
                    {receiptSettings.headerTitle || finalShopName}
                  </h2>
                )}
                {receiptSettings.tagline && (
                  <p className="text-[11px] font-semibold text-black mt-0.5">
                    {receiptSettings.tagline}
                  </p>
                )}
                {receiptSettings.address && (
                  <p className="text-[11px] font-semibold text-black mt-0.5 leading-snug">
                    {receiptSettings.address}
                  </p>
                )}
                {(receiptSettings.phone || receiptSettings.email) && (
                  <p className="text-[11px] font-bold text-black mt-0.5">
                    {[receiptSettings.phone, receiptSettings.email]
                      .filter(Boolean)
                      .join(" • ")}
                  </p>
                )}
                {receiptSettings.taxNumber && (
                  <p className="text-[11px] text-black font-bold mt-0.5">
                    {receiptSettings.taxNumber}
                  </p>
                )}
                {(receiptSettings.showBranchName || receiptSettings.showShopId) && (
                  <p className="text-[10.5px] font-semibold text-black mt-0.5">
                    {receiptSettings.showBranchName ? finalBranchName : ""}
                    {receiptSettings.showBranchName && receiptSettings.showShopId
                      ? " • "
                      : ""}
                    {receiptSettings.showShopId ? `ID: ${finalShopId}` : ""}
                  </p>
                )}
              </div>

              {/* Metadata Grid */}
              <div className="border-b border-dashed border-black pb-2.5 mb-2.5 space-y-1 text-[11.5px]">
                {receiptSettings.showInvoiceNumber && (
                  <div className="thermal-row flex justify-between items-baseline gap-2">
                    <span className="font-semibold text-black">Invoice #:</span>
                    <span className="font-extrabold text-black shrink-0 whitespace-nowrap">
                      {receiptMeta.invoiceNo}
                    </span>
                  </div>
                )}
                {receiptSettings.showDate && (
                  <div className="thermal-row flex justify-between items-baseline gap-2">
                    <span className="font-semibold text-black">Date:</span>
                    <span className="font-bold text-black shrink-0 whitespace-nowrap">
                      {receiptMeta.formattedDate} {receiptMeta.formattedTime}
                    </span>
                  </div>
                )}
                {receiptSettings.showCashierName && (
                  <div className="thermal-row flex justify-between items-baseline gap-2">
                    <span className="font-semibold text-black">Cashier:</span>
                    <span className="font-bold text-black text-right">
                      {finalCashierName}
                    </span>
                  </div>
                )}
                {receiptSettings.showPaymentMethod && (
                  <div className="thermal-row flex justify-between items-baseline gap-2">
                    <span className="font-semibold text-black">Payment:</span>
                    <span className="font-extrabold uppercase text-black shrink-0 whitespace-nowrap">
                      {finalPaymentMethod}
                    </span>
                  </div>
                )}
                {receiptSettings.showCustomerInfo &&
                  (savedCustomerName || whatsappPhone) && (
                    <div className="thermal-row flex justify-between items-baseline gap-2">
                      <span className="font-semibold text-black">Customer:</span>
                      <span className="font-bold text-black text-right break-words">
                        {savedCustomerName || "Customer"}
                        {whatsappPhone ? ` (${whatsappPhone})` : ""}
                      </span>
                    </div>
                  )}
                {persistedSale?.linkedRepairJobs && persistedSale.linkedRepairJobs.length > 0 && (
                  <div className="thermal-row flex justify-between items-baseline gap-2">
                    <span className="font-semibold text-black">Repair Job:</span>
                    <span className="font-extrabold text-black text-right">
                      {persistedSale.linkedRepairJobs.map((j) => j.jobNumber).join(", ")}
                    </span>
                  </div>
                )}
              </div>

              {/* Line Items Header */}
              <div className="thermal-row border-b-[1.5px] border-black pb-1 mb-2 flex justify-between text-[10.5px] font-extrabold uppercase tracking-wide text-black">
                <span>Item / Qty × Price</span>
                <span className="shrink-0">Amount</span>
              </div>

              {/* Line Items List (Separated into PRODUCTS & SERVICES when both exist) */}
              <div className="border-b border-dashed border-black pb-2.5 mb-2.5 space-y-2">
                {(() => {
                  const productItems = printableItems.filter((i) => i.lineType !== "service");
                  const serviceItems = printableItems.filter((i) => i.lineType === "service");
                  const showSections = productItems.length > 0 && serviceItems.length > 0;

                  const renderItemRow = (item: (typeof printableItems)[number]) => (
                    <div key={item.key} className="text-[12px]">
                      <div className="font-extrabold text-black leading-snug break-words">
                        {item.name}
                        {item.repairJobNumber ? ` (${item.repairJobNumber})` : ""}
                      </div>
                      {(receiptSettings.showItemVariant ||
                        receiptSettings.showItemSku) &&
                        (item.variant || item.sku) && (
                          <div className="text-[10.5px] font-semibold text-black leading-snug">
                            {receiptSettings.showItemVariant && item.variant
                              ? item.variant
                              : ""}
                            {receiptSettings.showItemVariant &&
                            item.variant &&
                            receiptSettings.showItemSku &&
                            item.sku &&
                            item.lineType !== "service"
                              ? " • "
                              : ""}
                            {receiptSettings.showItemSku &&
                            item.sku &&
                            item.lineType !== "service"
                              ? `SKU: ${item.sku}`
                              : ""}
                          </div>
                        )}
                      <div className="thermal-row flex justify-between items-baseline gap-2 mt-0.5 text-[11.5px] text-black">
                        <span className="font-semibold min-w-0">
                          {item.quantity} × {formatMoney(item.unitPrice)}
                          {item.originalUnitPrice &&
                            item.originalUnitPrice > item.unitPrice && (
                              <span className="ml-1 line-through font-normal">
                                {formatMoney(item.originalUnitPrice)}
                              </span>
                            )}
                        </span>
                        <span className="font-extrabold text-black shrink-0 whitespace-nowrap">
                          {formatMoney(item.subtotal)}
                        </span>
                      </div>
                      {item.promotionName && (
                        <div className="text-[10.5px] font-bold text-black">
                          Promo: {item.promotionName}
                          {item.promotionDiscountLabel
                            ? ` (${item.promotionDiscountLabel})`
                            : ""}
                        </div>
                      )}
                      {item.discount > 0 && (
                        <div className="text-[10.5px] font-bold text-black">
                          - {formatMoney(item.discount)} (Item Disc.)
                        </div>
                      )}
                    </div>
                  );

                  if (showSections) {
                    return (
                      <>
                        <div className="space-y-2">
                          <div className="text-[10px] font-black uppercase tracking-wider border-b border-black pb-0.5 text-black">
                            Products ({productItems.length})
                          </div>
                          {productItems.map(renderItemRow)}
                        </div>
                        <div className="space-y-2 pt-1.5 border-t border-dashed border-black">
                          <div className="text-[10px] font-black uppercase tracking-wider border-b border-black pb-0.5 text-black">
                            Services ({serviceItems.length})
                          </div>
                          {serviceItems.map(renderItemRow)}
                        </div>
                      </>
                    );
                  }

                  return printableItems.map(renderItemRow);
                })()}
              </div>

              {/* Totals Breakdown */}
              <div className="border-b border-dashed border-black pb-2.5 mb-2.5 space-y-1 text-[11.5px]">
                <div className="thermal-row flex justify-between items-baseline gap-2 text-black">
                  <span className="font-semibold">Subtotal</span>
                  <span className="font-bold shrink-0 whitespace-nowrap">
                    {formatMoney(finalSubtotal)}
                  </span>
                </div>
                {receiptSettings.showDiscount &&
                  (persistedSale?.promotionSummary?.totalPromotionDiscount ?? 0) >
                    0 && (
                    <div className="thermal-row flex justify-between items-baseline gap-2 text-black font-bold">
                      <span>Promotional Savings</span>
                      <span className="shrink-0 whitespace-nowrap">
                        Saved{" "}
                        {formatMoney(
                          persistedSale!.promotionSummary!.totalPromotionDiscount
                        )}
                      </span>
                    </div>
                  )}
                {receiptSettings.showDiscount && finalDiscountAmount > 0 && (
                  <div className="thermal-row flex justify-between items-baseline gap-2 text-black font-bold">
                    <span>
                      Discount{" "}
                      {activeDiscountSetting.scope === "item"
                        ? "(Per-Item)"
                        : activeDiscountSetting.type === "percentage"
                        ? `(${activeDiscountSetting.value}%)`
                        : ""}
                    </span>
                    <span className="shrink-0 whitespace-nowrap">
                      -{formatMoney(finalDiscountAmount)}
                    </span>
                  </div>
                )}
                {receiptSettings.showTaxBreakdown && (
                  <div className="thermal-row flex justify-between items-baseline gap-2 text-black">
                    <span className="font-semibold">
                      {receiptSettings.taxName} ({taxRateDisplay}%)
                    </span>
                    <span className="font-bold shrink-0 whitespace-nowrap">
                      {formatMoney(finalTaxAmount)}
                    </span>
                  </div>
                )}
                <div className="thermal-row flex justify-between items-baseline gap-2 text-[13px] font-black text-black pt-1.5 mt-1 border-t-[1.5px] border-black">
                  <span className="whitespace-nowrap">
                    TOTAL ({totalItems} {totalItems === 1 ? "item" : "items"})
                  </span>
                  <span className="shrink-0 whitespace-nowrap">
                    {formatMoney(finalGrandTotal)}
                  </span>
                </div>
                {finalAdvancePaid > 0 && (
                  <>
                    <div className="thermal-row flex justify-between items-baseline gap-2 text-[11.5px] font-bold text-black">
                      <span>Advance Paid</span>
                      <span className="shrink-0 whitespace-nowrap">
                        -{formatMoney(finalAdvancePaid)}
                      </span>
                    </div>
                    <div className="thermal-row flex justify-between items-baseline gap-2 text-[12.5px] font-black text-black">
                      <span>BALANCE PAID</span>
                      <span className="shrink-0 whitespace-nowrap">
                        {formatMoney(finalBalanceCollected)}
                      </span>
                    </div>
                  </>
                )}
              </div>

              {/* Cash Tendered / Change */}
              {receiptSettings.showTenderedAndChange &&
                finalPaymentMethod === "Cash" && (
                  <div className="border-b border-dashed border-black pb-2.5 mb-2.5 space-y-1 text-[11.5px]">
                    <div className="thermal-row flex justify-between items-baseline gap-2 text-black">
                      <span className="font-semibold">Cash Tendered</span>
                      <span className="font-bold shrink-0 whitespace-nowrap">
                        {formatMoney(
                          finalCashTendered ??
                            (finalAdvancePaid > 0 ? finalBalanceCollected : finalGrandTotal)
                        )}
                      </span>
                    </div>
                    <div className="thermal-row flex justify-between items-baseline gap-2 font-extrabold text-black">
                      <span>Change Due</span>
                      <span className="shrink-0 whitespace-nowrap">
                        {formatMoney(finalChangeDue ?? 0)}
                      </span>
                    </div>
                  </div>
                )}

              {/* Footer */}
              <div
                className={`pt-0.5 space-y-1 flex flex-col ${
                  receiptSettings.alignment === "left"
                    ? "items-start text-left"
                    : "items-center text-center"
                }`}
              >
                {receiptSettings.footerNote && (
                  <p className="text-[11.5px] font-extrabold text-black leading-snug">
                    {receiptSettings.footerNote}
                  </p>
                )}
                {receiptSettings.warrantyPolicy && (
                  <p className="text-[10.5px] font-semibold text-black leading-snug">
                    {receiptSettings.warrantyPolicy}
                  </p>
                )}
                {receiptSettings.showBarcode && (
                  <div className="pt-2 flex flex-col items-center justify-center gap-1 self-center">
                    <div className="flex items-center justify-center gap-[1.5px] h-8 px-1">
                      {Array.from({ length: 34 }).map((_, i) => (
                        <span
                          key={i}
                          className="thermal-bar bg-black inline-block h-full"
                          style={{
                            width:
                              i % 4 === 0
                                ? "2.5px"
                                : i % 2 === 0
                                ? "1.5px"
                                : "1px",
                          }}
                        />
                      ))}
                    </div>
                    <span className="text-[10.5px] font-bold tracking-[0.14em] text-black">
                      {receiptMeta.invoiceNo}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Minimal Actions Footer */}
          <div className="no-print p-4 bg-[#11131a] border-t border-white/10 space-y-2.5 shrink-0">
            {!savedCustomerPhone && (
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  value={whatsappPhone}
                  onChange={(e) => {
                    setWhatsappPhone(e.target.value);
                    setHandoffError(null);
                  }}
                  placeholder="WhatsApp number (e.g. 0771234567)"
                  className="w-full pl-8 pr-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/50 font-mono"
                />
              </div>
            )}

            <div className={`grid ${hasCustomerPhone ? "grid-cols-3" : "grid-cols-2"} gap-2.5`}>
              <button
                onClick={handlePrint}
                className="py-2.5 px-3 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/10 text-white font-semibold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5 shrink-0" />
                <span>Print</span>
              </button>

              {hasCustomerPhone && (
                <button
                  type="button"
                  onClick={handleSendWhatsAppReceipt}
                  disabled={isInitiatingWhatsApp}
                  className="py-2.5 px-3 rounded-xl bg-[#25D366]/15 hover:bg-[#25D366]/25 border border-[#25D366]/35 text-[#25D366] hover:text-emerald-300 font-semibold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                  title={`Send receipt via WhatsApp (${whatsappPhone})`}
                >
                  <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>WhatsApp</span>
                </button>
              )}

              <button
                onClick={onNewSale || onClose}
                className="py-2.5 px-3 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs flex items-center justify-center gap-1.5 shadow-lg shadow-orange-500/20 transition-all cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span>New Sale</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
