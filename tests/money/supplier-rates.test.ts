// Run with `npm run test:money`. A supplier's own ₦/$ rate: "+₦1,000 profit" on a log AcctShop shows
// as ₦6,900 must sell at ₦7,900, not ₦7,100 (the market-rate bug the client hit).
import { db } from "@/db/drizzle";
import * as schemaModule from "@/db/schema";
import { listing, supplier } from "@/db/schema";
import { eq } from "drizzle-orm";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

const SITE_RATE = 1370.89; // market rate the site uses
const ACCTSHOP_RATE = 1550; // what AcctShop really charges per $1
globalThis.fetch = (async (input: string | URL) => {
  const url = String(input);
  if (url.includes("exchangerate-api.com")) return new Response(JSON.stringify({ rates: { NGN: SITE_RATE } }));
  if (url.includes("acctshop.test/api/products.php")) {
    // AcctShop reports cents: 445 = $4.45, shown on AcctShop as ≈ ₦6,900.
    return new Response(JSON.stringify({
      status: "success",
      categories: [{ id: "c1", name: "Facebook", products: [{ id: "p1", name: "FB 2fa log", price: "445", amount: 12, description: "", min: "1", max: "10" }] }],
    }));
  }
  return new Response("not mocked", { status: 500 });
}) as typeof fetch;

async function main() {
  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  await db.insert(supplier).values({ id: "s-acct", name: "AcctShop", slug: "acctshop", apiUrl: "https://acctshop.test", apiKey: "k" });

  const { syncListingsForSupplier } = await import("@/lib/suppliers/sync");
  const { setSupplierRate } = await import("@/lib/supplier-rates");
  const { priceListingNgn } = await import("@/lib/log-profit");
  const { listingCostNgn } = await import("@/lib/bulk-pricing");
  const { getMarketplacePricing } = await import("@/lib/pricing");
  const pricing = await getMarketplacePricing();
  const profits = new Map<string, number>();
  const row = async () => (await db.select().from(listing).where(eq(listing.supplierId, "s-acct")))[0];

  console.log("\n1. No rate set: the old behaviour (site rate)");
  await syncListingsForSupplier("s-acct");
  let r = await row();
  profits.set(r.id, 1000);
  check("cost at the market rate ≈ ₦6,100", Math.round(listingCostNgn(r, SITE_RATE)) === 6100, listingCostNgn(r, SITE_RATE));
  check("…so +₦1,000 sold at ₦7,100 (the bug)", priceListingNgn(r, SITE_RATE, pricing, profits) === 7100, priceListingNgn(r, SITE_RATE, pricing, profits));

  console.log("\n2. Admin sets AcctShop's rate to ₦1,550");
  const n = await setSupplierRate("s-acct", "acctshop", ACCTSHOP_RATE);
  r = await row();
  check("its listings re-costed straight away", n === 1 && Number((r.metadata as { costNgn?: unknown }).costNgn) === 6897.5, r.metadata);
  check("cost = AcctShop's own ₦6,898", Math.round(listingCostNgn(r, SITE_RATE)) === 6898);
  check("+₦1,000 now sells at ₦7,900", priceListingNgn(r, SITE_RATE, pricing, profits) === 7900, priceListingNgn(r, SITE_RATE, pricing, profits));
  check("the market rate moving doesn't change it", priceListingNgn(r, 1500, pricing, profits) === 7900);

  console.log("\n3. The next sync keeps the supplier's rate");
  await syncListingsForSupplier("s-acct");
  r = await row();
  check("cost still at ₦1,550/$", Number((r.metadata as { costNgn?: unknown }).costNgn) === 6897.5, r.metadata);
  const { roundClean } = await import("@/lib/pricing");
  check("stored price uses it too (tiered: cost + flat fee)", Number(r.price) === roundClean(6897.5 + pricing.flatFeeNaira), r.price);

  console.log("\n4. Clearing the rate goes back to the site rate");
  await setSupplierRate("s-acct", "acctshop", null);
  r = await row();
  check("stored cost removed", (r.metadata as { costNgn?: unknown }).costNgn === undefined, r.metadata);
  check("priced at the market rate again", priceListingNgn(r, SITE_RATE, pricing, profits) === 7100);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
