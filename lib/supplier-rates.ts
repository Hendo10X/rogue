import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db/drizzle";
import { adminSettings, listing } from "@/db/schema";
import { getSetting, setSetting } from "@/lib/admin-auth";
import { fetchShopNgnRate } from "@/lib/suppliers/shop-rate";

/**
 * What each log supplier really charges in ₦ for $1.
 *
 * AcctShop, ShopViaClone and AccsZone price logs in USD, but you fund them in
 * Naira at *their* exchange rate, not the market rate the site uses. AcctShop,
 * for example, shows a $4.45 log as ₦6,900 (₦1,550/$) while the market rate
 * is ≈ ₦1,370/$ — so pricing at the market rate thought that log cost ₦6,100
 * and "+₦1,000 profit" sold it at ₦7,100: almost no profit.
 *
 * The rate used for a supplier, in order:
 *  1. the admin's own number (Suppliers → "Their ₦ rate"), when typed in;
 *  2. the rate read automatically from the supplier's storefront at each sync
 *     (lib/suppliers/shop-rate.ts) — AcctShop's USD/NGN switch;
 *  3. the site's market rate.
 * With 1 or 2, a listing's cost is stored in ₦ at sync (`metadata.costNgn` =
 * USD price × that rate), every price is that cost plus the profit, and the
 * balance is shown in ₦ at the same rate — so cost, price and balance all
 * match what the supplier itself shows.
 */
export const USD_LOG_SUPPLIERS = ["acctshop", "shopviaclone", "accszone"] as const;

const KEY = (slug: string) => `supplier_ngn_rate:${slug}`;
const AUTO_KEY = (slug: string) => `supplier_ngn_rate_auto:${slug}`;

/** Re-read the storefront at most this often (syncs run hourly). */
const AUTO_EVERY_MS = 50 * 60 * 1000;
/** A new reading this far from the last good one is treated as a bad read. */
const MAX_JUMP = 0.25;

export type SupplierRates = Record<string, number>;
export type AutoRate = { rate: number; checkedAt: string };
export type SupplierRateInfo = { manual: number | null; auto: AutoRate | null; effective: number | null };

function num(v: string | null | undefined): number | null {
  const n = parseFloat(v ?? "");
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseAuto(v: string | null | undefined): (AutoRate & { triedAt?: string }) | null {
  try {
    const o = JSON.parse(v ?? "") as { rate?: unknown; checkedAt?: unknown; triedAt?: unknown };
    const rate = Number(o.rate);
    if (!(Number.isFinite(rate) && rate > 0) || typeof o.checkedAt !== "string") return null;
    return { rate, checkedAt: o.checkedAt, ...(typeof o.triedAt === "string" ? { triedAt: o.triedAt } : {}) };
  } catch {
    return null;
  }
}

/** The rate each supplier uses (slug → rate): the admin's own, else the automatic one. */
export async function getSupplierRates(): Promise<SupplierRates> {
  return Object.fromEntries(
    Object.entries(await getAllRateInfo())
      .filter(([, i]) => i.effective != null)
      .map(([slug, i]) => [slug, i.effective!]),
  );
}

/** Manual and automatic rates for every supplier that has either. */
export async function getAllRateInfo(): Promise<Record<string, SupplierRateInfo>> {
  const out: Record<string, SupplierRateInfo> = {};
  try {
    const rows = await db
      .select({ key: adminSettings.key, value: adminSettings.value })
      .from(adminSettings)
      .where(sql`${adminSettings.key} LIKE 'supplier_ngn_rate%'`);
    for (const r of rows as { key: string; value: string }[]) {
      const [prefix, slug] = r.key.split(":");
      if (!slug) continue;
      const info = (out[slug] ??= { manual: null, auto: null, effective: null });
      if (prefix === "supplier_ngn_rate") info.manual = num(r.value);
      else if (prefix === "supplier_ngn_rate_auto") {
        const a = parseAuto(r.value);
        info.auto = a ? { rate: a.rate, checkedAt: a.checkedAt } : null;
      }
    }
    for (const i of Object.values(out)) i.effective = i.manual ?? i.auto?.rate ?? null;
  } catch {
    /* settings table unreachable: everything falls back to the site rate */
  }
  return out;
}

/** The rate this supplier uses (admin's own, else automatic), or null for the site rate. */
export async function getSupplierRate(slug: string): Promise<number | null> {
  const [manual, auto] = await Promise.all([getSetting(KEY(slug)), getSetting(AUTO_KEY(slug))]);
  return num(manual) ?? parseAuto(auto)?.rate ?? null;
}

/** The ₦/$ rate to use for this supplier: its own when known, else the site rate. */
export function rateFor(slug: string | null | undefined, siteRate: number, rates: SupplierRates): number {
  return (slug && rates[slug]) || siteRate;
}

/**
 * Re-reads the supplier's rate from its storefront when the last try is over
 * ~an hour old. A failed or implausible read (outside ₦300–₦10,000, or more
 * than 25% away from the last good rate) keeps the last good rate. Never throws.
 */
export async function refreshAutoRate(slug: string, baseUrl: string, now = Date.now()): Promise<number | null> {
  try {
    const prev = parseAuto(await getSetting(AUTO_KEY(slug)));
    const lastTry = Date.parse(prev?.triedAt ?? prev?.checkedAt ?? "");
    if (Number.isFinite(lastTry) && now - lastTry < AUTO_EVERY_MS) return prev?.rate ?? null;

    const read = await fetchShopNgnRate(baseUrl);
    const plausible =
      read != null && read >= 300 && read <= 10000 && (!prev || Math.abs(read - prev.rate) / prev.rate <= MAX_JUMP);
    const at = new Date(now).toISOString();
    if (plausible) {
      await setSetting(AUTO_KEY(slug), JSON.stringify({ rate: read, checkedAt: at, triedAt: at }));
      return read;
    }
    if (read != null) console.error(`[SupplierRate] ignored ${slug} reading ₦${read}/$ (last good: ${prev?.rate ?? "none"})`);
    // Remember the attempt so a site that's down isn't hammered every page load.
    if (prev) await setSetting(AUTO_KEY(slug), JSON.stringify({ ...prev, triedAt: at }));
    return prev?.rate ?? null;
  } catch (err) {
    console.error("[SupplierRate] refresh failed", slug, err);
    return null;
  }
}

/**
 * Save (or with `null`, clear) the admin's own rate for a supplier and re-cost
 * its listings at once. Clearing falls back to the automatic rate if there is
 * one, else the site rate.
 */
export async function setSupplierRate(supplierId: string, slug: string, rate: number | null): Promise<number> {
  await setSetting(KEY(slug), rate == null ? "" : String(rate));
  const effective = rate ?? parseAuto(await getSetting(AUTO_KEY(slug)))?.rate ?? null;
  return recostListings(supplierId, effective);
}

/** Store each listing's ₦ cost at this rate (null: remove it, so the site rate applies). */
export async function recostListings(supplierId: string, rate: number | null): Promise<number> {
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
