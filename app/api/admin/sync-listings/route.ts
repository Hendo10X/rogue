import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
// AccsZone alone takes a minute or two (rate limited catalogue).
export const maxDuration = 300;
import { cookies } from "next/headers";
import { db } from "@/db/drizzle";
import { supplier } from "@/db/schema";
import { eq } from "drizzle-orm";
import { syncListingsForSupplier } from "@/lib/suppliers/sync";
import { verifyAdminSession } from "@/lib/admin-auth";

async function requireAdmin() {
  const cookieStore = await cookies();
  const token = cookieStore.get("admin_session")?.value;
  if (!token) return null;
  return verifyAdminSession(token);
}

const SUPPLIERS = [
  {
    id: "supplier-shopviaclone",
    name: "ShopViaClone",
    slug: "shopviaclone",
    apiUrl: "https://shopviaclone22.com",
    apiKey: process.env.SUPPLIER_SHOPVIACLONE_API_KEY ?? "",
  },
  {
    id: "supplier-acctshop",
    name: "AcctShop",
    slug: "acctshop",
    apiUrl: "https://acctshop.com",
    apiKey: process.env.SUPPLIER_ACCTSHOP_API_KEY ?? "",
  },
];

/** The suppliers a re-sync covers, so the page can sync them one request at a time. */
export async function GET() {
  const admin = await requireAdmin();
  if (!admin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const rows = await db
    .select({ id: supplier.id, name: supplier.name, status: supplier.status })
    .from(supplier);
  return NextResponse.json({ suppliers: rows });
}

/**
 * Syncs every supplier, or only `?supplierId=` when given. The admin page
 * sends one request per supplier so each gets its own 300s — all of them in
 * one request ran past Vercel's limit and the button spun forever.
 */
export async function POST(req: Request) {
  const admin = await requireAdmin();
  if (!admin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let suppliers = await db.select().from(supplier);

  if (suppliers.length === 0) {
    for (const s of SUPPLIERS) {
      if (!s.apiKey) continue;
      const [existing] = await db
        .select()
        .from(supplier)
        .where(eq(supplier.id, s.id))
        .limit(1);
      if (!existing) {
        await db.insert(supplier).values(s);
      }
    }
    suppliers = await db.select().from(supplier);
  }

  if (suppliers.length === 0) {
    return NextResponse.json(
      {
        error:
          "No suppliers configured. Add SUPPLIER_SHOPVIACLONE_API_KEY to .env",
        results: [],
      },
      { status: 400 },
    );
  }

  const only = new URL(req.url).searchParams.get("supplierId");
  if (only) suppliers = suppliers.filter((s: typeof supplier.$inferSelect) => s.id === only);

  const results: {
    supplierId: string;
    upserted: number;
    total: number;
    deactivated: number;
    error?: string;
    skipped?: string;
  }[] = [];

  for (const sup of suppliers) {
    try {
      // Deactivated suppliers are skipped, not synced — otherwise a re-sync
      // would undo "Deactivate listings" and put them back on the storefront.
      if (sup.status !== "active") {
        results.push({
          supplierId: sup.id,
          upserted: 0,
          total: 0,
          deactivated: 0,
          skipped: "Supplier is inactive",
        });
        continue;
      }
      if (!sup.apiUrl || !sup.apiKey) {
        results.push({
          supplierId: sup.id,
          upserted: 0,
          total: 0,
          deactivated: 0,
          error: "Missing apiUrl or apiKey",
        });
        continue;
      }
      const r = await syncListingsForSupplier(sup.id);
      results.push({ supplierId: sup.id, ...r });
    } catch (e) {
      results.push({
        supplierId: sup.id,
        upserted: 0,
        total: 0,
        deactivated: 0,
        error: e instanceof Error ? e.message : "Sync failed",
      });
    }
  }

  return NextResponse.json({ results });
}
