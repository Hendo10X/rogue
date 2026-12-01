import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db/drizzle";
import { adminSettings, listing } from "@/db/schema";
import { getSetting, setSetting } from "@/lib/admin-auth";

/**
 * What each log supplier really charges in ₦ for $1.
 *
 * AcctShop, ShopViaClone and AccsZone price logs in USD, but you fund them in
 * Naira at *their* exchange rate, not the market rate the site uses. AcctShop,
 * for example, shows a $4.45 log as ₦6,900 (≈ ₦1,550/$) while the market rate
 * is ≈ ₦1,370/$ — so pricing at the market rate thought that log cost ₦6,100
 * and "+₦1,000 profit" sold it at ₦7,100: almost no profit.
 *
 * With a supplier's rate set, a listing's cost is stored in ₦ at sync
 * (`metadata.costNgn` = USD price × that rate), every price is that cost plus
 * the profit, and its balance is shown in ₦ at the same rate — so cost, price
 * and balance all match what the supplier itself shows. Unset = the site rate.
 */
export const USD_LOG_SUPPLIERS = ["acctshop", "shopviaclone", "accszone"] as const;

const KEY = (slug: string) => `supplier_ngn_rate:${slug}`;

export type SupplierRates = Record<string, number>;

/** Every supplier's own ₦/$ rate that's been set (slug → rate). */
export async function getSupplierRates(): Promise<SupplierRates> {
  const out: SupplierRates = {};
  try {
    const rows = await db
      .select({ key: adminSettings.key, value: adminSettings.value })
      .from(adminSettings)
      .where(sql`${adminSettings.key} LIKE 'supplier_ngn_rate:%'`);
    for (const r of rows as { key: string; value: string }[]) {
      const n = parseFloat(r.value);
      if (Number.isFinite(n) && n > 0) out[r.key.slice("supplier_ngn_rate:".length)] = n;
    }
  } catch {
    /* settings table unreachable: everything falls back to the site rate */
  }
  return out;
}

export async function getSupplierRate(slug: string): Promise<number | null> {
  const n = parseFloat((await getSetting(KEY(slug))) ?? "");
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The ₦/$ rate to use for this supplier: its own when set, else the site rate. */
export function rateFor(slug: string | null | undefined, siteRate: number, rates: SupplierRates): number {
  return (slug && rates[slug]) || siteRate;
}

/**
 * Save (or with `null`, clear) a supplier's rate and re-cost its listings at
 * once, so prices change immediately instead of at the next sync.
 */
export async function setSupplierRate(supplierId: string, slug: string, rate: number | null): Promise<number> {
  await setSetting(KEY(slug), rate == null ? "" : String(rate));
  const notManual = sql`((${listing.metadata} ->> 'manual') IS DISTINCT FROM 'true')`;
  const updated = await db
    .update(listing)
    .set({
      metadata:
        rate == null
          ? sql`coalesce(${listing.metadata}, '{}'::jsonb) - 'costNgn'`
          : sql`coalesce(${listing.metadata}, '{}'::jsonb) || jsonb_build_object('costNgn', round(${listing.supplierPrice}::numeric * ${rate}, 2))`,
    })
    .where(and(eq(listing.supplierId, supplierId), notManual))
    .returning({ id: listing.id });
  return updated.length;
}

/** SQL for a listing's ₦ cost: its stored supplier-rate cost, else USD × the site rate. */
export function listingCostSql(siteRate: number) {
  return sql`coalesce((${listing.metadata} ->> 'costNgn')::numeric, ${listing.supplierPrice}::numeric * ${siteRate})`;
}
