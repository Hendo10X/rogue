import { db } from "@/db/drizzle";
import { listing } from "@/db/schema";
import { eq } from "drizzle-orm";
import { fetchSupplierProducts, type SupplierConfig } from "./adapter";
import { isAccszone } from "./accszone";

/**
 * Supplier stock, checked at the moment of sale.
 *
 * The catalogue sync runs every 15 minutes, so a product can sell out at the
 * supplier while our listing still shows stock. Buying it then fails at the
 * supplier ("Số lượng còn lại trong hệ thống không đủ" from AcctShop), and the
 * customer is charged, refunded and told nothing useful. Asking the supplier
 * how many are left just before charging stops most of those.
 */

/**
 * How many of a product the supplier has right now, or null when we couldn't
 * find out (supplier slow or down, product missing from the feed, AccsZone).
 * Null means "don't know": callers carry on with the sale as before rather
 * than turning customers away because a feed blinked.
 */
export async function liveSupplierStock(
  config: SupplierConfig,
  externalProductId: string,
): Promise<number | null> {
  // AccsZone's catalogue is rate limited and takes minutes to read in full.
  if (isAccszone(config.baseUrl)) return null;
  try {
    const data = await fetchSupplierProducts(config, { live: true });
    if (data?.status !== "success" || !Array.isArray(data.categories)) return null;
    for (const cat of data.categories) {
      for (const p of cat.products ?? []) {
        if (String(p.id) === String(externalProductId)) {
          const n = Math.trunc(Number(p.amount));
          return Number.isFinite(n) ? Math.max(0, n) : null;
        }
      }
    }
    return null;
  } catch (err) {
    console.warn(`[Suppliers] live stock check failed for ${externalProductId}`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** Sets a listing's stock to what the supplier has. Never throws. */
export async function setListingStock(listingId: string, stock: number): Promise<void> {
  try {
    await db
      .update(listing)
      .set({ stock: Math.max(0, stock), updatedAt: new Date() })
      .where(eq(listing.id, listingId));
  } catch (err) {
    console.error(`[Suppliers] couldn't update stock for listing ${listingId}`, err);
  }
}

/**
 * Checks the supplier has enough before a sale and keeps our stock in line.
 * Returns the customer-facing reason to stop, or null to go ahead.
 */
export async function supplierStockShortfall(
  config: SupplierConfig,
  list: { id: string; externalProductId: string; stock: number },
  quantity: number,
): Promise<string | null> {
  const live = await liveSupplierStock(config, list.externalProductId);
  if (live == null) return null;
  if (live !== list.stock) await setListingStock(list.id, live);
  if (live >= quantity) return null;
  return live === 0 ? "This log is out of stock." : `Only ${live} left in stock.`;
}
