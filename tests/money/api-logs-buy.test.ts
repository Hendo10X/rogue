// Run with `npm run test:money`. An API log purchase end to end, with AcctShop's own ₦/$ rate set:
// the price the API quotes is the price it charges, the new rate reaches it, and the order succeeds.
import { db } from "@/db/drizzle";
import * as schemaModule from "@/db/schema";
import { apiKey, listing, order, supplier, user, wallet } from "@/db/schema";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

const SITE_RATE = 1370.89;
const buys: string[] = [];
let supplierStatus = 200;
let supplierAnswer: Record<string, unknown> = { status: "success", trans_id: "T1", data: ["user1|pass1"] };
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("exchangerate-api.com")) return new Response(JSON.stringify({ rates: { NGN: SITE_RATE } }));
  if (url.includes("acctshop.test/api/products.php")) {
    return new Response(JSON.stringify({
      status: "success",
      categories: [{ id: "c1", name: "Facebook", products: [{ id: "p1", name: "FB 2fa log", price: "445", amount: 12, description: "", min: "1", max: "10" }] }],
    }));
  }
  if (url.includes("acctshop.test/api/buy_product")) {
    buys.push(String(init?.body ?? ""));
    return new Response(JSON.stringify(supplierAnswer), { status: supplierStatus });
  }
  return new Response("not mocked", { status: 500 });
}) as typeof fetch;

