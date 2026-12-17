
let cachedRate: number | null = null;
let lastFetch: number = 0;
const CACHE_DURATION = 1000 * 60 * 60; // 1 hour

// Full USD-based rate map (rates[CUR] = how many CUR per 1 USD).
let cachedRates: Record<string, number> | null = null;
let lastRatesFetch = 0;

export async function getUSDtoNGNRate(): Promise<number> {
  const now = Date.now();
  if (cachedRate && (now - lastFetch < CACHE_DURATION)) {
    return cachedRate;
  }

  try {
    const res = await fetch("https://api.exchangerate-api.com/v4/latest/USD", {
      next: { revalidate: 3600 } // Next.js fetch cache if applicable
    });
    if (!res.ok) throw new Error("Failed to fetch exchange rate");
    const data = await res.json();
    const rate = data.rates?.NGN;
    if (typeof rate !== "number") throw new Error("Invalid rate data");

    cachedRate = rate;
    lastFetch = now;
    // Opportunistically cache the whole map too.
    if (data.rates && typeof data.rates === "object") {
      cachedRates = data.rates as Record<string, number>;
      lastRatesFetch = now;
    }
    return rate;
  } catch (error) {
    console.error("Error fetching USD to NGN rate:", error);
    // Fallback to a sensible default if API fails
    const fallback = (cachedRate ?? Number(process.env.NEXT_PUBLIC_USD_TO_NGN)) || 1600;
    cachedRate = fallback; // Ensure cachedRate is at least the fallback for sync usage
    return fallback;
  }
}

export function getCachedRate(): number {
  return cachedRate || Number(process.env.NEXT_PUBLIC_USD_TO_NGN) || 1600;
}

// --- Multi-currency support (display / international ads) ----------------------

export interface CurrencyMeta {
  code: string;
  symbol: string;
  locale: string;
  /** Decimal places to show. NGN displays whole Naira. */
  decimals: number;
}

// Currencies we render natively. Everything else falls back to USD.
export const SUPPORTED_CURRENCIES: Record<string, CurrencyMeta> = {
  NGN: { code: "NGN", symbol: "₦", locale: "en-NG", decimals: 0 },
  USD: { code: "USD", symbol: "$", locale: "en-US", decimals: 2 },
  GBP: { code: "GBP", symbol: "£", locale: "en-GB", decimals: 2 },
  EUR: { code: "EUR", symbol: "€", locale: "en-IE", decimals: 2 },
  CAD: { code: "CAD", symbol: "CA$", locale: "en-CA", decimals: 2 },
  GHS: { code: "GHS", symbol: "GH₵", locale: "en-GH", decimals: 2 },
  KES: { code: "KES", symbol: "KSh", locale: "en-KE", decimals: 2 },
  ZAR: { code: "ZAR", symbol: "R", locale: "en-ZA", decimals: 2 },
  INR: { code: "INR", symbol: "₹", locale: "en-IN", decimals: 2 },
  RUB: { code: "RUB", symbol: "₽", locale: "ru-RU", decimals: 0 },
  UAH: { code: "UAH", symbol: "₴", locale: "uk-UA", decimals: 0 },
  KZT: { code: "KZT", symbol: "₸", locale: "kk-KZ", decimals: 0 },
  VND: { code: "VND", symbol: "₫", locale: "vi-VN", decimals: 0 },
  BDT: { code: "BDT", symbol: "৳", locale: "bn-BD", decimals: 0 },
  TRY: { code: "TRY", symbol: "₺", locale: "tr-TR", decimals: 2 },
  BRL: { code: "BRL", symbol: "R$", locale: "pt-BR", decimals: 2 },
  CNY: { code: "CNY", symbol: "CN¥", locale: "zh-CN", decimals: 2 },
  JPY: { code: "JPY", symbol: "¥", locale: "ja-JP", decimals: 0 },
  KRW: { code: "KRW", symbol: "₩", locale: "ko-KR", decimals: 0 },
  IDR: { code: "IDR", symbol: "Rp", locale: "id-ID", decimals: 0 },
  PHP: { code: "PHP", symbol: "₱", locale: "en-PH", decimals: 2 },
  PKR: { code: "PKR", symbol: "Rs", locale: "en-PK", decimals: 0 },
  THB: { code: "THB", symbol: "฿", locale: "th-TH", decimals: 2 },
  MYR: { code: "MYR", symbol: "RM", locale: "ms-MY", decimals: 2 },
  PLN: { code: "PLN", symbol: "zł", locale: "pl-PL", decimals: 2 },
  UZS: { code: "UZS", symbol: "soʻm ", locale: "uz-UZ", decimals: 0 },
  GHC: { code: "GHS", symbol: "GH₵", locale: "en-GH", decimals: 2 },
};

