/**
 * app/api/stock/negative/route.ts
 *
 * GET  /api/stock/negative?branchId=...  — Lists all products/variants with stock < 0 for owner review.
 * POST /api/stock/negative               — Applies an owner-confirmed physical quantity (>= 0) to one item.
 */

import { NextRequest, NextResponse } from "next/server";
import { resolveRequestActor, ApiAuthError } from "@/lib/auth/requestAuth";
import {
  fetchNegativeStockItems,
  reconcileNegativeStockItem,
} from "@/lib/services/stockSettingsService";

export async function GET(request: NextRequest) {
  try {
    const requestedShopId = request.nextUrl.searchParams.get("shopId");
    const branchId = request.nextUrl.searchParams.get("branchId") || undefined;
    const actor = await resolveRequestActor(request, requestedShopId);

    const items = await fetchNegativeStockItems(actor.shopId, branchId);
    return NextResponse.json({ items });
  } catch (err: unknown) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message =
      err instanceof Error ? err.message : "Failed to scan negative-stock items.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as {
      shopId?: string;
      productId?: string;
      variantId?: string;
      confirmedQuantity?: number;
      reason?: string;
    } | null;

    if (!body || !body.productId) {
      return NextResponse.json({ error: "productId is required." }, { status: 400 });
    }
    if (
      body.confirmedQuantity === undefined ||
      body.confirmedQuantity === null ||
      !Number.isFinite(Number(body.confirmedQuantity)) ||
      Number(body.confirmedQuantity) < 0
    ) {
      return NextResponse.json(
        { error: "Please enter a valid physical quantity (0 or greater)." },
        { status: 400 }
      );
    }

    const actor = await resolveRequestActor(request, body.shopId);
    const cleanRole = (actor.role || "").toLowerCase();
    if (
      actor.kind !== "super_admin" &&
      cleanRole !== "admin" &&
      cleanRole !== "manager" &&
      cleanRole !== "owner"
    ) {
      return NextResponse.json(
        { error: "Only shop administrators or managers can reconcile negative stock." },
        { status: 403 }
      );
    }

    const result = await reconcileNegativeStockItem({
      shopId: actor.shopId,
      productId: body.productId,
      variantId: body.variantId,
      confirmedQuantity: Number(body.confirmedQuantity),
      reason: body.reason,
      user: {
        userId: actor.userId,
        username: actor.username,
        role: actor.role,
        displayName: actor.displayName,
      },
    });

    return NextResponse.json({ updated: true, ...result });
  } catch (err: unknown) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message =
      err instanceof Error ? err.message : "Failed to reconcile negative stock item.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
