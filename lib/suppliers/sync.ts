import { isRecentlyGone } from "./gone";
import { db } from "@/db/drizzle";
import { supplier, listing } from "@/db/schema";
import { eq, and, notInArray, inArray, lt } from "drizzle-orm";
import { fetchSupplierProducts } from "./adapter";
import { isAccszone } from "./accszone";
import { getUSDtoNGNRate } from "../currency";
import { getMarketplacePricing, marketplacePriceFromCostNgn } from "../pricing";
import { getSupplierRate, refreshAutoRate } from "../supplier-rates";
import type { SupplierProduct } from "./types";

export function inferPlatform(categoryName: string, productName: string): string {
  const combined = `${categoryName} ${productName}`.toLowerCase();
  if (combined.includes("instagram")) return "instagram";
  if (
    combined.includes("facebook") ||
    combined.includes("faceb00k") ||
    combined.includes("facabook")
  ) {
    if (
      /\bsouth america(?:n)?\b/.test(combined) ||
      /\b(argentina|bolivia|brazil|chile|colombia|ecuador|guyana|paraguay|peru|suriname|uruguay|venezuela)\b/.test(combined)
    ) {
      return "south american facebook";
    }
    if (/\b(?:usa|us)\b|\bu\.s\.a?\.?\b|\bunited states(?: of america)?\b/.test(combined)) {
      return "usa facebook";
    }
    if (combined.includes("dating")) return "dating facebook";
    if (combined.includes("marketplace")) return "marketplace facebook";
    if (combined.includes("ads") || combined.includes("bm")) return "ads facebook";
    if (combined.includes("aged") || combined.includes("old")) return "aged facebook";

    const countryMatch = combined.match(/\b(uk|usa|vietnam|philippines|indonesia|thailand|india|mexico|nigeria|germany|france|italy|spain|canada|australia)\b/i);
    if (countryMatch) {
      return `${countryMatch[0].toLowerCase()} facebook`;
    }

    if (combined.includes("new")) return "new facebook";
    if (combined.includes("random")) return "random countries facebook";
    return "facebook";
  }
  if (combined.includes("tiktok")) return "tiktok";
  if (combined.includes("twitter") || combined.includes("x.com"))
    return "twitter";
  if (combined.includes("youtube")) return "youtube";
  if (combined.includes("telegram")) return "telegram";
  if (combined.includes("whatsapp")) return "whatsapp";
  if (combined.includes("vpn")) return "vpn";
  const cat = categoryName.toLowerCase();
  if (cat.includes("vpn")) return "vpn";
  if (cat.includes("facebook")) return "facebook";
  if (cat.includes("instagram")) return "instagram";
  return "other";
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Runs fn over items, a few at a time (each DB call is an HTTP round trip). */
async function eachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

/**
 * After every part of a split (AccsZone) sync has run: listings the feed no
 * longer has were not touched since `before`, so they are switched off.
 */
export async function sweepStaleListings(supplierId: string, before: Date) {
  const removed = await db
    .update(listing)
    .set({ status: "inactive", stock: 0, updatedAt: new Date() })
    .where(
      and(
        eq(listing.supplierId, supplierId),
        eq(listing.status, "active"),
        lt(listing.updatedAt, before),
      ),
    )
    .returning({ id: listing.id });
  return removed.length;
}

/**
 * part: AccsZone only — sync one slice of its catalogue and skip the delisted
 * sweep (call sweepStaleListings once every part is done).
 */
export async function syncListingsForSupplier(supplierId: string, opts: { part?: number } = {}) {
  const [sup] = await db
    .select()
    .from(supplier)
    .where(eq(supplier.id, supplierId))
    .limit(1);

  if (!sup?.apiUrl || !sup?.apiKey) {
    throw new Error(`Supplier ${supplierId} missing apiUrl or apiKey`);
  }

  const data = await fetchSupplierProducts(
    { baseUrl: sup.apiUrl, apiKey: sup.apiKey },
    { part: opts.part },
  );

  if (data.status !== "success" || !Array.isArray(data.categories)) {
    throw new Error("Invalid supplier response");
  }

  // Shop-clone suppliers (AcctShop, ShopViaClone) show their own ₦/$ rate on
  // their storefront: read it (hourly at most) so costs match what they charge.
  if (!isAccszone(sup.apiUrl)) await refreshAutoRate(sup.slug, sup.apiUrl);

  const [pricing, rate, ownRate] = await Promise.all([
    getMarketplacePricing(),
    getUSDtoNGNRate(),
    getSupplierRate(sup.slug),
  ]);

  // AcctShop's API reports prices in cents (e.g. 220 = $2.20); ShopViaClone
  // reports plain USD. Normalise everything to USD before pricing.
  const priceScaleToUsd = sup.slug === "acctshop" ? 0.01 : 1;

  const accszone = isAccszone(sup.apiUrl);
  // One entry per product id (the last wins, as before), so parallel saves never insert it twice.
  const products: SupplierProduct[] = [
    ...new Map<string, SupplierProduct>(
      (data.categories as { id: string; name: string; products: SupplierProduct[] }[]).flatMap((cat) =>
        cat.products.map((p): [string, SupplierProduct] => [
          p.id,
          { ...p, categoryId: p.categoryId ?? cat.id, categoryName: p.categoryName ?? cat.name },
        ]),
      ),
    ).values(),
  ];

  // Existing rows in one query per 500 products, not one per product.
  const existingById = new Map<string, { id: string; metadata: unknown; title: string }>();
  const allIds = [...new Set(products.map((p) => p.id))];
  for (let i = 0; i < allIds.length; i += 500) {
    const rows: { id: string; metadata: unknown; title: string; ext: string | null }[] = await db
      .select({ id: listing.id, metadata: listing.metadata, title: listing.title, ext: listing.externalProductId })
      .from(listing)
      .where(and(eq(listing.supplierId, supplierId), inArray(listing.externalProductId, allIds.slice(i, i + 500))));
    for (const r of rows) if (r.ext) existingById.set(r.ext, r);
  }

  let upserted = 0;
  await eachLimited(products, 8, async (p) => {
    const existing = existingById.get(p.id);

    const supplierPriceUsd = parseFloat(p.price) * priceScaleToUsd;
    const rule = accszone && pricing.accszone ? { ...pricing, ...pricing.accszone } : pricing;
    // What it really costs us in ₦: at the supplier's own rate when set (lib/supplier-rates.ts).
    const costNgn = Math.round(supplierPriceUsd * (ownRate ?? rate) * 100) / 100;
    const ourPriceNgn = marketplacePriceFromCostNgn(costNgn, rule);

    const inferredPlatform = inferPlatform(p.categoryName || "", p.name);
    const regionalFacebookPlatform =
      inferredPlatform === "usa facebook" || inferredPlatform === "south american facebook";
    const platform = regionalFacebookPlatform ? inferredPlatform : p.platform ?? inferredPlatform;

    const slug = `listing-${supplierId}-${p.id}`;
    const stockVal = Math.max(0, Math.trunc(Number(p.amount) || 0));

    const payload = {
      supplierId,
      externalProductId: p.id,
      type: "account" as const,
      platform,
      categoryName: p.categoryName || null,
      title: p.name.slice(0, 500),
      description: p.description?.slice(0, 2000) ?? null,
      slug,
      supplierPrice: String(supplierPriceUsd),
      price: String(Math.round(ourPriceNgn)),
      currency: "NGN",
      stock: stockVal,
      // "source" lets AccsZone logs get their own profit and stay off the public API.
      metadata: {
        min: p.min,
        max: p.max,
        ...(accszone ? { source: "accszone" } : {}),
        // Only stored with the supplier's own rate; otherwise the live site rate applies.
        ...(ownRate ? { costNgn } : {}),
      },
    };

    if (existing) {
      const prevMeta = (existing.metadata as Record<string, unknown> | null) ?? {};
      const isHidden = prevMeta.hidden === true;
      // The supplier refused to sell this recently, whatever its feed says.
      const isGone = isRecentlyGone(prevMeta);
      // A title the admin renamed is kept; the supplier's name doesn't overwrite it.
      const titleLocked = prevMeta.titleLocked === true;
      // Reactivate when restocked; if still out of stock, leave the current
      // status alone so a manual "hide out-of-stock" survives the next sync.
      // A log the admin switched off (metadata.hidden) stays hidden regardless
      // of stock, and we preserve that flag since payload.metadata would
      // otherwise overwrite it.
      await db
        .update(listing)
        .set({
          ...payload,
          ...(titleLocked ? { title: existing.title } : {}),
          metadata: {
            ...payload.metadata,
            ...(isHidden ? { hidden: true } : {}),
            ...(isGone ? { supplierGoneAt: prevMeta.supplierGoneAt } : {}),
            ...(titleLocked ? { titleLocked: true } : {}),
            // The log format AI learned for this listing (lib/log-format-ai.ts).
            ...(prevMeta.logFormat ? { logFormat: prevMeta.logFormat } : {}),
            ...(prevMeta.logFormatTriedAt ? { logFormatTriedAt: prevMeta.logFormatTriedAt } : {}),
          },
          ...(stockVal > 0 && !isHidden && !isGone ? { status: "active" as const } : {}),
          updatedAt: new Date(),
        })
        .where(eq(listing.id, existing.id));
    } else {
      const id = crypto.randomUUID();
      await db.insert(listing).values({
        id,
        ...payload,
        status: stockVal > 0 ? "active" : "inactive",
      });
    }
    upserted++;
  });

  // Products the supplier has delisted never come back through the loop above,
  // so their listings would keep their last-known stock and stay active for
  // ever — and every purchase of one fails at the supplier with "product does
  // not exist", which lands the order in manual_review. Sweep them out here.
  //
  // Guarded on a non-empty feed: a supplier that answers 200 with zero products
  // (a glitch on their side) must not be able to empty the whole storefront.
  const feedProductIds = products.map((p) => p.id);
  let deactivated = 0;
  if (feedProductIds.length > 0 && opts.part === undefined) {
    const removed = await db
      .update(listing)
      .set({ status: "inactive", stock: 0, updatedAt: new Date() })
      .where(
        and(
          eq(listing.supplierId, supplierId),
          eq(listing.status, "active"),
          notInArray(listing.externalProductId, feedProductIds)
        )
      )
      .returning({ id: listing.id });
    deactivated = removed.length;
  }

  return { upserted, total: products.length, deactivated };
}