async function main() {
  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  const { generateApiKey } = await import("@/lib/api-auth");
  const { setSetting } = await import("@/lib/admin-auth");
  const { syncListingsForSupplier } = await import("@/lib/suppliers/sync");
  const { setSupplierRate } = await import("@/lib/supplier-rates");

  const key = generateApiKey();
  await db.insert(user).values({ id: "u1", name: "Reseller", email: "r@example.com", emailVerified: true });
  await db.insert(wallet).values({ id: "w1", userId: "u1", currency: "NGN", balance: "50000" });
  await db.insert(apiKey).values({ id: "k1", userId: "u1", name: "Panel", keyPrefix: key.prefix, keyHash: key.hash } as never);
  await db.insert(supplier).values({ id: "s-acct", name: "AcctShop", slug: "acctshop", apiUrl: "https://acctshop.test", apiKey: "k" });
  await setSetting("api_markup_logs_percent", "10");
  await syncListingsForSupplier("s-acct");

  const { GET: list } = await import("@/app/api/v1/logs/route");
  const { GET: detail } = await import("@/app/api/v1/logs/[slug]/route");
  const { POST: buy } = await import("@/app/api/v1/logs/[slug]/buy/route");
  const headers = { authorization: `Bearer ${key.key}` };
  const slug = "listing-s-acct-p1";
  const quote = async () => {
    const l = (await (await list(new NextRequest("http://x/api/v1/logs", { headers }))).json()) as { data: { slug: string; price: string }[] };
    const d = (await (await detail(new NextRequest(`http://x/api/v1/logs/${slug}`, { headers }), { params: Promise.resolve({ slug }) })).json()) as { data: { price: string } };
    return { list: Number(l.data.find((r) => r.slug === slug)?.price), detail: Number(d.data.price) };
  };
  const purchase = async () => {
    const res = await buy(new NextRequest(`http://x/api/v1/logs/${slug}/buy`, { method: "POST", headers, body: JSON.stringify({ quantity: 1 }) }), { params: Promise.resolve({ slug }) });
    return { status: res.status, body: (await res.json()) as { data?: { charge: string; status: string }; error?: string } };
  };

  console.log("\n1. No supplier rate yet: $4.45 × site rate + 10%");
  const q1 = await quote();
  const expect1 = Math.round(4.45 * SITE_RATE * 1.1);
  check("list and detail quote the same", q1.list === q1.detail, q1);
  check(`quote = ₦${expect1}`, q1.list === expect1, q1);
  const b1 = await purchase();
  check("purchase succeeds", b1.status === 200 && b1.body.data?.status === "completed", b1);
  check("charged exactly the quote", Number(b1.body.data?.charge) === q1.list, { q1, b1 });

  console.log("\n2. AcctShop's ₦1,550 rate set: the new price reaches the API straight away");
  await setSupplierRate("s-acct", "acctshop", 1550);
  const q2 = await quote();
  const expect2 = Math.round(4.45 * 1550 * 1.1);
  check(`quote = ₦${expect2} (₦6,898 cost + 10%)`, q2.list === expect2 && q2.detail === expect2, q2);
  const b2 = await purchase();
  check("purchase succeeds", b2.status === 200, b2);
  check("charged the new price", Number(b2.body.data?.charge) === expect2, b2);

  console.log("\n3. Stays after the next sync (the rate isn't lost)");
  await syncListingsForSupplier("s-acct");
  const q3 = await quote();
  check("same price after sync", q3.list === expect2, q3);

  console.log("\n4. Nothing about the price is sent to AcctShop");
  check("buy request carries only product, amount, key", buys.every((b) => !/price|rate|total/i.test(b)), buys);

  console.log("\n4b. API users get the supplier's transaction id, never the supplier's name");
  const bt = (await purchase()).body as { data?: { order_id: string; transaction_id?: string } };
  check("buy response carries transaction_id T1", bt.data?.transaction_id === "T1", bt);
  const { GET: myOrders } = await import("@/app/api/v1/logs/orders/route");
  const { GET: myOrder } = await import("@/app/api/v1/logs/orders/[id]/route");
  const listText = await (await myOrders(new NextRequest("http://x/api/v1/logs/orders", { headers }))).text();
  const listed = (JSON.parse(listText) as { data: { order_id: string; transaction_id: string | null }[] }).data;
  check("order list: every completed order has T1", listed.length >= 3 && listed.every((o) => o.transaction_id === "T1"), listed);
  const oneText = await (await myOrder(new NextRequest("http://x/api/v1/logs/orders/x", { headers }), { params: Promise.resolve({ id: bt.data!.order_id }) })).text();
  check("order detail: transaction_id T1", (JSON.parse(oneText) as { data: { transaction_id: string } }).data.transaction_id === "T1", oneText);
  check("no supplier name anywhere in those answers", !/acctshop/i.test(listText + oneText + JSON.stringify(bt)), listText);

  console.log("\n5. A supplier rejection refunds in full and says why");
  supplierAnswer = { status: "error", msg: "Insufficient balance" };
  const [before] = await db.select().from(wallet).where(eq(wallet.id, "w1"));
  const b5 = await purchase();
  const [after] = await db.select().from(wallet).where(eq(wallet.id, "w1"));
  check("502 with refund message", b5.status === 502 && /refunded/.test(b5.body.error ?? ""), b5);
  check("wallet back to where it was", Number(after.balance) === Number(before.balance), { before: before.balance, after: after.balance });
  const failedOrders = await db.select().from(order).where(eq(order.status, "failed"));
  check("order marked failed with the reason", failedOrders.length === 1 && (failedOrders[0].metadata as { error?: string }).error === "Insufficient balance", failedOrders);
  // Same expression as app/api/admin/orders/route.ts: the reason the admin sees on the order.
  const [shown] = await db.select({ failReason: sql<string | null>`(${order.metadata} ->> 'error')` }).from(order).where(eq(order.status, "failed"));
  check("admin sees the supplier's reason", shown?.failReason === "Insufficient balance", shown);
  // Same expression as app/api/admin/orders/route.ts: the order's txn id is AcctShop's own.
  const txns = await db
    .select({ status: order.status, supplierTxnId: sql<string | null>`(select so.external_id from supplier_order so where so.order_id = "order"."id" and so.external_id is not null order by so.created_at desc limit 1)` })
    .from(order);
  check("completed orders carry AcctShop's trans_id (T1)", txns.filter((t: { status: string }) => t.status === "completed").every((t: { supplierTxnId: string | null }) => t.supplierTxnId === "T1"), txns);
  check("the failed order has none (nothing to match)", txns.filter((t: { status: string }) => t.status === "failed").every((t: { supplierTxnId: string | null }) => t.supplierTxnId === null), txns);
  const { supplierLabel } = await import("@/lib/boosting/provider");
  check("boosting supplier names", supplierLabel("rss") === "ReallySimpleSocial" && supplierLabel("api:rss") === "ReallySimpleSocial" && supplierLabel("socially") === "Socially.ng");
  const [l] = await db.select().from(listing).where(eq(listing.slug, slug));
  check("listing still active", l.status === "active", l.status);

  console.log("\n6. A bare 404 (wrong supplier address?) doesn't hide anything");
  supplierStatus = 404;
  supplierAnswer = { status: "error", msg: "Not Found" };
  await purchase();
  const row = async () => (await db.select().from(listing).where(eq(listing.slug, slug)))[0];
  check("listing still active", (await row()).status === "active");

  console.log("\n7. The supplier says the product is gone: refunded, hidden, and not for sale");
  supplierAnswer = { status: "error", msg: "S\u1ea3n ph\u1ea9m kh\u00f4ng t\u1ed3n t\u1ea1i" };
  const bal = async () => Number((await db.select().from(wallet).where(eq(wallet.id, "w1")))[0].balance);
  const start = await bal();
  const b7 = await purchase();
  check("502 and refunded", b7.status === 502 && (await bal()) === start, b7);
  check("listing hidden", (await row()).status === "inactive");
  const sent = buys.length;
  const again = await purchase();
  check("second try is refused before charging", again.status === 400 && buys.length === sent && (await bal()) === start, again);
  const { purchaseListing } = await import("@/lib/marketplace-purchase");
  const site = await purchaseListing("u1", { listingSlug: slug, quantity: 1 });
  check("website refuses it too", site.status === 400 && buys.length === sent && (await bal()) === start, site.status);
  await syncListingsForSupplier("s-acct");
  check("sync (feed still shows stock) doesn't bring it back", (await row()).status === "inactive");

  console.log("\n8. The website path hides it as well");
  await db.update(listing).set({ status: "active" }).where(eq(listing.slug, slug));
  await syncListingsForSupplier("s-acct");
  check("an admin putting it back survives the sync", (await row()).status === "active");
  const site2 = await purchaseListing("u1", { listingSlug: slug, quantity: 1 });
  check("refunded and hidden", site2.status === 502 && (await bal()) === start && (await row()).status === "inactive", site2.status);

  console.log("\n9. A day later the sync gives it another chance");
  await db.update(listing).set({ metadata: { supplierGoneAt: new Date(Date.now() - 25 * 3600_000).toISOString() } }).where(eq(listing.slug, slug));
  await syncListingsForSupplier("s-acct");
  check("active again", (await row()).status === "active");

  const { adminSupplierError } = await import("@/lib/suppliers/errors");
  check("admin wording is short", adminSupplierError(`Supplier HTTP 404: ${JSON.stringify(supplierAnswer)}`) === "Product no longer available");
  check("other reasons are kept", adminSupplierError("Insufficient balance") === "Insufficient balance");

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
