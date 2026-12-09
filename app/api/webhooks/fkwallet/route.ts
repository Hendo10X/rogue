import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/drizzle";
import { deposit } from "@/db/schema";
import { amountFromPayUrl, fkwalletEnabled, readFkNotification, verifyFkNotification } from "@/lib/fkwallet";
import { creditConfirmedDeposit } from "@/lib/deposit-credit";

export const dynamic = "force-dynamic";

const text = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain" } });

// FreeKassa's payment notification for FKWallet deposits (set as the
// "notification URL" in the FreeKassa cabinet). Must answer plain "YES".
async function handle(params: URLSearchParams) {
  if (!fkwalletEnabled()) return text("not configured", 500);
  const n = readFkNotification(params);
  if (!verifyFkNotification(n)) {
    console.error("[FKWallet] bad signature", { order: n.orderId, merchant: n.merchantId });
    return text("bad sign", 400);
  }

  const [dep] = await db.select().from(deposit).where(eq(deposit.plisioOrderNumber, n.orderId)).limit(1);
  if (!dep || dep.provider !== "fkwallet") {
    console.error("[FKWallet] no deposit for order", n.orderId);
    return text("unknown order", 404);
  }
  if (dep.status === "completed") return text("YES");

  // The full RUB amount from the pay link we made must have been paid.
  const expected = amountFromPayUrl(dep.invoiceUrl);
  const paid = Number(n.amount);
  if (expected == null || !Number.isFinite(paid) || paid + 0.01 < expected) {
    console.error("[FKWallet] amount mismatch", { order: n.orderId, expected, paid: n.amount });
    return text("amount mismatch", 400);
  }

  try {
    await creditConfirmedDeposit(dep, {
      provider: "FKWallet",
      txnId: n.intid || n.orderId,
      metadata: { amountRub: paid, freekassaId: n.intid },
    });
    return text("YES");
  } catch (err) {
    console.error("[FKWallet] credit failed", err);
    return text("error", 500);
  }
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  const params = new URLSearchParams(req.nextUrl.search);
  // FreeKassa posts form data; accept JSON too, just in case.
  try {
    const parsed = raw.trim().startsWith("{") ? Object.entries(JSON.parse(raw) as Record<string, unknown>) : [...new URLSearchParams(raw)];
    for (const [k, v] of parsed) params.set(k, String(v));
  } catch {
    /* fall back to the query string */
  }
  return handle(params);
}

export async function GET(req: NextRequest) {
  return handle(req.nextUrl.searchParams);
}
