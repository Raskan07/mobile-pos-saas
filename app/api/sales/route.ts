/**
 * app/api/sales/route.ts
 *
 * POST /api/sales
 * Authoritative server-side sale checkout endpoint.
 * - Derives `shopId` & cashier identity strictly from the signed HttpOnly `skyfox_shop_session` cookie.
 * - Re-checks live Firestore stock inside a Firestore transaction before deducting anything.
 * - Respects the shop/branch `allowNegativeStock` setting stored in Firestore (default: false).
 * - Rejects oversells with HTTP 409 and a clear error naming the short item(s) and available quantity.
 */

import { NextRequest, NextResponse } from "next/server";
import { resolveRequestActor, ApiAuthError } from "@/lib/auth/requestAuth";
import {
  SHOP_SESSION_COOKIE_NAME,
  verifyShopServerSessionToken,
} from "@/lib/auth/serverSession";
import {
  completeSaleWithServerStockValidation,
  StockShortageError,
} from "@/lib/services/saleServerService";
import { listShopBranchSalesServer } from "@/lib/services/firestoreServerRest";
import type { CreateSaleInput } from "@/lib/types/sale";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function hasFirebaseAdminEnv(): boolean {
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim() ||
      (process.env.FIREBASE_PROJECT_ID?.trim() &&
        process.env.FIREBASE_CLIENT_EMAIL?.trim() &&
        process.env.FIREBASE_PRIVATE_KEY?.trim())
  );
}

/**
 * GET /api/sales[?branchId=<branchId>&limit=<number>]
 * Lists real POS bills strictly scoped to the authenticated user's shopId & branch.
 */
export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  const cookieToken = request.cookies.get(SHOP_SESSION_COOKIE_NAME)?.value;
  const cookieSession = await verifyShopServerSessionToken(cookieToken);

  let shopId = "";
  let defaultBranchId = "main";

  if (authHeader && hasFirebaseAdminEnv()) {
    const { verifyFirebaseBearerToken } = await import("@/lib/firebaseAdmin");
    const bearer = await verifyFirebaseBearerToken(authHeader);
    if (bearer.decoded) {
      const claims = bearer.decoded as Record<string, unknown>;
      shopId = String(claims.shopId || cookieSession?.shopId || "")
        .trim()
        .toUpperCase();
      defaultBranchId = String(
        claims.branchId || cookieSession?.branchId || "main"
      ).trim();
    }
  }

  if (!shopId && cookieSession && cookieSession.realm === "SHOP_USER" && cookieSession.shopId) {
    shopId = cookieSession.shopId.trim().toUpperCase();
    defaultBranchId = cookieSession.branchId || "main";
  }

  if (!shopId) {
    return NextResponse.json(
      { error: "Authentication required. Please sign in to view bills." },
      { status: 401 }
    );
  }

  const requestedBranch = request.nextUrl.searchParams.get("branchId")?.trim();
  const effectiveBranchId = requestedBranch || defaultBranchId || "main";
  const rawLimit = Number(request.nextUrl.searchParams.get("limit") || 200);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 200;

  try {
    const sales = await listShopBranchSalesServer(shopId, effectiveBranchId, limit);
    return NextResponse.json(
      {
        shopId,
        branchId: effectiveBranchId,
        totalCount: sales.length,
        sales,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    console.error("[API GET /api/sales] Error:", err);
    return NextResponse.json(
      { error: "Unable to load bills right now. Please try again." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as Partial<CreateSaleInput> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid sale request payload." }, { status: 400 });
    }

    const actor = await resolveRequestActor(request, body.shopId);

    const payload: CreateSaleInput = {
      ...(body as CreateSaleInput),
      shopId: actor.shopId,
      shopName: body.shopName || actor.shopName,
      branchId:
        body.branchId && body.branchId !== "ALL"
          ? body.branchId
          : actor.branchId || "main",
      branchName: body.branchName || "Main Branch",
      cashier: {
        userId: body.cashier?.userId || actor.userId,
        username: body.cashier?.username || actor.username,
        displayName: body.cashier?.displayName || actor.displayName,
        role: body.cashier?.role || actor.role,
        permissions: body.cashier?.permissions || [],
      },
    };

    const result = await completeSaleWithServerStockValidation(actor.shopId, payload);

    return NextResponse.json(
      {
        sale: result.sale,
        updatedStocks: result.updatedStocks,
        allowNegativeStock: result.allowNegativeStock,
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    if (err instanceof StockShortageError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          shortages: err.shortages,
        },
        { status: 409 }
      );
    }
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "Failed to complete sale.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
