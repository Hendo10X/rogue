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
 * least 3 products were compared and 90% of them are within 1% of it.
 */
export function rateFromPrices(usd: number[], ngn: number[]): number | null {
  if (usd.length < 3 || usd.length !== ngn.length) return null;
  const ratios = usd
    .map((u, i) => (u > 0 && ngn[i] > 0 ? ngn[i] / u : NaN))
    .filter((r) => Number.isFinite(r))
    .sort((a, b) => a - b);
  if (ratios.length < 3) return null;
  const median = ratios[Math.floor(ratios.length / 2)];
  const agree = ratios.filter((r) => Math.abs(r - median) / median <= 0.01).length;
  if (agree / ratios.length < 0.9) return null;
  return Math.round(median * 100) / 100;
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
