/**
 * Reads a shop-clone supplier's own ₦/$ rate from its public storefront, so
 * nobody has to look it up by hand.
 *
 * AcctShop (and other shops on the same script) has a USD/NGN switch kept in a
 * plain `currency` cookie. Its product list (ajaxs/client/load_products.php)
 * is public: loaded once in USD and once in NGN it lists the same products in
 * the same order, e.g. "$3.00" and "N4,650" — so NGN ÷ USD is the rate it
 * charges (₦1,550/$). No login or API key involved.
 *
 * Returns null whenever anything doesn't add up (site down, no NGN option,
 * lists of different lengths, prices that don't agree on one rate), so the
 * caller keeps the last good rate rather than re-pricing on a bad read.
 */

const UA = "Mozilla/5.0 (compatible; RogueSocials/1.0)";

/** "USD" → "4", "NGN" → "5": the ids in the storefront's currency switch. */
export function parseCurrencyIds(html: string): Record<string, string> {
  const select = html.match(/<select[^>]*id="changeCurrency"[^>]*>([\s\S]*?)<\/select>/i)?.[1] ?? "";
  const out: Record<string, string> = {};
  for (const m of select.matchAll(/<option[^>]*value="(\d+)"[^>]*>\s*([A-Z]{3})\s*</g)) out[m[2]] = m[1];
  return out;
}

/** Every product price in a load_products.php response, in page order. */
export function parsePrices(html: string): number[] {
  return [...html.matchAll(/class="feature-price">\s*<span>([^<]+)<\/span>/g)].map((m) => {
    const n = parseFloat(m[1].replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) ? n : NaN;
  });
}

/**
 * The rate both lists agree on: the median NGN/USD ratio, and only when at
 * least 3 products were compared and 90% of them agree with it.
 *
 * The shop rounds the $ price to the cent and the ₦ price to the naira, so a
 * $0.01 log shown as "N22" could really be anything from $0.005 to $0.015:
 * its ratio says little. The median comes from products of $1 or more (exact
 * to 0.5%), and each product only has to agree within 1% plus its own
 * rounding (live AcctShop, 2026-12: 82 of 109 at exactly 1,550, the rest
 * cheap logs anywhere from 1,300 to 2,200).
 */
export function rateFromPrices(usd: number[], ngn: number[]): number | null {
  if (usd.length < 3 || usd.length !== ngn.length) return null;
  const pairs = usd
    .map((u, i) => ({ u, n: ngn[i], r: ngn[i] / u }))
    .filter((p) => p.u > 0 && p.n > 0 && Number.isFinite(p.r));
  if (pairs.length < 3) return null;
  const precise = pairs.filter((p) => p.u >= 1);
  const pool = (precise.length >= 3 ? precise : pairs).map((p) => p.r).sort((a, b) => a - b);
  const median = pool[Math.floor(pool.length / 2)];
  const slack = (p: { u: number; n: number }) => 0.01 + 0.005 / p.u + 0.5 / p.n;
  const agree = pairs.filter((p) => Math.abs(p.r - median) / median <= slack(p)).length;
  if (agree / pairs.length < 0.9) return null;
  // Whole naira: anything finer is rounding noise from the shop's prices.
  return Math.round(median);
}

async function get(url: string, cookie?: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, ...(cookie ? { Cookie: cookie } : {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

export type ShopRateRead = { rate: number; error?: undefined } | { rate: null; error: string };

/** Network failures say why (timeout, refused…), not just undici's "fetch failed". */
function why(err: unknown): string {
  const cause = (err as { cause?: { code?: string } })?.cause;
  if (cause?.code) return cause.code;
  if (err instanceof Error) return err.name === "TimeoutError" ? "timed out" : err.message;
  return String(err);
}

/** The supplier's ₦ per $1 from its storefront, or why it couldn't be read. Never throws. */
export async function readShopNgnRate(baseUrl: string): Promise<ShopRateRead> {
  const base = baseUrl.replace(/\/+$/, "");
  let ids: Record<string, string>;
  try {
    ids = parseCurrencyIds(await get(`${base}/`));
  } catch (err) {
    return { rate: null, error: `their site didn't load (${why(err)})` };
  }
  if (!ids.USD || !ids.NGN) return { rate: null, error: "their site has no USD/NGN switch" };
  let usd: number[], ngn: number[];
  try {
    const list = `${base}/ajaxs/client/load_products.php`;
    const [usdHtml, ngnHtml] = await Promise.all([get(list, `currency=${ids.USD}`), get(list, `currency=${ids.NGN}`)]);
    [usd, ngn] = [parsePrices(usdHtml), parsePrices(ngnHtml)];
  } catch (err) {
    return { rate: null, error: `their product list didn't load (${why(err)})` };
  }
  const rate = rateFromPrices(usd, ngn);
  if (rate == null) return { rate: null, error: `prices didn't match up (${usd.length} in $, ${ngn.length} in ₦)` };
  return { rate };
}

/** The supplier's ₦ per $1 from its storefront, or null if it can't be read reliably. */
export async function fetchShopNgnRate(baseUrl: string): Promise<number | null> {
  const r = await readShopNgnRate(baseUrl);
  if (r.error) console.error("[ShopRate] couldn't read rate", baseUrl, r.error);
  return r.rate;
}
