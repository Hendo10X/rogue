import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/drizzle";
import { deposit } from "@/db/schema";
import { getNowpaymentsPayment, nowpaymentsEnabled } from "@/lib/nowpayments";
import { creditConfirmedDeposit } from "@/lib/deposit-credit";

export const dynamic = "force-dynamic";

// POST /api/webhooks/nowpayments — NOWPayments' IPN. The body is only a hint:
// the payment is looked up on NOWPayments' API before anything is credited.
export async function POST(req: NextRequest) {
  if (!nowpaymentsEnabled()) return NextResponse.json({ error: "Not configured" }, { status: 500 });

  let body: { payment_id?: string | number; order_id?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!body.payment_id) return NextResponse.json({ error: "Missing payment_id" }, { status: 400 });

  let pay;
  try {
    pay = await getNowpaymentsPayment(body.payment_id);
  } catch (err) {
    console.error("[NOWPayments] lookup failed", err);
    // 5xx makes NOWPayments retry later.
    return NextResponse.json({ error: "Lookup failed" }, { status: 502 });
  }

  const orderId = pay.order_id ?? "";
  const [dep] = orderId
    ? await db.select().from(deposit).where(eq(deposit.plisioOrderNumber, orderId)).limit(1)
    : [];
  if (!dep || dep.provider !== "nowpayments") {
    console.error("[NOWPayments] no deposit for order", orderId);
    return NextResponse.json({ ok: true });
  }

  if (pay.payment_status === "failed" || pay.payment_status === "expired") {
    if (dep.status === "pending") {
      await db.update(deposit).set({ status: pay.payment_status }).where(eq(deposit.id, dep.id));
    }
    return NextResponse.json({ ok: true });
  }
  // waiting / confirming / confirmed / sending / partially_paid: not yet.
  if (pay.payment_status !== "finished") return NextResponse.json({ ok: true });

  try {
    await creditConfirmedDeposit(dep, {
      provider: "NOWPayments",
      txnId: String(pay.payment_id),
      metadata: { payCurrency: pay.pay_currency, actuallyPaid: pay.actually_paid, priceUsd: pay.price_amount },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[NOWPayments] credit failed", err);
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}
