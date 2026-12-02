// Run with `npm run test:money`. API boosting and API logs each have their own markup %,
// falling back to the old single markup until set; API orders are flagged for the admin.
import { db } from "@/db/drizzle";
import * as schemaModule from "@/db/schema";
import { apiKey, boostingOrder, listing, order, supplier, user, wallet } from "@/db/schema";
import { desc, sql } from "drizzle-orm";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

async function main() {
  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  const { getApiMarkupPercent, applyApiMarkup } = await import("@/lib/api-auth");
  const { setSetting } = await import("@/lib/admin-auth");

  console.log("\n1. Nothing set: 30% everywhere (as before)");
  check("default", (await getApiMarkupPercent()) === 30 && (await getApiMarkupPercent("boosting")) === 30 && (await getApiMarkupPercent("logs")) === 30);

  console.log("\n2. Old single markup set: both follow it until split");
  await setSetting("api_markup_percent", "25");
  check("boosting uses the old 25%", (await getApiMarkupPercent("boosting")) === 25);
  check("logs use the old 25%", (await getApiMarkupPercent("logs")) === 25);

  console.log("\n3. Set separately");
  await setSetting("api_markup_boosting_percent", "60");
  await setSetting("api_markup_logs_percent", "15");
  check("boosting 60%", (await getApiMarkupPercent("boosting")) === 60);
  check("logs 15%", (await getApiMarkupPercent("logs")) === 15);
  check("₦1,000/1k boosting cost → ₦1,600 for API", applyApiMarkup(1000, await getApiMarkupPercent("boosting")) === 1600);
  check("₦6,900 log cost → ₦7,935 for API", Math.round(applyApiMarkup(6900, await getApiMarkupPercent("logs"))) === 7935);
  await setSetting("api_markup_logs_percent", "0");
  check("0% is allowed (sell at cost)", (await getApiMarkupPercent("logs")) === 0);
  await setSetting("api_markup_logs_percent", "abc");
  check("junk falls back to the old markup", (await getApiMarkupPercent("logs")) === 25);

  console.log("\n4. API orders are flagged (the admin's orange check)");
  await db.insert(user).values({ id: "u1", name: "Ada", email: "ada@example.com", emailVerified: true });
  await db.insert(wallet).values({ id: "w1", userId: "u1", currency: "NGN", balance: "0" });
  await db.insert(apiKey).values({ id: "k1", userId: "u1", name: "Panel", keyPrefix: "rk_live_ab", keyHash: "h" } as never);
  await db.insert(supplier).values({ id: "s1", name: "AcctShop", slug: "acctshop", apiUrl: "https://a.test", apiKey: "k" });
  await db.insert(listing).values({ id: "l1", supplierId: "s1", externalProductId: "p1", type: "account", platform: "facebook", title: "FB", slug: "fb", supplierPrice: "4", price: "7000", currency: "NGN" } as never);
  const base = { userId: "u1", listingId: "l1", quantity: 1, amount: "7000", currency: "NGN", status: "completed" };
  await db.insert(order).values([
    { ...base, id: "o-web" },
    { ...base, id: "o-key", apiKeyId: "k1" },
    { ...base, id: "o-old", metadata: { via: "api" } },
  ] as never);
  await db.insert(boostingOrder).values([
    { id: "b-web", userId: "u1", walletId: "w1", serviceId: "1", serviceName: "IG likes", link: "x", quantity: 100, amount: "100", status: "completed" },
    { id: "b-api", userId: "u1", walletId: "w1", serviceId: "1", serviceName: "IG likes", link: "x", quantity: 100, amount: "100", status: "completed", apiKeyId: "k1" },
  ] as never);
  // Same expressions as app/api/admin/orders/route.ts.
  const logs = await db
    .select({ id: order.id, viaApi: sql<boolean>`(${order.apiKeyId} IS NOT NULL OR (${order.metadata} ->> 'via') = 'api')` })
    .from(order)
    .orderBy(desc(order.id));
  const boost = await db.select({ id: boostingOrder.id, viaApi: sql<boolean>`(${boostingOrder.apiKeyId} IS NOT NULL)` }).from(boostingOrder);
  const flag = (rows: { id: string; viaApi: boolean }[], id: string) => rows.find((r) => r.id === id)?.viaApi === true;
  check("website log order: no check", !flag(logs, "o-web"), logs);
  check("API log order (key): check", flag(logs, "o-key"), logs);
  check("older API log order (via=api): check", flag(logs, "o-old"), logs);
  check("website boosting: no check, API boosting: check", !flag(boost, "b-web") && flag(boost, "b-api"), boost);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
