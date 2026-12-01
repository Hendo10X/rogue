"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)} days ago`;
}

const ngn = (n: number) => `₦${n.toLocaleString("en-NG")}`;

/**
 * "₦ per $1" for a USD-priced log supplier. The rate read automatically from
 * the supplier's site is used unless the admin types their own number here
 * (an override). Empty box = automatic, else the site rate. Saving re-costs
 * that supplier's logs at once.
 */
export function SupplierRateField({
  supplierId,
  ngnRate,
  autoRate,
  autoCheckedAt,
  autoTriedAt,
  autoError,
  canAutoRate,
  siteRate,
  onSaved,
}: {
  supplierId: string;
  ngnRate: number | null;
  autoRate: number | null;
  autoCheckedAt: string | null;
  autoTriedAt: string | null;
  autoError: string | null;
  canAutoRate: boolean;
  siteRate: number;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(ngnRate != null ? String(ngnRate) : "");
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const dirty = value.trim() !== (ngnRate != null ? String(ngnRate) : "");

  async function checkNow() {
    setChecking(true);
    try {
      const res = await fetch(`/api/admin/suppliers/${supplierId}/rate-check`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't check the rate");
      if (data.error) toast.error(`${data.name}: couldn't read the rate — ${data.error}`);
      else toast.success(`${data.name}: ${ngn(Number(data.autoRate))} per $1 · ${data.recosted} logs re-priced`);
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't check the rate");
    } finally {
      setChecking(false);
    }
  }

  async function save(next: string) {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/suppliers/${supplierId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ngnRate: next.trim() === "" ? null : Number(next) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't save the rate");
      toast.success(
        data.ngnRate == null
          ? `${data.name}: back to ${autoRate ? "the automatic rate" : "the site rate"} · ${data.recosted} logs re-priced`
          : `${data.name}: ${ngn(Number(data.ngnRate))} per $1 · ${data.recosted} logs re-priced`,
      );
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save the rate");
    } finally {
      setSaving(false);
    }
  }

  const status =
    ngnRate != null
      ? `Your own rate${autoRate ? ` · their site says ${ngn(autoRate)}` : ""}`
      : autoRate && autoCheckedAt
        ? `Auto from their site · checked ${ago(autoCheckedAt)}`
        : `Using the site rate (${ngn(siteRate)})`;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <span className="text-xs text-muted-foreground">₦</span>
        <Input
          inputMode="decimal"
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder={(autoRate ?? siteRate).toLocaleString("en-NG")}
          aria-label="Naira this supplier charges for $1 (leave empty for automatic)"
          className="h-8 w-24 text-sm"
          disabled={saving}
        />
        <span className="text-xs text-muted-foreground">per $1</span>
        {dirty && (
          <Button size="sm" className="h-8" onClick={() => save(value)} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        )}
        {!dirty && ngnRate != null && autoRate != null && (
          <Button
            size="sm"
            variant="ghost"
            className="h-8"
            onClick={() => {
              setValue("");
              void save("");
            }}
            disabled={saving}
          >
            Use auto
          </Button>
        )}
        {!dirty && canAutoRate && (
          <Button size="sm" variant="outline" className="h-8" onClick={checkNow} disabled={checking || saving}>
            {checking ? "Checking…" : "Check now"}
          </Button>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">{status}</p>
      {canAutoRate && autoError && (
        <p className="text-[11px] text-red-400">
          Last check{autoTriedAt ? ` (${ago(autoTriedAt)})` : ""} failed: {autoError}
        </p>
      )}
    </div>
  );
}
