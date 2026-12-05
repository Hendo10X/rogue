// Run with `npm run test:money`. AcctShop's ₦/$ rate is read from its own storefront at sync:
// the USD and NGN product lists must agree on one rate, a bad read keeps the last good one,
// and the admin's own number always wins.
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

const HOME = `<select class="select" id="changeCurrency" onchange="changeCurrency()">
  <option value="4" selected>USD </option>
  <option value="5" >NGN </option>
</select>`;
const card = (price: string) => `<div class="feature-card"><h5 class="feature-price">\n  <span>${price}</span>\n</h5></div>`;
const USD = ["$3.00", "$2.00", "$2.24", "$2.50", "$4.45"];
let shopRate = 1550; // what the storefront converts at
let storefrontUp = true;
const ngnList = () => USD.map((p) => `N${Math.round(parseFloat(p.slice(1)) * shopRate).toLocaleString("en-US")}`);

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const cookie = new Headers(init?.headers).get("Cookie") ?? "";
  if (url.includes("exchangerate-api.com")) return new Response(JSON.stringify({ rates: { NGN: 1370.89 } }));
  if (url.includes("acctshop.test/api/products.php")) {
    return new Response(JSON.stringify({
      status: "success",
      categories: [{ id: "c1", name: "Facebook", products: [{ id: "p1", name: "FB 2fa log", price: "445", amount: 12, description: "", min: "1", max: "10" }] }],
    }));
  }
  if (!storefrontUp && url.startsWith("https://acctshop.test/")) return new Response("down", { status: 503 });
  if (url === "https://acctshop.test/") return new Response(HOME);
  if (url.includes("acctshop.test/ajaxs/client/load_products.php")) {
    const prices = cookie.includes("currency=5") ? ngnList() : USD;
    return new Response(prices.map(card).join("\n"));
  }
  return new Response("not mocked", { status: 500 });
}) as typeof fetch;

async function main() {
  const { parseCurrencyIds, parsePrices, rateFromPrices } = await import("@/lib/suppliers/shop-rate");

  console.log("\n1. Reading the storefront");
  check("finds the USD and NGN switch ids", JSON.stringify(parseCurrencyIds(HOME)) === JSON.stringify({ USD: "4", NGN: "5" }), parseCurrencyIds(HOME));
  check("reads prices like N4,650", JSON.stringify(parsePrices(card("N4,650") + card("$3.00"))) === "[4650,3]");
  check("rate from matching lists", rateFromPrices([3, 2, 2.24], [4650, 3100, 3472]) === 1550, rateFromPrices([3, 2, 2.24], [4650, 3100, 3472]));
  check("no rate when lists differ in length", rateFromPrices([3, 2, 2.24], [4650, 3100]) === null);
  check("no rate when prices disagree", rateFromPrices([3, 2, 2, 2], [4650, 2000, 5000, 3100]) === null);
  check("no rate from too few products", rateFromPrices([3, 2], [4650, 3100]) === null);
  // Live AcctShop shape: cent-rounded cheap logs ($0.01 → N22, $0.03 → N39) next to exact ones.
  const cheapU = [0.01, 0.01, 0.02, 0.02, 0.03, 0.05, 0.07, 0.09, 0.14, 0.16, 0.18];
  const cheapN = [22, 22, 30, 37, 39, 74, 107, 143, 213, 243, 282];
  const exactU = Array.from({ length: 40 }, (_, i) => 1 + i * 0.25);
  const liveU = [...exactU, ...cheapU];
  const liveN = [...exactU.map((u) => Math.round(u * 1550)), ...cheapN];
  check("cent rounding on cheap logs doesn't spoil the rate (the 109/109 failure)", rateFromPrices(liveU, liveN) === 1550, rateFromPrices(liveU, liveN));
  check("a real mismatch on $1+ products still refuses", rateFromPrices([3, 2, 4, 5], [4650, 4000, 6200, 9000]) === null);

  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  await db.insert(supplier).values({ id: "s-acct", name: "AcctShop", slug: "acctshop", apiUrl: "https://acctshop.test", apiKey: "k" });
  const { syncListingsForSupplier } = await import("@/lib/suppliers/sync");
  const { setSupplierRate, getAllRateInfo, refreshAutoRate } = await import("@/lib/supplier-rates");
  const { priceListingNgn } = await import("@/lib/log-profit");
  const { getMarketplacePricing } = await import("@/lib/pricing");
  const pricing = await getMarketplacePricing();
  const row = async () => (await db.select().from(listing).where(eq(listing.supplierId, "s-acct")))[0];
  const cost = async () => Number(((await row()).metadata as { costNgn?: unknown }).costNgn);

  console.log("\n2. A sync picks up AcctShop's rate by itself");
  await syncListingsForSupplier("s-acct");
  let info = (await getAllRateInfo()).acctshop;
  check("auto rate ₦1,550 saved", info?.auto?.rate === 1550 && info.manual === null, info);
  check("log costed at ₦6,898 (AcctShop's own price)", (await cost()) === 6897.5, await cost());
  const r = await row();
  check("+₦1,000 sells at ₦7,900", priceListingNgn(r, 1370.89, pricing, new Map([[r.id, 1000]])) === 7900);

  console.log("\n3. AcctShop changes its rate");
  shopRate = 1600;
  await refreshAutoRate("acctshop", "https://acctshop.test", Date.now() + 10 * 60 * 1000);
  check("not re-read within the hour", (await getAllRateInfo()).acctshop?.auto?.rate === 1550);
  await refreshAutoRate("acctshop", "https://acctshop.test", Date.now() + 61 * 60 * 1000);
  await syncListingsForSupplier("s-acct"); // within the hour of the last read: reuses ₦1,600
  check("new rate ₦1,600 after an hour", (await getAllRateInfo()).acctshop?.auto?.rate === 1600);
  check("logs re-costed at it", (await cost()) === 7120, await cost());

  console.log("\n4. Bad reads keep the last good rate");
  storefrontUp = false;
  await refreshAutoRate("acctshop", "https://acctshop.test", Date.now() + 3 * 60 * 60 * 1000);
  check("site down: still ₦1,600", (await getAllRateInfo()).acctshop?.auto?.rate === 1600);
  info = (await getAllRateInfo()).acctshop;
  check("…and says why (shown on Suppliers)", /didn't load \(HTTP 503\)/.test(info?.lastError ?? ""), info?.lastError);
  storefrontUp = true;
  const forced = await refreshAutoRate("acctshop", "https://acctshop.test", Date.now() + 3 * 60 * 60 * 1000 + 60_000, { force: true });
  check("'Check now' reads straight away and clears the error", forced.rate === 1600 && forced.error === null && (await getAllRateInfo()).acctshop?.lastError === null, forced);
  shopRate = 160; // a broken page (e.g. prices in the wrong unit)
  await refreshAutoRate("acctshop", "https://acctshop.test", Date.now() + 5 * 60 * 60 * 1000);
  check("wild jump ignored: still ₦1,600", (await getAllRateInfo()).acctshop?.auto?.rate === 1600);

  console.log("\n5. The admin's own number wins; clearing it goes back to auto");
  await setSupplierRate("s-acct", "acctshop", 1575);
  info = (await getAllRateInfo()).acctshop;
  check("own rate used", info?.effective === 1575 && (await cost()) === 7008.75, { info, cost: await cost() });
  await setSupplierRate("s-acct", "acctshop", null);
  check("cleared: back to the auto ₦1,600", (await getAllRateInfo()).acctshop?.effective === 1600 && (await cost()) === 7120, await cost());

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
