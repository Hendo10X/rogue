import type { Channel } from "@/lib/bot-pricing";
import { fetchOptions, type Quote } from "./provider";
import { getOtpPricer } from "./settings";

/**
 * The choices a customer gets for one country + app: the same app is sold at
 * several prices (different number suppliers). An option is named by its ₦
 * price, so neither the supplier nor our cost is ever sent to the customer.
 */
export type OtpOption = { priceNgn: number; stock: number; successRate: number | null };
export type PricedOption = { option: OtpOption; quote: Quote };

const MAX_OPTIONS = 8;

/** Quotes grouped by ₦ price, cheapest first; the first quote of a group is the one bought. */
export async function pricedOptions(country: string, app: string, channel: Channel = "web"): Promise<PricedOption[]> {
  const [quotes, price] = await Promise.all([fetchOptions(country, app), getOtpPricer(channel)]);
  const byPrice = new Map<number, PricedOption>();
  for (const quote of quotes) {
    const priceNgn = price(quote.priceUsd);
    const same = byPrice.get(priceNgn);
    if (same) same.option.stock += quote.stock;
    else byPrice.set(priceNgn, { quote, option: { priceNgn, stock: quote.stock, successRate: quote.successRate ?? null } });
  }
  return [...byPrice.values()].slice(0, MAX_OPTIONS);
}

/**
 * The option a customer picked, from a fresh list. The exchange rate may have
 * moved a little since they saw it: they get it when it costs the same or
 * slightly less now, and are never charged more than the price they tapped.
 */
export function pickOption(list: PricedOption[], chosenNgn: number): PricedOption | null {
  return list.filter((o) => o.option.priceNgn <= chosenNgn && o.option.priceNgn >= chosenNgn * 0.97).at(-1) ?? null;
}
