import { cookies, headers } from "next/headers";
import {
  getRates,
  buildSupportedRateMap,
  currencyForCountry,
  defaultCurrency,
  isSupportedCurrency,
} from "./currency";
import { langFromGoogCookie } from "./i18n/languages";

export const CURRENCY_COOKIE = "rogue_currency";

/**
 * Resolve the display currency for the current request:
 *  1. explicit user preference (cookie), else
 *  2. the site language they chose (Russian → roubles), else
 *  3. country inferred from the edge IP header, else
 *  4. NGN (home market).
 * Also returns the compact rate map the client needs to convert prices.
 */
export async function resolveCurrency(): Promise<{
  currency: string;
  rates: Record<string, number>;
}> {
  const [cookieStore, headerStore, rates] = await Promise.all([
    cookies(),
    headers(),
    getRates(),
  ]);
  const supported = buildSupportedRateMap(rates);

  const pref = cookieStore.get(CURRENCY_COOKIE)?.value;
  if (pref && isSupportedCurrency(pref)) {
    return { currency: pref.toUpperCase(), rates: supported };
  }

  const country =
    headerStore.get("x-vercel-ip-country") ??
    headerStore.get("cf-ipcountry") ??
    headerStore.get("x-country-code") ??
    null;

  let currency = defaultCurrency(currencyForCountry(country), langFromGoogCookie(cookieStore.get("googtrans")?.value));
  if (!supported[currency]) currency = supported.NGN ? "NGN" : "USD";
  return { currency, rates: supported };
}
