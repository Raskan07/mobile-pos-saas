/**
 * app/api/stock/settings/route.ts
 *
 * GET /api/stock/settings?branchId=...
 * PUT /api/stock/settings
 *
 * Shop-scoped Stock Settings API ("Allow negative stock", off by default).
 */

import { NextRequest, NextResponse } from "next/server";
import { resolveRequestActor, ApiAuthError } from "@/lib/auth/requestAuth";
import {
  fetchEffectiveStockSettings,
  saveStockSettings,
} from "@/lib/services/stockSettingsService";

export async function GET(request: NextRequest) {
  try {
    const requestedShopId = request.nextUrl.searchParams.get("shopId");
    const branchId = request.nextUrl.searchParams.get("branchId") || undefined;
    const actor = await resolveRequestActor(request, requestedShopId);

    const data = await fetchEffectiveStockSettings(
      actor.shopId,
      branchId || actor.branchId
    );
    return NextResponse.json(data);
  } catch (err: unknown) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "Failed to load stock settings.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as {
      shopId?: string;
      branchId?: string;
      scope?: "shop" | "branch";
      allowNegativeStock?: boolean;
    } | null;

    if (!body || typeof body.allowNegativeStock !== "boolean") {
      return NextResponse.json(
        { error: "allowNegativeStock (boolean) is required." },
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
        { error: "Only shop administrators or managers can change Stock Settings." },
        { status: 403 }
      );
    }

    const saved = await saveStockSettings({
      shopId: actor.shopId,
      branchId: body.branchId || actor.branchId,
      scope: body.scope === "branch" ? "branch" : "shop",
      allowNegativeStock: body.allowNegativeStock,
      updatedBy: actor.displayName || actor.username,
    });

    return NextResponse.json({ settings: saved });
  } catch (err: unknown) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "Failed to save stock settings.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
