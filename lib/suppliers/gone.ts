import { db } from "@/db/drizzle";
import { listing } from "@/db/schema";
import { eq } from "drizzle-orm";

/**
 * Some suppliers keep a product in their feed, with stock, after they stop
 * selling it. Once they reject a purchase that way the listing is hidden, and
 * the sync leaves it hidden for this long before giving it another chance.
 */
const GONE_FOR_MS = 24 * 60 * 60 * 1000;

export function isRecentlyGone(metadata: unknown): boolean {
  const at = (metadata as { supplierGoneAt?: unknown } | null)?.supplierGoneAt;
  const t = typeof at === "string" ? Date.parse(at) : NaN;
  return Number.isFinite(t) && Date.now() - t < GONE_FOR_MS;
}

/** Takes a listing off the store. Never throws: the buyer's refund comes first. */
export async function hideGoneListing(listingId: string): Promise<void> {
  try {
    const [row] = await db.select({ metadata: listing.metadata }).from(listing).where(eq(listing.id, listingId)).limit(1);
    const metadata = (row?.metadata as Record<string, unknown> | null) ?? {};
    await db
      .update(listing)
      .set({ status: "inactive", metadata: { ...metadata, supplierGoneAt: new Date().toISOString() }, updatedAt: new Date() })
      .where(eq(listing.id, listingId));
  } catch (err) {
    console.error(`[Suppliers] couldn't hide listing ${listingId}`, err);
  }
}