// ISO country (from IP) → preferred currency. Unlisted countries fall back to USD.
const COUNTRY_TO_CURRENCY: Record<string, string> = {
  NG: "NGN",
  US: "USD",
  GB: "GBP",
  CA: "CAD",
  GH: "GHS",
  KE: "KES",
  ZA: "ZAR",
  IN: "INR",
  RU: "RUB", UA: "UAH", KZ: "KZT", VN: "VND", BD: "BDT", TR: "TRY", BR: "BRL",
  CN: "CNY", JP: "JPY", KR: "KRW", ID: "IDR", PH: "PHP", PK: "PKR", TH: "THB",
  MY: "MYR", PL: "PLN", UZ: "UZS",
  IE: "EUR", FR: "EUR", DE: "EUR", ES: "EUR", IT: "EUR", NL: "EUR",
  PT: "EUR", BE: "EUR", AT: "EUR", FI: "EUR", GR: "EUR",
  LU: "EUR", SK: "EUR", SI: "EUR", LT: "EUR", LV: "EUR", EE: "EUR", HR: "EUR", CY: "EUR", MT: "EUR",
};

// Site language (picked in the menu) → currency, for visitors whose IP gives
// none (e.g. a Nigerian IP or a VPN) but who chose another language.
const LANGUAGE_TO_CURRENCY: Record<string, string> = {
  ru: "RUB", uk: "UAH", kk: "KZT", vi: "VND", bn: "BDT", tr: "TRY", pt: "BRL",
  "zh-CN": "CNY", ja: "JPY", ko: "KRW", id: "IDR", th: "THB", ms: "MYR", tl: "PHP",
  ur: "PKR", hi: "INR", pl: "PLN", uz: "UZS",
  fr: "EUR", de: "EUR", it: "EUR", nl: "EUR", el: "EUR", fi: "EUR", et: "EUR",
  lv: "EUR", lt: "EUR", sk: "EUR", sl: "EUR", hr: "EUR",
};

/**
 * The currency the funding page uses for crypto/WebMoney top-ups: the visitor's
 * display currency when it isn't Naira, else the one for the language they
 * picked (USD when it has none of its own), else Naira.
 */
export function fundingCurrency(displayCurrency: string, language: string): string {
  if (displayCurrency && displayCurrency.toUpperCase() !== "NGN") return displayCurrency.toUpperCase();
  if (!language || language === "en") return "NGN";
  return LANGUAGE_TO_CURRENCY[language] ?? "USD";
}

// Languages spoken where prices are in the country's own currency anyway.
const HOME_LANGUAGES = ["en", "ha", "yo", "ig"];
// A language shared by countries: keep these when the visitor's country already gives one of them.
const LANGUAGE_ALSO: Record<string, string[]> = { pt: ["EUR"], fr: ["CAD"], ru: ["KZT", "UZS"], ms: ["IDR"] };

/**
 * The currency prices show in until the visitor picks one: their country's, or
 * the one of the language they chose (Russian on a Nigerian IP or VPN → roubles).
 */
export function defaultCurrency(countryCurrency: string, language: string): string {
  if (HOME_LANGUAGES.includes(language)) return countryCurrency;
  if (LANGUAGE_ALSO[language]?.includes(countryCurrency)) return countryCurrency;
  return LANGUAGE_TO_CURRENCY[language] ?? (countryCurrency === "NGN" ? "USD" : countryCurrency);
}

/** Naira added to the dollar rate for crypto and foreign payments (env FOREIGN_RATE_MARKUP, default 150). */
export function foreignRateMarkup(): number {
  const n = Number(process.env.FOREIGN_RATE_MARKUP ?? "150");
  return Number.isFinite(n) && n >= 0 ? n : 150;
}

/** ₦ per $1 for crypto and foreign payments: today's rate plus the markup. */
export async function getForeignUSDtoNGNRate(): Promise<number> {
  return (await getUSDtoNGNRate()) + foreignRateMarkup();
}

/** Naira credited for `amount` in `code`, at `foreignNgnPerUsd` (₦ per $1). Whole naira. */
export function foreignToNgn(amount: number, code: string, rates: Record<string, number>, foreignNgnPerUsd: number): number {
  const c = code.toUpperCase();
  if (c === "NGN") return Math.round(amount);
  const perUsd = c === "USD" ? 1 : rates[c];
  if (!perUsd) return NaN;
  return Math.round((amount / perUsd) * foreignNgnPerUsd);
}

/** `ngn` expressed in `code` at the foreign rate (inverse of foreignToNgn, unrounded). */
export function ngnToForeign(ngn: number, code: string, rates: Record<string, number>, foreignNgnPerUsd: number): number {
  const c = code.toUpperCase();
  if (c === "NGN") return ngn;
  const perUsd = c === "USD" ? 1 : rates[c];
  if (!perUsd) return NaN;
  return (ngn / foreignNgnPerUsd) * perUsd;
}

