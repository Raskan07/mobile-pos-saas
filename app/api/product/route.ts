/**
 * app/api/product/route.ts
 *
 * GET /api/product?code=<barcode>[&branchId=<branchId>]
 *
 * Protected POS Barcode Lookup API:
 * - Authenticates via Firebase Authentication ID Token (`Authorization: Bearer <idToken>`)
 *   verified with Firebase Admin SDK, OR via the signed HttpOnly `skyfox_shop_session` cookie.
 * - Validates `code` query parameter (400 for missing/invalid code).
 * - Reads Firestore `products/{code}` (plus shop & branch scoped catalog lookups by doc ID,
 *   barcode, SKU, or variant barcode/SKU) using Firebase Admin SDK (with Firestore SDK fallback
 *   when local Admin credentials are not yet configured).
 * - Enforces strict multi-tenant `shopId` isolation.
 * - Returns `{ id, code, name, price, currency, ... }` as JSON (200) or 404 for unknown codes.
 */

import { NextRequest, NextResponse } from "next/server";
import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { db as clientDb } from "@/lib/firebase";
import { getAdminDb, verifyFirebaseBearerToken } from "@/lib/firebaseAdmin";
import {
  SHOP_SESSION_COOKIE_NAME,
  verifyShopServerSessionToken,
} from "@/lib/auth/serverSession";
import { normalizeShopId } from "@/lib/services/shopAuthService";
import {
  validateBarcodeCode,
  type ScannedProductDTO,
} from "@/lib/scanner/barcodeScannerHelpers";
import type { ProductItem, ProductVariant } from "@/lib/types/catalog";

export const runtime = "nodejs";

interface AuthenticatedScannerActor {
  uid: string;
  shopId: string;
  branchId: string;
  authMethod: "firebase_id_token" | "shop_session";
}

async function authenticateProductRequest(
  request: NextRequest
): Promise<{ actor: AuthenticatedScannerActor | null; error?: string }> {
  const authHeader = request.headers.get("authorization");
  const cookieToken = request.cookies.get(SHOP_SESSION_COOKIE_NAME)?.value;

  const [bearerResult, cookieSession] = await Promise.all([
    verifyFirebaseBearerToken(authHeader),
    verifyShopServerSessionToken(cookieToken),
  ]);

  // 1. If a Firebase Bearer ID token was supplied, verify it with Firebase Admin SDK
  if (bearerResult.present) {
    if (bearerResult.decoded) {
      const claims = bearerResult.decoded as Record<string, unknown>;
      const claimShopId = normalizeShopId(
        String(claims.shopId || cookieSession?.shopId || "")
      );
      const claimBranchId = String(
        claims.branchId || cookieSession?.branchId || "main"
      ).trim();

      return {
        actor: {
          uid: bearerResult.decoded.uid,
          shopId: claimShopId,
          branchId: claimBranchId || "main",
          authMethod: "firebase_id_token",
        },
      };
    }

    // If Admin SDK is configured and the token itself is invalid, always reject 401
    if (
      bearerResult.error &&
      !bearerResult.error.includes("not configured")
    ) {
      return { actor: null, error: bearerResult.error };
    }
  }

  // 2. Fall back to signed HttpOnly shop session cookie (Shop ID + Branch + Username + Password)
  if (cookieSession && cookieSession.realm === "SHOP_USER" && cookieSession.shopId) {
    return {
      actor: {
        uid: cookieSession.uid,
        shopId: normalizeShopId(cookieSession.shopId),
        branchId: cookieSession.branchId || "main",
        authMethod: "shop_session",
      },
    };
  }

  return {
    actor: null,
    error:
      bearerResult.error ||
      "Authentication required. Please sign in with your Shop ID, branch, and credentials.",
  };
}

function matchesCode(candidate: unknown, code: string): boolean {
  if (typeof candidate !== "string") return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  return trimmed === code || trimmed.toLowerCase() === code.toLowerCase();
}

