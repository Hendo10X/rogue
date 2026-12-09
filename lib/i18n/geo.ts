import { languageByCode } from "./languages";

/**
 * Visitor's country (from the IP) → the language to suggest. Countries where
 * English is the everyday web language (Nigeria, the US, the UK, Ghana…) are
 * left out, so those visitors are never prompted.
 */
const COUNTRY_LANGUAGE: Record<string, string> = {
  RU: "ru", BY: "ru", UA: "uk", KZ: "kk", VN: "vi", BD: "bn",
  FR: "fr", BE: "fr", LU: "fr", MC: "fr", SN: "fr", CI: "fr", CM: "fr", ML: "fr", BF: "fr", NE: "fr", TG: "fr", BJ: "fr", GN: "fr", CD: "fr", CG: "fr", GA: "fr", MG: "fr", HT: "fr",
  ES: "es", MX: "es", AR: "es", CO: "es", CL: "es", PE: "es", VE: "es", EC: "es", GT: "es", CU: "es", BO: "es", DO: "es", HN: "es", PY: "es", SV: "es", NI: "es", CR: "es", PA: "es", UY: "es",
  PT: "pt", BR: "pt", AO: "pt", MZ: "pt",
  DE: "de", AT: "de", CH: "de", LI: "de",
  IT: "it", SM: "it",
  SA: "ar", AE: "ar", EG: "ar", MA: "ar", DZ: "ar", TN: "ar", IQ: "ar", JO: "ar", KW: "ar", QA: "ar", BH: "ar", OM: "ar", LB: "ar", LY: "ar", SD: "ar", YE: "ar", SY: "ar", PS: "ar",
  TR: "tr", IR: "fa", AF: "fa", PK: "ur", IN: "hi",
  CN: "zh-CN", TW: "zh-TW", HK: "zh-TW", MO: "zh-TW", JP: "ja", KR: "ko",
  ID: "id", MY: "ms", TH: "th", PH: "tl",
  UZ: "uz", KG: "ky", TJ: "tg", AZ: "az", AM: "hy", GE: "ka", MN: "mn",
  PL: "pl", RO: "ro", MD: "ro", NL: "nl", SR: "nl", CZ: "cs", SK: "sk", HU: "hu", GR: "el", CY: "el",
  BG: "bg", RS: "sr", ME: "sr", HR: "hr", BA: "hr", SI: "sl", LT: "lt", LV: "lv", EE: "et",
  FI: "fi", SE: "sv", NO: "no", DK: "da", IL: "iw",
  NP: "ne", LK: "si", MM: "my", KH: "km", ET: "am", TZ: "sw", SO: "so",
};

/** The language to offer a visitor from `country`, or null for none. */
export function suggestedLanguage(country: string | null | undefined): string | null {
  const code = country ? COUNTRY_LANGUAGE[country.toUpperCase()] : undefined;
  return code && languageByCode(code) ? code : null;
}
