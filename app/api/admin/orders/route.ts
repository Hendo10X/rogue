import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";
import { cookies } from "next/headers";
import { db } from "@/db/drizzle";
import { order, listing, supplier, user, boostingOrder, proxyOrder, otpOrder } from "@/db/schema";
import { appLabel } from "@/lib/otp/labels";
import { countryLabel } from "@/lib/otp/catalog";
import { boostingProgress, refreshOpenBoostingOrders } from "@/lib/boosting/refresh";
import { supplierLabel } from "@/lib/boosting/provider";
import { providerOf } from "@/lib/otp/provider";
import { eq, desc, sql } from "drizzle-orm";
import { verifyAdminSession } from "@/lib/admin-auth";

async function requireAdmin() {
  const cookieStore = await cookies();
  const token = cookieStore.get("admin_session")?.value;
  if (!token) return null;
  return verifyAdminSession(token);
}

/** "%term%" for ILIKE, with the term's own % and _ taken literally. */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export async function GET(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // ?q=: search every order (not just the latest 200) by Order ID, our id,
  // customer email, product or link, so an ID a customer pastes is always found.
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 100);
  const like = q.length >= 3 ? likePattern(q) : null;
  const emailMatch = (userIdCol: unknown) =>
    sql`${userIdCol} in (select u.id from "user" u where u.email ilike ${like})`;

  // So failing boosting orders and progress are current when the admin looks.
  if (!like) await refreshOpenBoostingOrders(25).catch((err) => console.error("[Admin orders] boosting refresh failed", err));

  const [marketplaceRows, boostingOrders] = await Promise.all([
    db
      .select({
        id: order.id,
        userId: order.userId,
        userEmail: user.email,
        status: order.status,
        amount: order.amount,
        currency: order.currency,
        quantity: order.quantity,
        createdAt: order.createdAt,
        title: listing.title,
        supplierName: supplier.name,
        // Bought through the public Rogue API (key attached, or older orders tagged via=api).
        viaApi: sql<boolean>`(${order.apiKeyId} IS NOT NULL OR (${order.metadata} ->> 'via') = 'api')`,
        // Why the supplier rejected it (saved by the API buy route), so a failed order isn't a mystery.
        failReason: sql<string | null>`(${order.metadata} ->> 'error')`,
        // The supplier's own transaction id (e.g. AcctShop's trans_id), so an order matches their records.
        supplierTxnId: sql<string | null>`(select so.external_id from supplier_order so where so.order_id = "order"."id" and so.external_id is not null order by so.created_at desc limit 1)`,
      })
      .from(order)
      .innerJoin(listing, eq(order.listingId, listing.id))
      .innerJoin(supplier, eq(listing.supplierId, supplier.id))
      .innerJoin(user, eq(order.userId, user.id))
      .where(
        like
          ? sql`(${order.id} ilike ${like} or ${user.email} ilike ${like} or ${listing.title} ilike ${like}
              or exists (select 1 from supplier_order so where so.order_id = "order"."id" and so.external_id ilike ${like}))`
          : undefined,
      )
      .orderBy(desc(order.createdAt))
      .limit(200),
    db
      .select({
        id: boostingOrder.id,
        userId: boostingOrder.userId,
        serviceName: boostingOrder.serviceName,
        link: boostingOrder.link,
        quantity: boostingOrder.quantity,
        amount: boostingOrder.amount,
        status: boostingOrder.status,
        externalOrderId: boostingOrder.externalOrderId,
        provider: boostingOrder.provider,
        externalStatus: boostingOrder.externalStatus,
        remains: boostingOrder.remains,
        createdAt: boostingOrder.createdAt,
        viaApi: sql<boolean>`(${boostingOrder.apiKeyId} IS NOT NULL)`,
      })
      .from(boostingOrder)
      .where(
        like
          ? sql`(${boostingOrder.id} ilike ${like} or cast(${boostingOrder.externalOrderId} as text) ilike ${like}
              or ${boostingOrder.link} ilike ${like} or ${boostingOrder.serviceName} ilike ${like} or ${emailMatch(boostingOrder.userId)})`
          : undefined,
      )
      .orderBy(desc(boostingOrder.createdAt))
      .limit(200),
  ]);

  const userMap = new Map<string, string>();
  for (const o of boostingOrders) {
    if (!userMap.has(o.userId)) {
      const [u] = await db
        .select({ email: user.email })
        .from(user)
        .where(eq(user.id, o.userId))
        .limit(1);
      userMap.set(o.userId, u?.email ?? "");
    }
  }

  const boostingWithEmail = boostingOrders.map((o: any) => ({
    ...o,
    type: "boosting",
    progress: boostingProgress(o),
    supplierName: supplierLabel(o.provider),
    supplierTxnId: o.externalOrderId ? String(o.externalOrderId) : null,
    userEmail: userMap.get(o.userId) ?? "",
  }));

  const marketplaceOrders = marketplaceRows.map((o: any) => ({
    ...o,
    type: "marketplace" as const,
  }));
  // Proxies and OTP numbers, shaped like boosting rows (title in serviceName).
  // Each is skipped if its table isn't migrated yet.
  const [proxyRows, otpRows] = await Promise.all([
    db
      .select({
        id: proxyOrder.id,
        userEmail: user.email,
        status: proxyOrder.status,
        amount: proxyOrder.amount,
        quantity: proxyOrder.quantity,
        createdAt: proxyOrder.createdAt,
        country: proxyOrder.country,
        period: proxyOrder.period,
        proxyType: proxyOrder.proxyType,
        providerOrderId: proxyOrder.providerOrderId,
      })
      .from(proxyOrder)
      .innerJoin(user, eq(proxyOrder.userId, user.id))
      .where(like ? sql`(${proxyOrder.id} ilike ${like} or ${proxyOrder.providerOrderId} ilike ${like} or ${user.email} ilike ${like})` : undefined)
      .orderBy(desc(proxyOrder.createdAt))
      .limit(200)
      .catch(() => []),
    db
      .select({
        id: otpOrder.id,
        userEmail: user.email,
        status: otpOrder.status,
        amount: otpOrder.amount,
        createdAt: otpOrder.createdAt,
        country: otpOrder.country,
        app: otpOrder.app,
        number: otpOrder.number,
        providerNumberId: otpOrder.providerNumberId,
      })
      .from(otpOrder)
      .innerJoin(user, eq(otpOrder.userId, user.id))
      .where(
        like
          ? sql`(${otpOrder.id} ilike ${like} or ${otpOrder.providerNumberId} ilike ${like} or ${otpOrder.number} ilike ${like} or ${user.email} ilike ${like})`
          : undefined,
      )
      .orderBy(desc(otpOrder.createdAt))
      .limit(200)
      .catch(() => []),
  ]);
  const proxyOrders = proxyRows.map((o: (typeof proxyRows)[number]) => ({
    ...o,
    type: "proxy" as const,
    currency: "NGN",
    supplierName: "Proxy-Seller",
    supplierTxnId: o.providerOrderId ?? null,
    serviceName: `${o.quantity} ×${String(o.proxyType ?? "ipv4").toUpperCase()} proxy · ${o.country} · ${o.period}`,
  }));
  const otpOrders = otpRows.map((o: (typeof otpRows)[number]) => ({
    ...o,
    type: "otp" as const,
    currency: "NGN",
    quantity: 1,
    supplierName: o.providerNumberId ? providerOf(o.providerNumberId) : undefined,
    // "smspool:123" → "123": the provider's own id for the number.
    supplierTxnId: o.providerNumberId ? o.providerNumberId.slice(o.providerNumberId.indexOf(":") + 1) : null,
    serviceName: `OTP ·${appLabel(o.app)} · ${countryLabel(o.country)}${o.number ? ` · ${o.number}` : ""}`,
  }));

  const allOrders = [
    ...marketplaceOrders.map((o: any) => ({ ...o, userEmail: o.userEmail })),
    ...boostingWithEmail,
    ...proxyOrders,
    ...otpOrders,
  ].sort(
    (a, b) =>
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );

  return NextResponse.json(allOrders.slice(0, 200));
}
