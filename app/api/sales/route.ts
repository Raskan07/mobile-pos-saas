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
  completeSaleWithServerStockValidation,
  StockShortageError,
} from "@/lib/services/saleServerService";
import type { CreateSaleInput } from "@/lib/types/sale";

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
