/**
 * app/shop/dashboard/posData.ts
 *
 * Types for POS Billing Workspace.
 * All mock items have been removed in favor of live Firebase Firestore products.
 */

import type { ProductVariant } from "@/lib/types/catalog";
import type { BillLineType } from "@/lib/types/serviceCatalogue";

export type { BillLineType };

export interface Product {
  id: string;
  name: string;
  specs: string;
  price: number;
  category: string;
  categoryName?: string;
  subcategoryId?: string;
  barcode: string;
  stock: number;
  /** Units currently reserved for open repair jobs (sellable = stock - reservedStock) */
  reservedStock?: number;
  badge?: string;
  imageUrl?: string;
  // Snapshot enrichment fields
  sku?: string;
  costPrice?: number;
  unit?: string;
  brand?: string;
  brandId?: string;
  variant?: string;
  variantId?: string;
  hasVariants?: boolean;
  variants?: ProductVariant[];
}

export interface CartItem {
  /** Explicit bill line type: "product" (touches stock) or "service" (never touches stock) */
  lineType?: BillLineType;
  /** Explicit unique line key for custom/repair/service lines */
  lineKey?: string;
  product: Product;
  quantity: number;
  customPrice?: number;
  variant?: string;
  variantId?: string;
  /** Per-line tax/SST setting (always true by default for products; configurable per service) */
  taxable?: boolean;
  /** Optional link to Service Catalogue entry */
  serviceId?: string;
  estimatedDurationMinutes?: number;
  /** Optional link to a Repair Job when added via "Add to Bill" */
  repairJobId?: string;
  repairJobNumber?: string;
  /** Links a product line to a specific reserved repair part usage record */
  repairPartUsageId?: string;
  /** Optional Repair Parts Stock item linked to a Service Catalogue line */
  linkedRepairPartId?: string;
  linkedRepairPartName?: string;
  linkedRepairPartSku?: string;
  linkedRepairPartQty?: number;
  /** True when billed at LKR 0 under a warranty return */
  isWarrantyZero?: boolean;
  /** Per-line discount setting (when billing discount scope is "item") */
  itemDiscountType?: "percentage" | "fixed";
  itemDiscountValue?: number;
}

export interface LinkedRepairJobInBill {
  jobId: string;
  jobNumber: string;
  deviceLabel: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  advancePaid: number;
  isWarrantyRework?: boolean;
}

export interface DiscountSetting {
  type: "percentage" | "fixed";
  value: number;
  /** "group" = bill-wide group discount, "item" = each line discount */
  scope?: "group" | "item";
}

export function getCartLineKey(
  productId: string,
  variantId?: string,
  explicitLineKey?: string
): string {
  if (explicitLineKey) return explicitLineKey;
  return variantId ? `${productId}__${variantId}` : productId;
}
