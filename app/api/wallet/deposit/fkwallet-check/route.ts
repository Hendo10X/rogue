import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { and, desc, eq, gte } from "drizzle-orm";
import { auth } from "@/utils/auth";
import { db } from "@/db/drizzle";
import { deposit } from "@/db/schema";
import { creditConfirmedDeposit } from "@/lib/deposit-credit";
import { fetchFkHistory, findFkPayment, fkwalletEnabled, fkwalletPayTo, parseFkRef } from "@/lib/fkwallet";

/** Open FKWallet top-ups stay checkable for two days. */
const OPEN_FOR_MS = 48 * 3600_000;
/** Each top-up asks FKWallet at most once every 10 seconds (per server). */
const lastCheck = new Map<string, number>();

async function openDeposit(userId: string) {
  const [dep] = await db
    .select()
    .from(deposit)
    .where(
      and(
        eq(deposit.userId, userId),
        eq(deposit.provider, "fkwallet"),
        eq(deposit.status, "pending"),
        gte(deposit.createdAt, new Date(Date.now() - OPEN_FOR_MS)),
      ),
    )
    .orderBy(desc(deposit.createdAt))
    .limit(1);
  return dep ?? null;
}

function describe(dep: NonNullable<Awaited<ReturnType<typeof openDeposit>>>) {
  const ref = parseFkRef(dep.invoiceUrl);
  if (!ref) return null;
  return {
    depositId: dep.id,
    amount: Number(dep.amount),
    payTo: fkwalletPayTo(),
    payAmount: ref.amount.toFixed(2),
    payCurrency: ref.currency,
    sender: ref.sender,
  };
}

/** The customer's open FKWallet top-up, so the instructions survive a reload. */
export async function GET() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!fkwalletEnabled()) return NextResponse.json({ open: null });
  const dep = await openDeposit(session.user.id);
  return NextResponse.json({ open: dep ? describe(dep) : null });
}

/** "I've paid": look for the transfer in our FKWallet history and credit it once. */
export async function POST(req: NextRequest) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!fkwalletEnabled()) return NextResponse.json({ error: "FKWallet isn't available right now." }, { status: 400 });

  const body = (await req.json().catch(() => ({}))) as { depositId?: string };
  const [dep] = await db
    .select()
    .from(deposit)
    .where(and(eq(deposit.id, String(body.depositId ?? "")), eq(deposit.userId, session.user.id), eq(deposit.provider, "fkwallet")))
    .limit(1);
  if (!dep) return NextResponse.json({ error: "We couldn't find that top-up. Start a new one." }, { status: 404 });
  if (dep.status === "completed") return NextResponse.json({ status: "credited", amount: Number(dep.amount) });
  if (dep.status !== "pending" || Date.now() - new Date(dep.createdAt).getTime() > OPEN_FOR_MS) {
    return NextResponse.json({ error: "This top-up has expired. If you already paid, contact support with your wallet number." }, { status: 410 });
  }
  const ref = parseFkRef(dep.invoiceUrl);
  if (!ref) return NextResponse.json({ error: "We couldn't read that top-up. Start a new one." }, { status: 400 });

  const now = Date.now();
  if (now - (lastCheck.get(dep.id) ?? 0) < 10_000) {
    return NextResponse.json({ status: "waiting", retryInSeconds: 10 });
  }
  lastCheck.set(dep.id, now);

  let items;
  try {
    const created = new Date(dep.createdAt);
    items = await fetchFkHistory(new Date(created.getTime() - 86400_000), new Date(now + 86400_000));
  } catch (err) {
    console.error("[FKWallet] history failed", err);
    return NextResponse.json({ error: "We couldn't reach FKWallet. Try again in a minute." }, { status: 502 });
  }

  // Transfers already used for other top-ups.
  const used = new Set(
    (
      await db
        .select({ txn: deposit.plisioTxnId })
        .from(deposit)
        .where(and(eq(deposit.provider, "fkwallet"), eq(deposit.status, "completed")))
        .orderBy(desc(deposit.completedAt))
        .limit(500)
    )
      .map((r: { txn: string | null }) => r.txn)
      .filter(Boolean) as string[],
  );
  const match = findFkPayment(items, { ...ref, createdAt: new Date(dep.createdAt) }, (id) => used.has(id));
  if (!match) return NextResponse.json({ status: "waiting" });

  await creditConfirmedDeposit(dep, {
    provider: "FKWallet",
    txnId: match.txnId,
    metadata: { paid: match.amount, currency: ref.currency, sender: ref.sender },
  });
  return NextResponse.json({ status: "credited", amount: Number(dep.amount) });
}

/** Cancel: closes the customer's open FKWallet top-up so the page goes back to normal. */
export async function DELETE(req: NextRequest) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { depositId?: string };
  await db
    .update(deposit)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(deposit.id, String(body.depositId ?? "")),
        eq(deposit.userId, session.user.id),
        eq(deposit.provider, "fkwallet"),
        eq(deposit.status, "pending"),
      ),
    );
  return NextResponse.json({ ok: true });
}