function buildProductDto(
  id: string,
  code: string,
  raw: Record<string, unknown>,
  matchedVariant?: ProductVariant,
  fallbackBranchId?: string
): ScannedProductDTO {
  const basePrice = Number(raw.sellingPrice ?? raw.price ?? 0) || 0;
  const price =
    matchedVariant && typeof matchedVariant.sellingPrice === "number"
      ? matchedVariant.sellingPrice
      : basePrice;
  const variantLabel = matchedVariant
    ? [matchedVariant.size, matchedVariant.color].filter(Boolean).join(" / ") ||
      matchedVariant.sku
    : undefined;
  const rawStock = matchedVariant
    ? Number(matchedVariant.stockQuantity ?? 0)
    : Number(raw.stockQuantity ?? raw.stock ?? 0);
  const rawReserved = matchedVariant
    ? Number(matchedVariant.reservedQuantity ?? 0)
    : Number(raw.reservedQuantity ?? 0);
  const costPrice =
    matchedVariant && typeof matchedVariant.costPrice === "number"
      ? matchedVariant.costPrice
      : Number(raw.costPrice ?? 0) || 0;

  return {
    id,
    code,
    name: String(raw.name || "Unnamed Product"),
    price: Math.round(price * 100) / 100,
    currency: String(raw.currency || "LKR"),
    sku: matchedVariant?.sku || (raw.sku ? String(raw.sku) : undefined),
    barcode:
      matchedVariant?.barcode || (raw.barcode ? String(raw.barcode) : code),
    stock: Math.max(0, rawStock - Math.max(0, rawReserved)),
    costPrice,
    categoryName: raw.categoryName ? String(raw.categoryName) : undefined,
    brand: raw.brand ? String(raw.brand) : undefined,
    imageUrl: raw.imageUrl
      ? String(raw.imageUrl)
      : Array.isArray(raw.images) && typeof raw.images[0] === "string"
      ? raw.images[0]
      : undefined,
    ...(matchedVariant ? { variantId: matchedVariant.id, variantLabel } : {}),
    shopId: raw.shopId ? normalizeShopId(String(raw.shopId)) : undefined,
    branchId: raw.branchId ? String(raw.branchId) : fallbackBranchId,
  };
}

function matchProductCandidate(
  id: string,
  raw: Record<string, unknown>,
  code: string,
  expectedShopId: string,
  fallbackBranchId: string
): ScannedProductDTO | null {
  const docShopId = raw.shopId ? normalizeShopId(String(raw.shopId)) : "";
  if (expectedShopId && docShopId && docShopId !== expectedShopId) {
    return null;
  }

  // Check exact variant barcode / SKU first so variant-specific scans get exact variant price
  const variants = Array.isArray(raw.variants) ? (raw.variants as ProductVariant[]) : [];
  const matchedVariant = variants.find(
    (v) => matchesCode(v.barcode, code) || matchesCode(v.sku, code) || matchesCode(v.id, code)
  );
  if (matchedVariant) {
    return buildProductDto(id, code, raw, matchedVariant, fallbackBranchId);
  }

  if (
    matchesCode(id, code) ||
    matchesCode(raw.barcode, code) ||
    matchesCode(raw.sku, code)
  ) {
    return buildProductDto(id, code, raw, undefined, fallbackBranchId);
  }

  return null;
}

async function lookupProductWithAdminSdk(
  code: string,
  shopId: string,
  branchId: string
): Promise<ScannedProductDTO | null> {
  const adminDb = getAdminDb();
  if (!adminDb) return null;

  // 1. Direct document lookup: products/{code} (per guide specification)
  const directSnap = await adminDb.collection("products").doc(code).get();
  if (directSnap.exists) {
    const raw = directSnap.data() as Record<string, unknown>;
    const docShopId = raw.shopId ? normalizeShopId(String(raw.shopId)) : "";
    if (!shopId || !docShopId || docShopId === shopId) {
      return buildProductDto(directSnap.id, code, raw, undefined, branchId);
    }
  }

  if (!shopId) return null;

  // 2. Branch-scoped product catalog: shops/{shopId}/branches/{branchId}/products
  if (branchId && branchId !== "ALL") {
    const branchCol = adminDb
      .collection("shops")
      .doc(shopId)
      .collection("branches")
      .doc(branchId)
      .collection("products");

    const branchDirect = await branchCol.doc(code).get();
    if (branchDirect.exists) {
      return buildProductDto(
        branchDirect.id,
        code,
        branchDirect.data() as Record<string, unknown>,
        undefined,
        branchId
      );
    }

    const branchSnap = await branchCol.get();
    for (const d of branchSnap.docs) {
      const matched = matchProductCandidate(
        d.id,
        d.data() as Record<string, unknown>,
        code,
        shopId,
        branchId
      );
      if (matched) return matched;
    }
  }

  // 3. Shop-scoped product catalog: shops/{shopId}/products
  const shopCol = adminDb.collection("shops").doc(shopId).collection("products");
  const shopDirect = await shopCol.doc(code).get();
  if (shopDirect.exists) {
    return buildProductDto(
      shopDirect.id,
      code,
      shopDirect.data() as Record<string, unknown>,
      undefined,
      branchId
    );
  }

  const shopSnap = await shopCol.get();
  for (const d of shopSnap.docs) {
    const matched = matchProductCandidate(
      d.id,
      d.data() as Record<string, unknown>,
      code,
      shopId,
      branchId
    );
    if (matched) return matched;
  }

  // 4. Root products filtered strictly by shopId
  const rootSnap = await adminDb
    .collection("products")
    .where("shopId", "==", shopId)
    .get();
  for (const d of rootSnap.docs) {
    const matched = matchProductCandidate(
      d.id,
      d.data() as Record<string, unknown>,
      code,
      shopId,
      branchId
    );
    if (matched) return matched;
  }

  return null;
}

