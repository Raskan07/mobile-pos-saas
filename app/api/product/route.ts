/**
 * app/api/product/route.ts
 *
 * Protected POS Real-Data Product Barcode API:
 * - GET /api/product?code=<barcode>[&branchId=<branchId>]
 *     Looks up the real product under `shopId` + `branchId` (and `products/{code}`)
 *     using Firebase Admin SDK when configured or stateless Firestore REST API.
 *     Returns 200 JSON `{ id, code, name, price, currency, sku, barcode, stock, ... }`,
 *     400 for invalid code, 401 if unauthenticated, 404 for unknown code.
 * - GET /api/product?list=1[&branchId=<branchId>]
 *     Returns real products for the logged-in `shopId` + `branchId`.
 */

import { NextRequest, NextResponse } from "next/server";
import {
  SHOP_SESSION_COOKIE_NAME,
  verifyShopServerSessionToken,
} from "@/lib/auth/serverSession";
import { validateBarcodeCode } from "@/lib/scanner/barcodeScannerHelpers";
import {
  listShopBranchProductsServer,
  lookupShopProductByBarcodeServer,
} from "@/lib/services/firestoreServerRest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface AuthenticatedScannerActor {
  uid: string;
  shopId: string;
  branchId: string;
  authMethod: "firebase_id_token" | "shop_session";
}

function hasFirebaseAdminEnv(): boolean {
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim() ||
      (process.env.FIREBASE_PROJECT_ID?.trim() &&
        process.env.FIREBASE_CLIENT_EMAIL?.trim() &&
        process.env.FIREBASE_PRIVATE_KEY?.trim())
  );
}

async function authenticateProductRequest(
  request: NextRequest
): Promise<{ actor: AuthenticatedScannerActor | null; error?: string }> {
  const authHeader = request.headers.get("authorization");
  const cookieToken = request.cookies.get(SHOP_SESSION_COOKIE_NAME)?.value;
  const cookieSession = await verifyShopServerSessionToken(cookieToken);

  // 1. Verify Firebase Auth ID token (`Authorization: Bearer <idToken>`) via Firebase Admin SDK
  if (authHeader && hasFirebaseAdminEnv()) {
    const { verifyFirebaseBearerToken } = await import("@/lib/firebaseAdmin");
    const bearerResult = await verifyFirebaseBearerToken(authHeader);
    if (bearerResult.decoded) {
      const claims = bearerResult.decoded as Record<string, unknown>;
      const claimShopId = String(claims.shopId || cookieSession?.shopId || "")
        .trim()
        .toUpperCase();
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
    if (bearerResult.error && !bearerResult.error.includes("not configured")) {
      return { actor: null, error: bearerResult.error };
    }
  }

  // 2. Verify signed HttpOnly shop session cookie (Shop ID + Branch + Username + Password)
  if (cookieSession && cookieSession.realm === "SHOP_USER" && cookieSession.shopId) {
    return {
      actor: {
        uid: cookieSession.uid,
        shopId: cookieSession.shopId.trim().toUpperCase(),
        branchId: cookieSession.branchId || "main",
        authMethod: "shop_session",
      },
    };
  }

  return {
    actor: null,
    error:
      "Authentication required. Please sign in with your Shop ID, branch, and credentials.",
  };
}

export async function GET(request: NextRequest) {
  // 1. Enforce authentication -> 401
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

  // Optional: return real shop + branch product catalog for the scanner UI
  if (request.nextUrl.searchParams.get("list") === "1") {
    try {
      const products = await listShopBranchProductsServer(
        actor.shopId,
        effectiveBranchId
      );
      return NextResponse.json(
        {
          shopId: actor.shopId,
          branchId: effectiveBranchId,
          totalCount: products.length,
          products,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    } catch (err: unknown) {
      console.error("[API /api/product?list=1] Error:", err);
      return NextResponse.json(
        { error: "Unable to load shop products right now." },
        { status: 500 }
      );
    }
  }

  // 2. Validate barcode query parameter -> 400 on missing/invalid code
  const rawCode = request.nextUrl.searchParams.get("code");
  const validation = validateBarcodeCode(rawCode);
  if (!validation.valid) {
    return NextResponse.json(
      { error: validation.error || "Invalid barcode code." },
      { status: 400 }
    );
  }

  // 3. Look up real product in Firestore under shopId + branchId -> 200 or 404
  try {
    const product = await lookupShopProductByBarcodeServer(
      actor.shopId,
      effectiveBranchId,
      validation.code
    );

    if (!product) {
      return NextResponse.json(
        {
          error: `Unknown barcode "${validation.code}" in ${actor.shopId} (${effectiveBranchId}).`,
          code: validation.code,
          shopId: actor.shopId,
          branchId: effectiveBranchId,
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
