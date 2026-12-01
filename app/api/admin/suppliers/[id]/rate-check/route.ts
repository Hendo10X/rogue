import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db/drizzle";
import { supplier } from "@/db/schema";
import { verifyAdminSession } from "@/lib/admin-auth";
import { getSupplierRate, recostListings, refreshAutoRate } from "@/lib/supplier-rates";
import { isAccszone } from "@/lib/suppliers/accszone";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST — the admin's "Check now": read this supplier's ₦/$ rate from its
 * storefront right away (instead of waiting for the hourly sync), and re-price
 * its logs at whatever rate is now in use. Says why if the site couldn't be read.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const token = (await cookies()).get("admin_session")?.value;
  if (!token || !(await verifyAdminSession(token))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const [sup] = await db.select().from(supplier).where(eq(supplier.id, id)).limit(1);
  if (!sup) return NextResponse.json({ error: "Supplier not found" }, { status: 404 });
  if (!sup.apiUrl || sup.apiUrl.startsWith("manual") || isAccszone(sup.apiUrl)) {
    return NextResponse.json({ error: "This supplier's rate can't be read automatically. Type it in instead." }, { status: 400 });
  }

  const { rate, error } = await refreshAutoRate(sup.slug, sup.apiUrl, Date.now(), { force: true });
  // Re-price at the rate now in use (the admin's own number still wins).
  const inUse = await getSupplierRate(sup.slug);
  const recosted = inUse != null ? await recostListings(sup.id, inUse) : 0;
  return NextResponse.json({ ok: !error, name: sup.name, autoRate: rate, error, inUse, recosted });
}