async function lookupProductWithClientSdkFallback(
  code: string,
  shopId: string,
  branchId: string
): Promise<ScannedProductDTO | null> {
  // 1. Direct products/{code}
  try {
    const directSnap = await getDoc(doc(clientDb, "products", code));
    if (directSnap.exists()) {
      const raw = directSnap.data() as Record<string, unknown>;
      const docShopId = raw.shopId ? normalizeShopId(String(raw.shopId)) : "";
      if (!shopId || !docShopId || docShopId === shopId) {
        return buildProductDto(directSnap.id, code, raw, undefined, branchId);
      }
    }
  } catch {
    // proceed to shop-scoped lookup
  }

  if (!shopId) return null;

  // 2. Branch-scoped products
  if (branchId && branchId !== "ALL") {
    try {
      const branchSnap = await getDocs(
        collection(clientDb, "shops", shopId, "branches", branchId, "products")
      );
      for (const d of branchSnap.docs) {
        const matched = matchProductCandidate(
          d.id,
          d.data() as Record<string, unknown>,
          code,
          shopId,
          branchId
        );
        if (matched) return matched;
      }
    } catch {
      // proceed
    }
  }

  // 3. Shop-scoped products
  try {
    const shopSnap = await getDocs(collection(clientDb, "shops", shopId, "products"));
    for (const d of shopSnap.docs) {
      const matched = matchProductCandidate(
        d.id,
        d.data() as Record<string, unknown>,
        code,
        shopId,
        branchId
      );
      if (matched) return matched;
    }
  } catch {
    // proceed
  }

  // 4. Root products filtered strictly by shopId
  try {
    const rootSnap = await getDocs(
      query(collection(clientDb, "products"), where("shopId", "==", shopId))
    );
    for (const d of rootSnap.docs) {
      const matched = matchProductCandidate(
        d.id,
        d.data() as Record<string, unknown>,
        code,
        shopId,
        branchId
      );
      if (matched) return matched;
    }
  } catch {
    // ignore
  }

  return null;
}

export async function GET(request: NextRequest) {
  // 1. Validate barcode query parameter -> 400 on invalid/missing code
  const rawCode = request.nextUrl.searchParams.get("code");
  const validation = validateBarcodeCode(rawCode);
  if (!validation.valid) {
    return NextResponse.json(
      { error: validation.error || "Invalid barcode code." },
      { status: 400 }
    );
  }

  // 2. Enforce authentication (Firebase Auth ID token or signed shop session) -> 401
  const { actor, error: authError } = await authenticateProductRequest(request);
  if (!actor) {
    return NextResponse.json(
      { error: authError || "Unauthorized." },
      { status: 401 }
    );
  }

  const requestedBranch = request.nextUrl.searchParams.get("branchId")?.trim();
  const effectiveBranchId =
    requestedBranch && requestedBranch !== "ALL"
      ? requestedBranch
      : actor.branchId || "main";

  try {
    const adminDb = getAdminDb();
    const product = adminDb
      ? await lookupProductWithAdminSdk(validation.code, actor.shopId, effectiveBranchId)
      : await lookupProductWithClientSdkFallback(
          validation.code,
          actor.shopId,
          effectiveBranchId
        );

    if (!product) {
      return NextResponse.json(
        {
          error: `Unknown barcode "${validation.code}". No matching product found in this shop.`,
          code: validation.code,
        },
        { status: 404 }
      );
    }

    return NextResponse.json(product, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err: unknown) {
    console.error("[API /api/product] Lookup error:", err);
    return NextResponse.json(
      { error: "Unable to look up product right now. Please try again." },
      { status: 500 }
    );
  }
}
