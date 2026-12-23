/**
 * app/api/repairs/parts/route.ts
 *
 * POST   /api/repairs/parts — Atomically reserves stock for a repair job.
 * DELETE /api/repairs/parts — Atomically releases a reserved part back to branch stock.
 */

import { NextRequest, NextResponse } from "next/server";
import { resolveRequestActor, ApiAuthError } from "@/lib/auth/requestAuth";
import {
  reservePartForRepairJob,
  releaseReservedPartFromRepairJob,
  isRepairManagerRole,
} from "@/lib/services/repairReservationService";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as {
      shopId?: string;
      branchId?: string;
      ticketId?: string;
      productId?: string;
      variantId?: string;
      variantLabel?: string;
      productName?: string;
      sku?: string;
      quantity?: number;
      unitCost?: number;
      unitSellingPrice?: number;
      notes?: string;
      allowManagerOverride?: boolean;
    } | null;

    if (!body || !body.ticketId || !body.productId) {
      return NextResponse.json(
        { error: "ticketId and productId are required." },
        { status: 400 }
      );
    }

    const actor = await resolveRequestActor(request, body.shopId);
    const allowManagerOverride =
      Boolean(body.allowManagerOverride) && isRepairManagerRole(actor.role);

    const res = await reservePartForRepairJob(
      actor.shopId,
      body.branchId || actor.branchId || "main",
      body.ticketId,
      {
        userId: actor.userId,
        username: actor.username,
        role: actor.role,
        displayName: actor.displayName,
      },
      {
        productId: body.productId,
        variantId: body.variantId,
        variantLabel: body.variantLabel,
        productName: body.productName || "Spare Part",
        sku: body.sku || "",
        quantity: Number(body.quantity) || 1,
        unitCost: Number(body.unitCost) || 0,
        unitSellingPrice: Number(body.unitSellingPrice) || 0,
        notes: body.notes,
      },
      { allowManagerOverride }
    );

    return NextResponse.json(res, { status: 201 });
  } catch (err: unknown) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "Failed to reserve repair part.";
    const status = /available stock|0 available|cannot be reserved/i.test(message) ? 409 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as {
      shopId?: string;
      branchId?: string;
      ticketId?: string;
      partUsageId?: string;
    } | null;

    if (!body || !body.ticketId || !body.partUsageId) {
      return NextResponse.json(
        { error: "ticketId and partUsageId are required." },
        { status: 400 }
      );
    }

    const actor = await resolveRequestActor(request, body.shopId);
    await releaseReservedPartFromRepairJob(
      actor.shopId,
      body.branchId || actor.branchId || "main",
      body.ticketId,
      body.partUsageId,
      {
        userId: actor.userId,
        username: actor.username,
        role: actor.role,
        displayName: actor.displayName,
      }
    );

    return NextResponse.json({ released: true });
  } catch (err: unknown) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "Failed to release repair part.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
