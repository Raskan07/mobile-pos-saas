/**
 * app/api/auth/shop/session/route.ts
 *
 * Server-side Shop User Authentication & HttpOnly Cookie Endpoint.
 *
 * Uses stateless server-side Firestore REST / Admin SDK lookup (`authenticateShopUserServer`)
 * so login is fast and reliable on Vercel Serverless (zero Firebase Web SDK stream hangs).
 */

import { NextRequest, NextResponse } from "next/server";
import {
  authenticateShopUserServer,
  ShopAuthError,
} from "@/lib/services/firestoreServerRest";
import {
  SHOP_SESSION_COOKIE_NAME,
  createShopServerSessionToken,
  verifyShopServerSessionToken,
  getSecureCookieOptions,
  isRequestHttps,
} from "@/lib/auth/serverSession";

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

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Invalid login request payload." },
        { status: 400 }
      );
    }

    const shopId = String(body.shopId || "").trim().toUpperCase();
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    const selectedBranchId = String(body.selectedBranchId || "main").trim();
    const selectedBranchName = String(body.selectedBranchName || "Main Branch").trim();

    if (!shopId || !username || !password) {
      return NextResponse.json(
        { error: "Shop ID, username, and password are required." },
        { status: 400 }
      );
    }

    const { user, shop, session } = await authenticateShopUserServer({
      shopId,
      usernameOrEmail: username,
      password,
      selectedBranchId,
      selectedBranchName,
    });

    const token = await createShopServerSessionToken({
      uid: user.uid,
      username: user.username,
      displayName: user.displayName || user.username,
      role: user.role || "cashier",
      shopId: shop.shopId,
      shopName: shop.shopName,
      branchId: selectedBranchId,
      branchName: selectedBranchName,
    });

    // Optional: mint a Firebase Custom Token ONLY when Firebase Admin env vars are present
    let firebaseCustomToken: string | undefined;
    if (hasFirebaseAdminEnv()) {
      try {
        const { getAdminAuth } = await import("@/lib/firebaseAdmin");
        const adminAuth = getAdminAuth();
        if (adminAuth) {
          firebaseCustomToken = await adminAuth.createCustomToken(user.uid, {
            shopId: shop.shopId,
            shopName: shop.shopName,
            branchId: selectedBranchId,
            branchName: selectedBranchName,
            role: user.role || "cashier",
            username: user.username,
          });
        }
      } catch (customTokenErr) {
        console.warn("[ShopSession] Could not mint Firebase custom token:", customTokenErr);
      }
    }

    const response = NextResponse.json(
      {
        authenticated: true,
        user,
        shop,
        session,
        ...(firebaseCustomToken ? { firebaseCustomToken } : {}),
      },
      { headers: { "Cache-Control": "no-store" } }
    );

    response.cookies.set(
      SHOP_SESSION_COOKIE_NAME,
      token,
      getSecureCookieOptions(undefined, isRequestHttps(request))
    );

    return response;
  } catch (err: unknown) {
    if (err instanceof ShopAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[ShopSession] Unexpected server authentication error:", err);
    const message =
      err instanceof Error
        ? err.message
        : "Authentication service temporarily unavailable. Please try again.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  const token = request.cookies.get(SHOP_SESSION_COOKIE_NAME)?.value;
  const verified = await verifyShopServerSessionToken(token);

  if (!verified || verified.realm !== "SHOP_USER") {
    return NextResponse.json({ authenticated: false }, { status: 401 });
  }

  return NextResponse.json(
    {
      authenticated: true,
      session: verified,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function DELETE(request: NextRequest) {
  const response = NextResponse.json(
    { authenticated: false, loggedOut: true },
    { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
  );
  response.cookies.set(SHOP_SESSION_COOKIE_NAME, "", {
    ...getSecureCookieOptions(0, isRequestHttps(request)),
    maxAge: 0,
    expires: new Date(0),
  });
  return response;
}
