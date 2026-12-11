// Run with `npm run test:money`. A log that sold out at the supplier: the buyer isn't charged when the
// supplier already says it's gone, a sale it rejects is refunded and marked out of stock, and the
// supplier's Vietnamese wording becomes plain English for the admin and for buyers.
import { db } from "@/db/drizzle";
import * as schemaModule from "@/db/schema";
import { apiKey, listing, supplier, user, wallet } from "@/db/schema";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

// AcctShop's answer when it has fewer left than asked for: "the quantity left in the system isn't enough".
const SOLD_OUT = "Số lượng còn lại trong hệ thống không đủ";

let feedAmount: number | "down" = 12;
const buys: string[] = [];
let supplierAnswer: Record<string, unknown> = { status: "success", trans_id: "T1", data: ["user1|pass1"] };
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("exchangerate-api.com")) return new Response(JSON.stringify({ rates: { NGN: 1500 } }));
  if (url.includes("acctshop.test/api/products.php")) {
    if (feedAmount === "down") throw new TypeError("fetch failed");
    return new Response(JSON.stringify({
      status: "success",
      categories: [{ id: "c1", name: "TikTok", products: [{ id: "p1", name: "NATIVE HQ UK TIKTOK", price: "60", amount: feedAmount, description: "", min: "1", max: "10" }] }],
    }));
  }
  if (url.includes("acctshop.test/api/buy_product")) {
    buys.push(String(init?.body ?? ""));
    return new Response(JSON.stringify(supplierAnswer));
  }
  return new Response("not mocked", { status: 500 });
}) as typeof fetch;

async function main() {
  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  const { generateApiKey } = await import("@/lib/api-auth");
  const { syncListingsForSupplier } = await import("@/lib/suppliers/sync");
  const { purchaseListing } = await import("@/lib/marketplace-purchase");
  const { POST: buy } = await import("@/app/api/v1/logs/[slug]/buy/route");
  const { isOutOfStockError, isInsufficientBalanceError, adminSupplierError } = await import("@/lib/suppliers/errors");
  const { publicSupplierError } = await import("@/lib/supplier-codename");

  const key = generateApiKey();
  await db.insert(user).values({ id: "u1", name: "Reseller", email: "r@example.com", emailVerified: true });
  await db.insert(wallet).values({ id: "w1", userId: "u1", currency: "NGN", balance: "50000" });
  await db.insert(apiKey).values({ id: "k1", userId: "u1", name: "Panel", keyPrefix: key.prefix, keyHash: key.hash } as never);
  await db.insert(supplier).values({ id: "s-acct", name: "AcctShop", slug: "acctshop", apiUrl: "https://acctshop.test", apiKey: "k" });
  await syncListingsForSupplier("s-acct");

  const slug = "listing-s-acct-p1";
  const headers = { authorization: `Bearer ${key.key}` };
  const apiBuy = async (quantity = 1) => {
    const res = await buy(new NextRequest(`http://x/api/v1/logs/${slug}/buy`, { method: "POST", headers, body: JSON.stringify({ quantity }) }), { params: Promise.resolve({ slug }) });
    return { status: res.status, body: (await res.json()) as { data?: { status: string }; error?: string } };
  };
  const bal = async () => Number((await db.select().from(wallet).where(eq(wallet.id, "w1")))[0].balance);
  const stock = async () => (await db.select().from(listing).where(eq(listing.slug, slug)))[0].stock;
  const setStock = (n: number) => db.update(listing).set({ stock: n }).where(eq(listing.slug, slug));

  console.log("\n1. The supplier's wording");
  check("AcctShop's sold-out message is out of stock", isOutOfStockError(SOLD_OUT));
  check("also inside an HTTP error body", isOutOfStockError(`Supplier HTTP 400: ${JSON.stringify({ status: "error", msg: SOLD_OUT })}`));
  check("and as decomposed Unicode", isOutOfStockError(SOLD_OUT.normalize("NFD")));
  check("English too", isOutOfStockError("Out of stock") && isOutOfStockError("Not enough stock"));
  const lowBalance = "Số dư tài khoản không đủ"; // "account balance not enough"
  check("a low balance in Vietnamese is not out of stock", !isOutOfStockError(lowBalance));
  check("a low balance in Vietnamese is a low balance", isInsufficientBalanceError(lowBalance));
  check("admin sees 'Out of stock'", adminSupplierError(SOLD_OUT) === "Out of stock", adminSupplierError(SOLD_OUT));
  check("buyers see 'This item is out of stock.'", publicSupplierError(SOLD_OUT) === "This item is out of stock.", publicSupplierError(SOLD_OUT));

  console.log("\n2. Sold out at the supplier since the last sync: refused before charging");
  feedAmount = 0;
  let start = await bal();
  const r2 = await apiBuy();
  check("400 out of stock", r2.status === 400 && /out of stock/i.test(r2.body.error ?? ""), r2);
  check("nothing charged, nothing bought", (await bal()) === start && buys.length === 0);
  check("our stock now 0", (await stock()) === 0);

  console.log("\n3. Fewer left than asked for");
  feedAmount = 3;
  await setStock(12);
  const r3 = await apiBuy(5);
  check("400 'Only 3 left'", r3.status === 400 && /only 3 left/i.test(r3.body.error ?? ""), r3);
  check("our stock now 3", (await stock()) === 3);
  check("nothing bought", buys.length === 0);

  console.log("\n4. The supplier's feed is down: the sale goes ahead as before");
  feedAmount = "down";
  const r4 = await apiBuy();
  check("bought", r4.status === 200 && r4.body.data?.status === "completed", r4);

  console.log("\n5. Feed says in stock but the supplier refuses: refunded, plain wording, marked out of stock");
  feedAmount = 12;
  await setStock(12);
  supplierAnswer = { status: "error", msg: SOLD_OUT };
  start = await bal();
  const r5 = await apiBuy();
  check("502, refunded, says out of stock", r5.status === 502 && /refunded/.test(r5.body.error ?? "") && /out of stock/.test(r5.body.error ?? ""), r5);
  check("no Vietnamese or supplier name in the answer", !/[À-ỹ]|acctshop/i.test(r5.body.error ?? ""), r5);
  check("wallet back where it was", (await bal()) === start);
  check("our stock now 0", (await stock()) === 0);
  const sent = buys.length;
  const again = await apiBuy();
  check("next try refused before charging", again.status === 400 && buys.length === sent && (await bal()) === start, again);

  console.log("\n6. The website does the same");
  await setStock(12);
  feedAmount = 0;
  const site = await purchaseListing("u1", { listingSlug: slug, quantity: 1 });
  check("website refuses before charging", site.status === 400 && buys.length === sent && (await bal()) === start, site.status);
  feedAmount = 12;
  await setStock(12);
  const site2 = await purchaseListing("u1", { listingSlug: slug, quantity: 1 });
  check("website refunds a supplier refusal and marks it out of stock", site2.status === 502 && (await bal()) === start && (await stock()) === 0, site2.status);

  console.log("\n7. The next sync brings the supplier's real stock back");
  await syncListingsForSupplier("s-acct");
  check("stock 12 again", (await stock()) === 12);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
