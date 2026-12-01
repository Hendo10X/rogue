"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

/**
 * "₦ per $1" for a USD-priced log supplier: what it really charges you when you
 * fund it. Empty = the site rate. Saving re-costs that supplier's logs at once.
 */
export function SupplierRateField({
  supplierId,
  ngnRate,
  siteRate,
  onSaved,
}: {
  supplierId: string;
  ngnRate: number | null;
  siteRate: number;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(ngnRate != null ? String(ngnRate) : "");
  const [saving, setSaving] = useState(false);
  const dirty = value.trim() !== (ngnRate != null ? String(ngnRate) : "");

  async function save() {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/suppliers/${supplierId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ngnRate: value.trim() === "" ? null : Number(value) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't save the rate");
      toast.success(
        data.ngnRate == null
          ? `${data.name}: back to the site rate · ${data.recosted} logs re-priced`
          : `${data.name}: ₦${Number(data.ngnRate).toLocaleString("en-NG")} per $1 · ${data.recosted} logs re-priced`,
      );
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save the rate");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <span className="text-xs text-muted-foreground">₦</span>
        <Input
          inputMode="decimal"
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder={siteRate.toLocaleString("en-NG")}
          aria-label="Naira this supplier charges for $1"
          className="h-8 w-24 text-sm"
          disabled={saving}
        />
        <span className="text-xs text-muted-foreground">per $1</span>
        {dirty && (
          <Button size="sm" className="h-8" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">
        {ngnRate == null ? `Using the site rate (₦${siteRate.toLocaleString("en-NG")})` : `Site rate is ₦${siteRate.toLocaleString("en-NG")}`}
      </p>
    </div>
  );
}
