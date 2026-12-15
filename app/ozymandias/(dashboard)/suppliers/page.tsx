"use client";

import { useEffect, useState } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "sonner";
import { SupplierRateField } from "@/components/admin/supplier-rate-field";

interface SupplierRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  balance: string;
  low?: boolean;
  /** USD-priced log suppliers: their own ₦/$ rate (null = site rate). */
  ngnRate?: number | null;
  /** Read automatically from the supplier's storefront at each sync. */
  autoRate?: number | null;
  autoCheckedAt?: string | null;
  autoTriedAt?: string | null;
  autoError?: string | null;
  canAutoRate?: boolean;
  siteRate?: number;
}

// Rows that only show a balance: no listings to hide, nothing to remove.
const BALANCE_ONLY = new Set(["boosting", "proxy-seller", "otp-grizzly", "otp-smspool"]);

function fetchSuppliers() {
  return fetch("/api/admin/suppliers")
    .then((r) => r.json())
    .then((data) => (Array.isArray(data) ? data : []));
}

interface SyncResult {
  supplierId: string;
  upserted: number;
  total: number;
  deactivated?: number;
  error?: string;
  skipped?: string;
}

export default function AdminSuppliersPage() {
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [syncing, setSyncing] = useState(false);
  /** "AccsZone (2/4)" while a re-sync runs. */
  const [syncStep, setSyncStep] = useState("");
  const [hiding, setHiding] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [deactivatingId, setDeactivatingId] = useState<string | null>(null);

  useEffect(() => {
    fetchSuppliers()
      .then(setSuppliers)
      .finally(() => setLoading(false));
  }, []);

  async function handleSeedSuppliers() {
    setSeeding(true);
    try {
      const res = await fetch("/api/admin/seed-suppliers", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Seed failed");
      const added = data.inserted?.length ?? 0;
      const refreshed = data.updated?.length ?? 0;
      toast.success(
        added || refreshed
          ? `Suppliers ready (${added} added, ${refreshed} updated)`
          : "Suppliers ready",
      );
      const next = await fetchSuppliers();
      setSuppliers(next);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Seed failed");
    } finally {
      setSeeding(false);
    }
  }

  async function handleResync() {
    setSyncing(true);
    try {
      // One request per supplier: each gets the server's full 5 minutes, and a
      // stuck one ends with an error instead of an endless spinner.
      const listRes = await fetch("/api/admin/sync-listings");
      const listData = await listRes.json().catch(() => ({}));
      if (!listRes.ok) throw new Error(listData.error ?? "Re-sync failed");
      const list: { id: string; name: string; parts?: number }[] = Array.isArray(listData.suppliers) ? listData.suppliers : [];
      const startedAt: string = listData.now ?? new Date().toISOString();

      const results: SyncResult[] = [];
      const syncOne = async (query: string) => {
        const res = await fetch(`/api/admin/sync-listings${query}`, {
          method: "POST",
          signal: AbortSignal.timeout(310_000),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data) {
          throw new Error(data?.error ?? (res.status === 504 ? "took longer than 5 minutes" : `HTTP ${res.status}`));
        }
        return Array.isArray(data.results) ? (data.results as SyncResult[]) : [];
      };
      if (list.length === 0) {
        // No suppliers yet: the server seeds the defaults and syncs them.
        setSyncStep("suppliers");
        results.push(...(await syncOne("")));
      }
      for (const [i, s] of list.entries()) {
        const id = encodeURIComponent(s.id);
        const parts = s.parts ?? 1;
        try {
          if (parts <= 1) {
            setSyncStep(`${s.name} (${i + 1}/${list.length})`);
            results.push(...(await syncOne(`?supplierId=${id}`)));
          } else {
            // Too big for one request: each part has its own 5 minutes.
            const total: SyncResult = { supplierId: s.id, upserted: 0, total: 0, deactivated: 0 };
            for (let part = 0; part < parts; part++) {
              setSyncStep(`${s.name} part ${part + 1}/${parts} (${i + 1}/${list.length})`);
              const [r] = await syncOne(`?supplierId=${id}&part=${part}`);
              if (r?.error) throw new Error(`part ${part + 1}: ${r.error}`);
              total.upserted += r?.upserted ?? 0;
              total.total += r?.total ?? 0;
            }
            // Only once every part worked: switch off what the supplier no longer lists.
            const [sw] = await syncOne(`?supplierId=${id}&sweepBefore=${encodeURIComponent(startedAt)}`);
            total.deactivated = sw?.deactivated ?? 0;
            results.push(total);
          }
        } catch (e) {
          const msg =
            e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")
              ? "took longer than 5 minutes"
              : e instanceof Error
                ? e.message
                : "Sync failed";
          results.push({ supplierId: s.name, upserted: 0, total: 0, error: msg });
        }
      }

      const totalUpserted = results.reduce((sum, r) => sum + (r.upserted ?? 0), 0);
      const failed = results.filter((r) => r.error);
      const skipped = results.filter((r) => r.skipped);
      const totalDeactivated = results.reduce(
        (sum, r) => sum + (r.deactivated ?? 0),
        0,
      );
      const suffix =
        (totalDeactivated > 0
          ? `; ${totalDeactivated} delisted product${totalDeactivated === 1 ? "" : "s"} hidden`
          : "") +
        (skipped.length > 0
          ? `; skipped ${skipped.map((r) => r.supplierId).join(", ")} (inactive)`
          : "");

      if (failed.length > 0) {
        toast.warning(
          `Synced ${totalUpserted} listing${totalUpserted === 1 ? "" : "s"}${suffix}; ${failed.length} supplier${failed.length === 1 ? "" : "s"} failed: ${failed
            .map((r) => `${r.supplierId} (${r.error})`)
            .join(", ")}`
        );
      } else {
        toast.success(
          `Re-synced ${totalUpserted} listing${totalUpserted === 1 ? "" : "s"} from ${results.length - skipped.length} supplier${results.length - skipped.length === 1 ? "" : "s"}${suffix}`
        );
      }

      const next = await fetchSuppliers();
      setSuppliers(next);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Re-sync failed");
    } finally {
      setSyncing(false);
      setSyncStep("");
    }
  }

  async function handleHideOutOfStock() {
    if (
      !window.confirm(
        "Hide all out-of-stock products from the marketplace? Restocked items come back on the next sync.",
      )
    ) {
      return;
    }
    setHiding(true);
    try {
      const res = await fetch("/api/admin/listings/deactivate-zero-stock", {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to hide products");
      const n = data.deactivated ?? 0;
      toast.success(
        n > 0
          ? `Hid ${n} out-of-stock product${n === 1 ? "" : "s"}`
          : "No out-of-stock products to hide",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to hide products");
    } finally {
      setHiding(false);
    }
  }

  async function handleDeactivateListings(s: SupplierRow) {
    if (
      !window.confirm(
        `Take all of "${s.name}" listings off the storefront?\n\n` +
          `• Nothing is deleted — the listings are only hidden.\n` +
          `• The supplier is marked inactive, so a re-sync won't bring them back.\n` +
          `• Reversible: re-seed the supplier and re-sync to restore them.\n\n` +
          `Use this for a supplier that is no longer connected, whose orders would otherwise fail into manual review.`,
      )
    ) {
      return;
    }
    setDeactivatingId(s.id);
    try {
      const res = await fetch(
        `/api/admin/suppliers/${s.id}/deactivate-listings`,
        { method: "POST" },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to deactivate listings");
      const n = data.deactivated ?? 0;
      toast.success(
        n > 0
          ? `${data.name}: ${n} listing${n === 1 ? "" : "s"} hidden, supplier deactivated`
          : `${data.name}: no active listings, supplier deactivated`,
      );
      const next = await fetchSuppliers();
      setSuppliers(next);
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Failed to deactivate listings",
      );
    } finally {
      setDeactivatingId(null);
    }
  }

  async function handleRemove(s: SupplierRow) {
    if (
      !window.confirm(
        `Remove "${s.name}" from the web app?\n\n` +
          `• Listings that were never sold will be permanently deleted.\n` +
          `• Listings with order history are kept but hidden from the store (to preserve customer records).\n` +
          `• The supplier is deleted if nothing references it, otherwise deactivated.\n\n` +
          `This cannot be undone.`,
      )
    ) {
      return;
    }
    setRemovingId(s.id);
    try {
      const res = await fetch(`/api/admin/suppliers/${s.id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Remove failed");
      toast.success(
        `${data.name}: ${data.supplierRemoved ? "supplier deleted" : "supplier deactivated"}, ` +
          `${data.deletedListings} listing${data.deletedListings === 1 ? "" : "s"} deleted` +
          (data.retainedListings > 0
            ? `, ${data.retainedListings} kept for order history`
            : ""),
      );
      const next = await fetchSuppliers();
      setSuppliers(next);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Remove failed");
    } finally {
      setRemovingId(null);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="flex flex-col gap-1.5"><h1 className="text-2xl font-semibold tracking-[-0.03em]">Suppliers</h1></div>
        <p className="text-muted-foreground">Loading…</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1.5"><h1 className="text-2xl font-semibold tracking-[-0.03em]">Suppliers</h1></div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={handleSeedSuppliers}
            disabled={seeding || syncing || hiding}
          >
            {seeding ? (
              <>
                <Spinner className="mr-2 size-4" />
                Seeding...
              </>
            ) : (
              "Seed Suppliers"
            )}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleHideOutOfStock}
            disabled={hiding || seeding || syncing}
          >
            {hiding ? (
              <>
                <Spinner className="mr-2 size-4" />
                Hiding...
              </>
            ) : (
              "Hide out-of-stock"
            )}
          </Button>
          <Button
            size="sm"
            onClick={handleResync}
            disabled={syncing || seeding}
          >
            {syncing ? (
              <>
                <Spinner className="mr-2 size-4" />
                {syncStep ? `Syncing ${syncStep}…` : "Re-syncing..."}
              </>
            ) : (
              "Re-sync Listings"
            )}
          </Button>
        </div>
      </div>
      {/* Desktop table */}
      <div className="surface hidden overflow-hidden rounded-2xl p-1.5 md:block">
        <Table>
          <TableHeader>
            <TableRow >
              <TableHead>Name</TableHead>
              <TableHead>Slug</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Balance</TableHead>
              <TableHead>Their ₦ rate</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {suppliers.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-muted-foreground py-8">
                  No suppliers configured
                </TableCell>
              </TableRow>
            ) : (
              suppliers.map((s) => (
                <TableRow key={s.id} >
                  <TableCell>{s.name}</TableCell>
                  <TableCell className="font-mono text-xs">{s.slug}</TableCell>
                  <TableCell>{s.status}</TableCell>
                  <TableCell>
                    <span className={s.low ? "font-semibold text-red-400" : ""}>
                      {s.balance}
                    </span>
                    {s.low && (
                      <span className="ml-2 bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-400">
                        Low — top up
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    {s.siteRate != null ? (
                      <SupplierRateField
                        supplierId={s.id}
                        ngnRate={s.ngnRate ?? null}
                        autoRate={s.autoRate ?? null}
                        autoCheckedAt={s.autoCheckedAt ?? null}
                        autoTriedAt={s.autoTriedAt ?? null}
                        autoError={s.autoError ?? null}
                        canAutoRate={s.canAutoRate ?? false}
                        siteRate={s.siteRate}
                        onSaved={() => fetchSuppliers().then(setSuppliers)}
                      />
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {BALANCE_ONLY.has(s.slug) ? null : (
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDeactivateListings(s)}
                          disabled={
                            deactivatingId === s.id ||
                            removingId === s.id ||
                            seeding ||
                            syncing
                          }
                        >
                          {deactivatingId === s.id ? (
                            <>
                              <Spinner className="mr-2 size-4" />
                              Hiding...
                            </>
                          ) : (
                            "Deactivate listings"
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-red-600 hover:text-red-400"
                          onClick={() => handleRemove(s)}
                          disabled={
                            removingId === s.id ||
                            deactivatingId === s.id ||
                            seeding ||
                            syncing
                          }
                        >
                          {removingId === s.id ? (
                            <>
                              <Spinner className="mr-2 size-4" />
                              Removing...
                            </>
                          ) : (
                            "Remove"
                          )}
                        </Button>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {/* Mobile cards */}
      <div className="flex flex-col gap-3 md:hidden">
        {suppliers.length === 0 ? (
          <div className="surface rounded-2xl p-10 text-center text-sm text-muted-foreground">
            No suppliers configured
          </div>
        ) : (
          suppliers.map((s) => (
            <div key={s.id} className="space-y-2 surface rounded-2xl p-4">
              <div className="flex items-center justify-between">
                <p className="font-medium">{s.name}</p>
                <span className="text-xs capitalize bg-muted px-2 py-0.5">{s.status}</span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div>
                  <p className="text-muted-foreground text-xs">Slug</p>
                  <p className="font-mono text-xs">{s.slug}</p>
                </div>
                <div>
                  <p className="text-muted-foreground text-xs">Balance</p>
                  <p className={s.low ? "font-semibold text-red-400" : ""}>
                    {s.balance}
                    {s.low && " · Low"}
                  </p>
                </div>
              </div>
              {s.siteRate != null && (
                <div>
                  <p className="mb-1 text-muted-foreground text-xs">Their ₦ rate</p>
                  <SupplierRateField
                    supplierId={s.id}
                    ngnRate={s.ngnRate ?? null}
                    autoRate={s.autoRate ?? null}
                    autoCheckedAt={s.autoCheckedAt ?? null}
                    autoTriedAt={s.autoTriedAt ?? null}
                    autoError={s.autoError ?? null}
                    canAutoRate={s.canAutoRate ?? false}
                    siteRate={s.siteRate}
                    onSaved={() => fetchSuppliers().then(setSuppliers)}
                  />
                </div>
              )}
              {!BALANCE_ONLY.has(s.slug) && (
                <div className="flex flex-col gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    onClick={() => handleDeactivateListings(s)}
                    disabled={
                      deactivatingId === s.id ||
                      removingId === s.id ||
                      seeding ||
                      syncing
                    }
                  >
                    {deactivatingId === s.id ? (
                      <>
                        <Spinner className="mr-2 size-4" />
                        Hiding...
                      </>
                    ) : (
                      "Deactivate listings"
                    )}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full text-red-400"
                    onClick={() => handleRemove(s)}
                    disabled={
                      removingId === s.id ||
                      deactivatingId === s.id ||
                      seeding ||
                      syncing
                    }
                  >
                    {removingId === s.id ? (
                      <>
                        <Spinner className="mr-2 size-4" />
                        Removing...
                      </>
                    ) : (
                      "Remove"
                    )}
                  </Button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