export function currencyForCountry(country: string | null | undefined): string {
  if (!country) return "NGN";
  const c = COUNTRY_TO_CURRENCY[country.toUpperCase()];
  return c ?? "USD";
}

export function isSupportedCurrency(code: string): boolean {
  return !!SUPPORTED_CURRENCIES[code?.toUpperCase()];
}

export function getCurrencyMeta(code: string): CurrencyMeta {
  return SUPPORTED_CURRENCIES[code?.toUpperCase()] ?? SUPPORTED_CURRENCIES.USD;
}

/** Fetch & cache the full USD-based rate map. */
export async function getRates(): Promise<Record<string, number>> {
  const now = Date.now();
  if (cachedRates && now - lastRatesFetch < CACHE_DURATION) {
    return cachedRates;
  }
  try {
    const res = await fetch("https://api.exchangerate-api.com/v4/latest/USD", {
      next: { revalidate: 3600 },
    });
    if (!res.ok) throw new Error("Failed to fetch rates");
    const data = await res.json();
    if (!data.rates || typeof data.rates !== "object") {
      throw new Error("Invalid rates data");
    }
    cachedRates = data.rates as Record<string, number>;
    lastRatesFetch = now;
    if (typeof data.rates.NGN === "number") {
      cachedRate = data.rates.NGN;
      lastFetch = now;
    }
    return cachedRates;
  } catch (error) {
    console.error("Error fetching rate map:", error);
    // Minimal fallback so conversion still works approximately.
    const ngn = getCachedRate();
    return cachedRates ?? { USD: 1, NGN: ngn };
  }
}

/**
 * Convert an NGN amount into `toCurrency` using USD-based rates.
 * amount_C = amountNgn / rates[NGN] * rates[C].
 */
export function convertFromNgn(
  amountNgn: number,
  toCurrency: string,
  rates: Record<string, number>,
): number {
  const code = toCurrency?.toUpperCase() ?? "NGN";
  if (code === "NGN") return amountNgn;
  const ngnPerUsd = rates.NGN;
  const target = rates[code];
  if (!ngnPerUsd || !target) return amountNgn; // can't convert → show NGN value
  return (amountNgn / ngnPerUsd) * target;
}

/** Build a compact { CUR: rate } map for the currencies we actually render. */
export function buildSupportedRateMap(
  rates: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const code of Object.keys(SUPPORTED_CURRENCIES)) {
    if (typeof rates[code] === "number") out[code] = rates[code];
  }
  if (typeof rates.NGN === "number") out.NGN = rates.NGN;
  return out;
}

/**
 * A database or supplier amount ("1234.00000000", "1234.000") for display:
 * thousands separators, at most two decimals, no trailing zeros
 * ("1,234", "1,234.5"). Anything that isn't a number comes back unchanged.
 */
export function formatAmount(value: string | number | null | undefined): string {
  const n = typeof value === "number" ? value : parseFloat(String(value ?? ""));
  if (!Number.isFinite(n)) return String(value ?? "—");
  return n.toLocaleString("en-NG", { maximumFractionDigits: 2 });
}

/** A database amount as a fixed two-decimal string, for API responses. */
export function toApiAmount(value: string | number | null | undefined): string {
  const n = typeof value === "number" ? value : parseFloat(String(value ?? "0"));
  return (Number.isFinite(n) ? n : 0).toFixed(2);
}

/** Format an amount already expressed in `code`. */
export function formatMoney(amount: number, code: string): string {
  const meta = getCurrencyMeta(code);
  let min = meta.decimals;
  let max = meta.decimals;
  const size = Math.abs(amount);
  if (meta.code !== "NGN" && size > 0) {
    if (size < 1) {
      // $0.0043 each would show as "$0.00": keep two meaningful digits.
      max = Math.min(6, Math.max(2, 1 - Math.floor(Math.log10(size))));
    } else if (meta.decimals === 0 && size < 1000 && !Number.isInteger(amount)) {
      // ₽12.62 each, not "₽13": whole roubles make bulk totals look wrong.
      min = max = 2;
    }
  }
  const value = amount.toLocaleString(meta.locale, { minimumFractionDigits: min, maximumFractionDigits: max });
  return `${meta.symbol}${value}`;
}

/** A ₦ amount shown in `code`. Without a rate for it, shows the true ₦ amount, never ₦240 as "₽240". */
export function formatFromNgn(ngn: number, code: string, rates: Record<string, number>): string {
  const c = code.toUpperCase();
  if (c !== "NGN" && (!rates.NGN || !rates[c])) return formatMoney(ngn, "NGN");
  return formatMoney(convertFromNgn(ngn, c, rates), c);
}
