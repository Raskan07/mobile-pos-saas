"use client";

/**
 * app/r/[token]/page.tsx
 *
 * Customer-Facing Public Digital Receipt Page for Skyfox POS.
 *
 * Security & Experience Design:
 * - Accessible ONLY via a cryptographically secure, unguessable 32-character token (`/r/<token>`).
 * - Displays ONLY customer-intended receipt data from `public_receipts/{token}` (zero internal cost prices,
 *   zero profit margins, zero internal staff permissions).
 * - Renders the exact same physical thermal receipt layout as `ReceiptModal.tsx` so the customer gets
 *   an identical receipt experience whether on paper or via WhatsApp.
 */

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Printer, Store, ShieldCheck, AlertTriangle, CheckCircle2, Download } from "lucide-react";
import {
  fetchPublicDigitalReceiptByToken,
  PublicDigitalReceipt,
} from "@/lib/services/whatsappReceiptService";
import { DEFAULT_RECEIPT_SETTINGS } from "@/lib/types/receiptSettings";
import {
  buildInlineThermalPrintCss,
  printThermalElement,
} from "@/lib/utils/thermalPrint";

export default function PublicDigitalReceiptPage() {
  const params = useParams<{ token: string }>();
  const token = typeof params?.token === "string" ? params.token : "";

  const [receipt, setReceipt] = useState<PublicDigitalReceipt | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function loadReceipt() {
      setLoading(true);
      const data = await fetchPublicDigitalReceiptByToken(token);
      if (active) {
        setReceipt(data);
        setLoading(false);
      }
    }
    if (token) {
      loadReceipt();
    } else {
      setLoading(false);
    }
    return () => {
      active = false;
    };
  }, [token]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#07080d] text-white flex flex-col items-center justify-center p-6">
        <div className="w-10 h-10 rounded-full border-2 border-emerald-500/30 border-t-emerald-400 animate-spin mb-4" />
        <p className="text-sm font-medium text-white/70">Loading secure digital receipt...</p>
      </div>
    );
  }

  if (!receipt) {
    return (
      <div className="min-h-screen bg-[#07080d] text-white flex flex-col items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl bg-[#11131a] border border-white/10 p-6 text-center shadow-2xl">
          <div className="w-12 h-12 rounded-full bg-amber-500/10 border border-amber-500/25 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="w-6 h-6 text-amber-400" />
          </div>
          <h1 className="text-lg font-bold text-white mb-2">Digital Receipt Not Found</h1>
          <p className="text-xs text-white/60 leading-relaxed">
            This receipt link may be invalid or incomplete. Skyfox POS protects customer receipts using secure, unguessable tokens. Please check the link shared with you on WhatsApp.
          </p>
        </div>
      </div>
    );
  }

  const receiptSettings = {
    ...DEFAULT_RECEIPT_SETTINGS,
    ...(receipt.receiptSettings || {}),
  };

  const currency = receipt.currency || receiptSettings.currency || "LKR";
  const formatMoney = (amount: number) =>
    `${currency} ${Number(amount || 0).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  const dateObj = new Date(receipt.createdAt);
  const formattedDate = dateObj.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
  });
  const formattedTime = dateObj.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });

  const isLeftAligned = receiptSettings.alignment === "left";

  const handleThermalPrint = () => {
    printThermalElement("pos-digital-receipt-print-area", {
      paperWidth: receiptSettings.paperWidth || "80mm",
      fontSize: receiptSettings.fontSize || "normal",
      title: receipt.invoiceNumber,
    });
  };

  return (
    <div className="min-h-screen bg-[#07080d] text-white py-8 px-4 flex flex-col items-center">
      {/* Print Stylesheet matching 80mm/58mm physical thermal paper output */}
      <style
        dangerouslySetInnerHTML={{
          __html: buildInlineThermalPrintCss(
            "#pos-digital-receipt-print-area",
            receiptSettings.paperWidth || "80mm",
            receiptSettings.fontSize || "normal"
          ),
        }}
      />

      {/* Top Verification Badge & Print Bar */}
      <div className="no-print w-full max-w-[400px] mb-4 flex items-center justify-between gap-3 bg-[#11131a] border border-white/10 rounded-xl px-4 py-3 shadow-lg">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-white truncate">Official E-Receipt</div>
            <div className="text-[10px] text-white/50 truncate flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
              Verified by Skyfox POS
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={handleThermalPrint}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white transition-all cursor-pointer shrink-0"
        >
          <Printer className="w-3.5 h-3.5" />
          Print / PDF
        </button>
      </div>

      {/* Physical Thermal Receipt Paper Layout (Identical to ReceiptModal.tsx) */}
      <div className="w-full">
        <div
          id="pos-digital-receipt-print-area"
          style={{ backgroundColor: "#ffffff", color: "#000000" }}
          className={`mx-auto h-fit bg-white text-black rounded-xl p-4 shadow-2xl font-sans tabular-nums leading-snug transition-all ${
            receiptSettings.paperWidth === "58mm"
              ? "max-w-[250px] w-full text-[11px]"
              : "max-w-[320px] w-full text-[12px]"
          }`}
        >
          {/* Store Branding Header */}
          <div
            className={`border-b border-dashed border-black pb-3 mb-2.5 flex flex-col ${
              isLeftAligned ? "items-start text-left" : "items-center text-center"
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
                {receiptSettings.headerTitle || receipt.shopName}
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
                {[receiptSettings.phone, receiptSettings.email].filter(Boolean).join(" • ")}
              </p>
            )}

            {receiptSettings.taxNumber && (
              <p className="text-[11px] text-black font-bold mt-0.5">
                {receiptSettings.taxNumber}
              </p>
            )}

            {(receiptSettings.showBranchName || receiptSettings.showShopId) && (
              <p className="text-[10.5px] font-semibold text-black mt-0.5">
                {receiptSettings.showBranchName ? receipt.branchName : ""}
                {receiptSettings.showBranchName && receiptSettings.showShopId ? " • " : ""}
                {receiptSettings.showShopId ? `ID: ${receipt.shopId}` : ""}
              </p>
            )}
          </div>

          {/* Metadata Grid */}
          <div className="border-b border-dashed border-black pb-2.5 mb-2.5 space-y-1 text-[11.5px]">
            {receiptSettings.showInvoiceNumber && (
              <div className="thermal-row flex justify-between items-baseline gap-2">
                <span className="font-semibold text-black">Invoice #:</span>
                <span className="font-extrabold text-black shrink-0 whitespace-nowrap">
                  {receipt.invoiceNumber}
                </span>
              </div>
            )}
            {receiptSettings.showDate && (
              <div className="thermal-row flex justify-between items-baseline gap-2">
                <span className="font-semibold text-black">Date:</span>
                <span className="font-bold text-black shrink-0 whitespace-nowrap">
                  {formattedDate} {formattedTime}
                </span>
              </div>
            )}
            {receiptSettings.showCashierName && (
              <div className="thermal-row flex justify-between items-baseline gap-2">
                <span className="font-semibold text-black">Cashier:</span>
                <span className="font-bold text-black text-right">{receipt.cashierName}</span>
              </div>
            )}
            {receiptSettings.showPaymentMethod && (
              <div className="thermal-row flex justify-between items-baseline gap-2">
                <span className="font-semibold text-black">Payment:</span>
                <span className="font-extrabold uppercase text-black shrink-0 whitespace-nowrap">
                  {receipt.paymentMethod}
                </span>
              </div>
            )}
            {receiptSettings.showCustomerInfo && receipt.customerName && (
              <div className="thermal-row flex justify-between items-baseline gap-2">
                <span className="font-semibold text-black">Customer:</span>
                <span className="font-bold text-black text-right break-words">
                  {receipt.customerName}
                  {receipt.customerPhoneMasked ? ` (${receipt.customerPhoneMasked})` : ""}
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
              const productItems = receipt.items.filter((i) => i.lineType !== "service");
              const serviceItems = receipt.items.filter((i) => i.lineType === "service");
              const showSections = productItems.length > 0 && serviceItems.length > 0;

              const renderItemRow = (item: (typeof receipt.items)[number], idx: number) => (
                <div key={`${item.sku || item.name}-${idx}`} className="text-[12px]">
                  <div className="font-extrabold text-black leading-snug break-words">
                    {item.name}
                    {item.repairJobNumber ? ` (${item.repairJobNumber})` : ""}
                  </div>
                  {(receiptSettings.showItemVariant || receiptSettings.showItemSku) &&
                    (item.variant || item.sku) && (
                      <div className="text-[10.5px] font-semibold text-black leading-snug">
                        {receiptSettings.showItemVariant && item.variant ? item.variant : ""}
                        {receiptSettings.showItemVariant &&
                        item.variant &&
                        receiptSettings.showItemSku &&
                        item.sku &&
                        item.lineType !== "service"
                          ? " • "
                          : ""}
                        {receiptSettings.showItemSku && item.sku && item.lineType !== "service"
                          ? `SKU: ${item.sku}`
                          : ""}
                      </div>
                    )}
                  <div className="thermal-row flex justify-between items-baseline gap-2 mt-0.5 text-[11.5px] text-black">
                    <span className="font-semibold min-w-0">
                      {item.quantity} × {formatMoney(item.unitPrice)}
                      {item.originalUnitPrice && item.originalUnitPrice > item.unitPrice && (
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
                      {item.promotionDiscountLabel ? ` (${item.promotionDiscountLabel})` : ""}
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

              return receipt.items.map(renderItemRow);
            })()}
          </div>

          {/* Totals Breakdown */}
          <div className="border-b border-dashed border-black pb-2.5 mb-2.5 space-y-1 text-[11.5px]">
            <div className="thermal-row flex justify-between items-baseline gap-2 text-black">
              <span className="font-semibold">Subtotal</span>
              <span className="font-bold shrink-0 whitespace-nowrap">
                {formatMoney(receipt.subtotal)}
              </span>
            </div>

            {receiptSettings.showDiscount &&
              typeof receipt.promotionSavings === "number" &&
              receipt.promotionSavings > 0 && (
                <div className="thermal-row flex justify-between items-baseline gap-2 text-black font-bold">
                  <span>Promotional Savings</span>
                  <span className="shrink-0 whitespace-nowrap">
                    Saved {formatMoney(receipt.promotionSavings)}
                  </span>
                </div>
              )}

            {receiptSettings.showDiscount && receipt.discountAmount > 0 && (
              <div className="thermal-row flex justify-between items-baseline gap-2 text-black font-bold">
                <span>
                  Discount{receipt.discountLabel ? ` (${receipt.discountLabel})` : ""}
                </span>
                <span className="shrink-0 whitespace-nowrap">
                  -{formatMoney(receipt.discountAmount)}
                </span>
              </div>
            )}

            {receiptSettings.showTaxBreakdown && (
              <div className="thermal-row flex justify-between items-baseline gap-2 text-black">
                <span className="font-semibold">
                  {receipt.taxName || receiptSettings.taxName} ({receipt.taxRateDisplay}%)
                </span>
                <span className="font-bold shrink-0 whitespace-nowrap">
                  {formatMoney(receipt.taxAmount)}
                </span>
              </div>
            )}

            <div className="thermal-row flex justify-between items-baseline gap-2 text-[13px] font-black text-black pt-1.5 mt-1 border-t-[1.5px] border-black">
              <span className="whitespace-nowrap">
                TOTAL ({receipt.itemCount} {receipt.itemCount === 1 ? "item" : "items"})
              </span>
              <span className="shrink-0 whitespace-nowrap">
                {formatMoney(receipt.grandTotal)}
              </span>
            </div>
            {typeof receipt.advancePaidAmount === "number" && receipt.advancePaidAmount > 0 && (
              <>
                <div className="thermal-row flex justify-between items-baseline gap-2 text-[11.5px] font-bold text-black">
                  <span>Advance Paid</span>
                  <span className="shrink-0 whitespace-nowrap">
                    -{formatMoney(receipt.advancePaidAmount)}
                  </span>
                </div>
                <div className="thermal-row flex justify-between items-baseline gap-2 text-[12.5px] font-black text-black">
                  <span>BALANCE PAID</span>
                  <span className="shrink-0 whitespace-nowrap">
                    {formatMoney(
                      receipt.balanceCollected ??
                        Math.max(0, receipt.grandTotal - receipt.advancePaidAmount)
                    )}
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Cash Tendered / Change */}
          {receiptSettings.showTenderedAndChange &&
            receipt.paymentMethod.toLowerCase() === "cash" && (
              <div className="border-b border-dashed border-black pb-2.5 mb-2.5 space-y-1 text-[11.5px]">
                <div className="thermal-row flex justify-between items-baseline gap-2 text-black">
                  <span className="font-semibold">Cash Tendered</span>
                  <span className="font-bold shrink-0 whitespace-nowrap">
                    {formatMoney(receipt.cashReceived ?? receipt.grandTotal)}
                  </span>
                </div>
                <div className="thermal-row flex justify-between items-baseline gap-2 font-extrabold text-black">
                  <span>Change Due</span>
                  <span className="shrink-0 whitespace-nowrap">
                    {formatMoney(receipt.change ?? 0)}
                  </span>
                </div>
              </div>
            )}

          {/* Footer */}
          <div
            className={`pt-0.5 space-y-1 flex flex-col ${
              isLeftAligned ? "items-start text-left" : "items-center text-center"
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
                        width: i % 4 === 0 ? "2.5px" : i % 2 === 0 ? "1.5px" : "1px",
                      }}
                    />
                  ))}
                </div>
                <span className="text-[10.5px] font-bold tracking-[0.14em] text-black">
                  {receipt.invoiceNumber}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Action Bar */}
      <div className="no-print w-full max-w-[400px] mt-4 flex items-center justify-center">
        <button
          type="button"
          onClick={handleThermalPrint}
          className="w-full py-3 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-xs flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 transition-all cursor-pointer"
        >
          <Download className="w-4 h-4" />
          Download / Print Receipt
        </button>
      </div>
    </div>
  );
}
