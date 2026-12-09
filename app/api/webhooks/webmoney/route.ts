import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/drizzle";
import { deposit } from "@/db/schema";
import { amountFromInvoiceRef, checkNotice, webmoneyEnabled, wmOrderNumber, type WmNotice } from "@/lib/webmoney";
import { creditConfirmedDeposit } from "@/lib/deposit-credit";

export const dynamic = "force-dynamic";

const text = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

// WebMoney Merchant's Result URL: a pre-request (answer exactly "YES" to let
// the customer pay), then the signed payment notification.
export async function POST(req: NextRequest) {
  if (!webmoneyEnabled()) return text("not configured", 500);
  const n: WmNotice = Object.fromEntries(new URLSearchParams(await req.text()));

  const paymentNo = n.LMI_PAYMENT_NO ?? "";
  const [dep] = /^\d{1,15}$/.test(paymentNo)
    ? await db.select().from(deposit).where(eq(deposit.plisioOrderNumber, wmOrderNumber(paymentNo))).limit(1)
    : [];
  if (!dep || dep.provider !== "webmoney") return text("Unknown order");

  const expected = amountFromInvoiceRef(dep.invoiceUrl);
  const amount = Number(n.LMI_PAYMENT_AMOUNT);
  const amountOk = expected != null && Number.isFinite(amount) && amount + 0.001 >= expected;

  if (n.LMI_PREREQUEST === "1") {
    // Anything but "YES" stops the payment and is shown to the customer.
    if (dep.status === "completed") return text("This order is already paid");
    if (!amountOk) return text("Wrong amount");
    return text("YES");
  }

  const problem = checkNotice(n);
  if (problem) {
    console.error("[WebMoney] notification refused", { paymentNo, problem });
    return text(problem, 400);
  }
  if (!amountOk) {
    console.error("[WebMoney] amount mismatch", { paymentNo, expected, paid: n.LMI_PAYMENT_AMOUNT });
    return text("amount mismatch", 400);
  }

  try {
    await creditConfirmedDeposit(dep, {
      provider: "WebMoney",
      txnId: n.LMI_SYS_TRANS_NO || paymentNo,
      metadata: { amountUsd: amount, wmInvoice: n.LMI_SYS_INVS_NO, payerPurse: n.LMI_PAYER_PURSE },
    });
    return text("YES");
  } catch (err) {
    console.error("[WebMoney] credit failed", err);
    return text("error", 500);
  }
}
