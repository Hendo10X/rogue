import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db/drizzle";
import { adminSettings, listing } from "@/db/schema";
import { getSetting, setSetting } from "@/lib/admin-auth";
import { readShopNgnRate } from "@/lib/suppliers/shop-rate";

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
export type SupplierRateInfo = {
  manual: number | null;
  /** The last good automatic reading. */
  auto: AutoRate | null;
  /** When the storefront was last tried, and why that try failed (null = it worked). */
  triedAt: string | null;
  lastError: string | null;
  effective: number | null;
};
/** What's stored per supplier: the last good reading plus the last attempt. */
type AutoState = { auto: AutoRate | null; triedAt: string | null; lastError: string | null };

function num(v: string | null | undefined): number | null {
  const n = parseFloat(v ?? "");
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseAuto(v: string | null | undefined): AutoState {
  try {
    const o = JSON.parse(v ?? "") as { rate?: unknown; checkedAt?: unknown; triedAt?: unknown; lastError?: unknown };
    const rate = Number(o.rate);
    const good = o.rate != null && Number.isFinite(rate) && rate > 0 && typeof o.checkedAt === "string";
    return {
      auto: good ? { rate, checkedAt: o.checkedAt as string } : null,
      triedAt: typeof o.triedAt === "string" ? o.triedAt : typeof o.checkedAt === "string" ? o.checkedAt : null,
      lastError: typeof o.lastError === "string" ? o.lastError : null,
    };
  } catch {
    return { auto: null, triedAt: null, lastError: null };
  }
}

function storeAuto(slug: string, st: AutoState) {
  return setSetting(
    AUTO_KEY(slug),
    JSON.stringify({ rate: st.auto?.rate ?? null, checkedAt: st.auto?.checkedAt ?? null, triedAt: st.triedAt, lastError: st.lastError }),
  );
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
      const info = (out[slug] ??= { manual: null, auto: null, triedAt: null, lastError: null, effective: null });
      if (prefix === "supplier_ngn_rate") info.manual = num(r.value);
      else if (prefix === "supplier_ngn_rate_auto") Object.assign(info, parseAuto(r.value));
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
  return num(manual) ?? parseAuto(auto).auto?.rate ?? null;
}

/** The ₦/$ rate to use for this supplier: its own when known, else the site rate. */
export function rateFor(slug: string | null | undefined, siteRate: number, rates: SupplierRates): number {
  return (slug && rates[slug]) || siteRate;
}

/**
 * Re-reads the supplier's rate from its storefront when the last try is over
 * ~an hour old (or now, with `force` — the admin's "Check now"). A failed or
 * implausible read (outside ₦300–₦10,000, or more than 25% away from the last
 * good rate) keeps the last good rate; why it failed is saved and shown on the
 * Suppliers page. Returns the rate in use and the error, if any. Never throws.
 */
export async function refreshAutoRate(
  slug: string,
  baseUrl: string,
  now = Date.now(),
  { force = false }: { force?: boolean } = {},
): Promise<{ rate: number | null; error: string | null }> {
  try {
    const prev = parseAuto(await getSetting(AUTO_KEY(slug)));
    const lastTry = Date.parse(prev.triedAt ?? "");
    if (!force && Number.isFinite(lastTry) && now - lastTry < AUTO_EVERY_MS) {
      return { rate: prev.auto?.rate ?? null, error: prev.lastError };
    }

    const read = await readShopNgnRate(baseUrl);
    const at = new Date(now).toISOString();
    let error: string | null = read.error ?? null;
    if (read.rate != null) {
      if (read.rate < 300 || read.rate > 10000) error = `₦${read.rate}/$ doesn't look right`;
      else if (prev.auto && Math.abs(read.rate - prev.auto.rate) / prev.auto.rate > MAX_JUMP) {
        error = `₦${read.rate}/$ is too far from the last good ₦${prev.auto.rate}/$`;
      }
    }
    if (!error && read.rate != null) {
      await storeAuto(slug, { auto: { rate: read.rate, checkedAt: at }, triedAt: at, lastError: null });
      return { rate: read.rate, error: null };
    }
    console.error(`[SupplierRate] ${slug}: ${error}`);
    // Remember the attempt (and why) so a site that's down isn't hammered and the admin can see it.
    await storeAuto(slug, { auto: prev.auto, triedAt: at, lastError: error });
    return { rate: prev.auto?.rate ?? null, error };
  } catch (err) {
    console.error("[SupplierRate] refresh failed", slug, err);
    return { rate: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Save (or with `null`, clear) the admin's own rate for a supplier and re-cost
 * its listings at once. Clearing falls back to the automatic rate if there is
 * one, else the site rate.
 */
export async function setSupplierRate(supplierId: string, slug: string, rate: number | null): Promise<number> {
  await setSetting(KEY(slug), rate == null ? "" : String(rate));
  const effective = rate ?? parseAuto(await getSetting(AUTO_KEY(slug))).auto?.rate ?? null;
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
