// Run with `npm run test:money`. Admin → Orders search finds ANY order (not just the latest 200)
// by the Order ID a customer or API user pastes: the supplier's id, our id, or the email.
import { db } from "@/db/drizzle";
import * as schemaModule from "@/db/schema";
import { admin, adminEmail, adminSession, boostingOrder, listing, order, supplier, supplierOrder, user, wallet } from "@/db/schema";
import { NextRequest } from "next/server";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

// The route reads the admin cookie through next/headers; stand in for a signed-in admin.
const headersPath = require.resolve("next/headers");
require.cache[headersPath] = {
  id: headersPath, filename: headersPath, loaded: true,
  exports: { cookies: async () => ({ get: (n: string) => (n === "admin_session" ? { value: "sess1" } : undefined) }), headers: async () => new Headers() },
} as never;
globalThis.fetch = (async () => new Response("not mocked", { status: 500 })) as typeof fetch;

async function main() {
  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  await db.insert(admin).values({ id: "a1", username: "boss@example.com", passwordHash: "x" });
  await db.insert(adminEmail).values({ email: "boss@example.com" } as never);
  await db.insert(adminSession).values({ id: "sess1", adminId: "a1", expiresAt: new Date(Date.now() + 3600_000) } as never);
  await db.insert(user).values([
    { id: "u1", name: "Reseller", email: "obilo@example.com", emailVerified: true },
    { id: "u2", name: "Other", email: "other@example.com", emailVerified: true },
  ]);
  await db.insert(supplier).values({ id: "s1", name: "AcctShop", slug: "acctshop", apiUrl: "https://a.test", apiKey: "k" });
  await db.insert(listing).values({ id: "l1", supplierId: "s1", externalProductId: "p1", type: "account", platform: "facebook", title: "FB aged", slug: "fb", supplierPrice: "4", price: "7000", currency: "NGN" } as never);

  // The order to find is old: 250 newer orders push it out of the latest 200.
  const old = new Date("2026-11-01T10:00:00Z");
  await db.insert(order).values({ id: "old-order-1", userId: "u1", listingId: "l1", quantity: 1, amount: "7000", currency: "NGN", status: "completed", createdAt: old } as never);
  await db.insert(supplierOrder).values({ id: "so-old", orderId: "old-order-1", supplierId: "s1", externalId: "T-777123", status: "completed" } as never);
  await db.insert(order).values(
    Array.from({ length: 250 }, (_, i) => ({ id: `new-${i}`, userId: "u2", listingId: "l1", quantity: 1, amount: "7000", currency: "NGN", status: "completed", createdAt: new Date(Date.now() - i * 1000) })) as never,
  );
  await db.insert(wallet).values({ id: "w1", userId: "u1", currency: "NGN", balance: "0" });
  await db.insert(boostingOrder).values({ id: "boost-old", userId: "u1", walletId: "w1", serviceId: 1, serviceName: "IG followers", link: "https://instagram.com/x", quantity: 100, amount: "900", currency: "NGN", status: "completed", externalOrderId: 884512, provider: "api", createdAt: old } as never);

  const { GET } = await import("@/app/api/admin/orders/route");
  const get = async (q?: string) => {
    const res = await GET(new NextRequest(`http://x/api/admin/orders${q ? `?q=${encodeURIComponent(q)}` : ""}`));
    return { status: res.status, rows: (await res.json()) as { id: string; type: string; supplierTxnId?: string | null }[] };
  };

  console.log("\n1. Without a search: latest 200 only");
  const all = await get();
  check("signed-in admin gets the list", all.status === 200 && all.rows.length === 200, all.status);
  check("the old order isn't in it", !all.rows.some((r) => r.id === "old-order-1"));

  console.log("\n2. Searching finds old orders");
  const bySupplier = await get("T-777123");
  check("by the Order ID (AcctShop's id)", bySupplier.rows.length === 1 && bySupplier.rows[0].id === "old-order-1" && bySupplier.rows[0].supplierTxnId === "T-777123", bySupplier.rows);
  check("by part of it", (await get("777123")).rows.some((r) => r.id === "old-order-1"));
  check("by our own order id (what the API returns as id/order_id)", (await get("old-order-1")).rows.some((r) => r.id === "old-order-1"));
  const boost = await get("884512");
  check("boosting order by its Order ID", boost.rows.length === 1 && boost.rows[0].id === "boost-old" && boost.rows[0].type === "boosting", boost.rows);
  const byEmail = await get("obilo@");
  check("by the reseller's email: both their orders", byEmail.rows.length === 2, byEmail.rows.map((r) => r.id));
  check("% in a search is taken literally", (await get("%%%")).rows.length === 0);
  check("a 2-letter search just returns the normal list", (await get("T-")).rows.length === 200);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
