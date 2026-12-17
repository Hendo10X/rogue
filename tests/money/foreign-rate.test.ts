// Run with `npm run test:money`. Crypto and foreign top-ups use today's dollar rate + ₦150,
// shown in the visitor's own currency; first-time visitors are offered their country's language.
let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

globalThis.fetch = (async (input: string | URL) => {
  if (String(input).includes("exchangerate-api.com")) {
    return new Response(JSON.stringify({ rates: { USD: 1, NGN: 1450, EUR: 0.9, RUB: 90, VND: 25000 } }));
  }
  return new Response("not mocked", { status: 500 });
}) as typeof fetch;

async function main() {
  const { getForeignUSDtoNGNRate, foreignRateMarkup, foreignToNgn, ngnToForeign, fundingCurrency, defaultCurrency } = await import("@/lib/currency");
  const { suggestedLanguage } = await import("@/lib/i18n/geo");
  const rates = { USD: 1, NGN: 1450, EUR: 0.9, RUB: 90, VND: 25000 };

  console.log("\n1. The foreign rate is today's rate + ₦150");
  check("markup defaults to 150", foreignRateMarkup() === 150);
  check("$1 = ₦1,600 when today's rate is ₦1,450", (await getForeignUSDtoNGNRate()) === 1600, await getForeignUSDtoNGNRate());
  process.env.FOREIGN_RATE_MARKUP = "200";
  check("markup can be changed (FOREIGN_RATE_MARKUP)", foreignRateMarkup() === 200 && (await getForeignUSDtoNGNRate()) === 1650);
  process.env.FOREIGN_RATE_MARKUP = "nonsense";
  check("a bad value falls back to 150", foreignRateMarkup() === 150);
  delete process.env.FOREIGN_RATE_MARKUP;

  console.log("\n2. Amounts in the visitor's currency");
  check("$10 → ₦16,000", foreignToNgn(10, "USD", rates, 1600) === 16000);
  check("€9 ($10) → ₦16,000", foreignToNgn(9, "EUR", rates, 1600) === 16000);
  check("900 RUB ($10) → ₦16,000", foreignToNgn(900, "RUB", rates, 1600) === 16000);
  check("₦16,000 → $10", Math.abs(ngnToForeign(16000, "USD", rates, 1600) - 10) < 1e-9);
  check("₦5,000 minimum → 281.25 RUB", Math.abs(ngnToForeign(5000, "RUB", rates, 1600) - 281.25) < 1e-9);
  check("unknown currency → NaN, never a wrong amount", Number.isNaN(foreignToNgn(10, "XYZ", rates, 1600)));
  check("NGN passes through", foreignToNgn(5000, "NGN", rates, 1600) === 5000);

  console.log("\n3. Which currency the funding page uses");
  check("Nigerian visitor in English: Naira", fundingCurrency("NGN", "en") === "NGN");
  check("visitor from France (EUR by IP): EUR", fundingCurrency("EUR", "en") === "EUR");
  check("Nigerian IP who picked Russian: RUB", fundingCurrency("NGN", "ru") === "RUB");
  check("picked Vietnamese: VND", fundingCurrency("NGN", "vi") === "VND");
  check("picked a language without its own currency: USD", fundingCurrency("NGN", "sw") === "USD");
  check("prices: Russian on a Nigerian IP shows RUB", defaultCurrency("NGN", "ru") === "RUB");
  check("prices: English follows the country", defaultCurrency("NGN", "en") === "NGN" && defaultCurrency("GBP", "en") === "GBP");
  check("prices: Yoruba stays Naira", defaultCurrency("NGN", "yo") === "NGN");
  check("prices: Portuguese in Portugal stays EUR, else BRL", defaultCurrency("EUR", "pt") === "EUR" && defaultCurrency("NGN", "pt") === "BRL");
  check("prices: Arabic on a Nigerian IP shows USD", defaultCurrency("NGN", "ar") === "USD");
  check("IP currency wins over language", fundingCurrency("GBP", "fr") === "GBP");

  console.log("\n4. Language offered by country");
  check("France → French", suggestedLanguage("FR") === "fr");
  check("Russia → Russian, Ukraine → Ukrainian, Kazakhstan → Kazakh", suggestedLanguage("RU") === "ru" && suggestedLanguage("ua") === "uk" && suggestedLanguage("KZ") === "kk");
  check("Vietnam → Vietnamese, Bangladesh → Bengali", suggestedLanguage("VN") === "vi" && suggestedLanguage("BD") === "bn");
  check("Brazil → Portuguese", suggestedLanguage("BR") === "pt");
  check("Nigeria, US, UK, Ghana: no prompt", [ "NG", "US", "GB", "GH" ].every((c) => suggestedLanguage(c) === null));
  check("unknown country: no prompt", suggestedLanguage(null) === null && suggestedLanguage("ZZ") === null);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
