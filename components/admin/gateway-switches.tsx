"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { HugeiconsIcon } from "@hugeicons/react";
import { CreditCardIcon } from "@hugeicons/core-free-icons";
import { Switch } from "@/components/ui/switch";

type Gateway = { id: string; label: string; detail: string; on: boolean; configured: boolean };

/** Turn each way of funding a wallet on or off (website and Telegram bot). */
export function GatewaySwitches() {
  const [gateways, setGateways] = useState<Gateway[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/admin/settings/gateways")
      .then((r) => r.json())
      .then((d: { gateways?: Gateway[] }) => setGateways(d.gateways ?? []))
      .catch(() => toast.error("Could not load payment methods."));
  }, []);

  async function toggle(g: Gateway, on: boolean) {
    setBusy(g.id);
    setGateways((list) => list?.map((x) => (x.id === g.id ? { ...x, on } : x)) ?? null);
    try {
      const res = await fetch("/api/admin/settings/gateways", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: g.id, on }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Could not save");
      setGateways(d.gateways);
      toast.success(`${g.label} ${on ? "switched on" : "switched off"}.`);
    } catch (err) {
      setGateways((list) => list?.map((x) => (x.id === g.id ? { ...x, on: !on } : x)) ?? null);
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="surface flex flex-col gap-5 rounded-2xl p-6">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-[linear-gradient(140deg,rgb(255_90_31/0.2),rgb(255_211_26/0.06))] text-[#ffb27a]">
          <HugeiconsIcon icon={CreditCardIcon} strokeWidth={1.75} className="size-5" />
        </span>
        <div>
          <h2 className="text-[0.9375rem] font-semibold tracking-[-0.015em]">Payment methods</h2>
          <p className="mt-0.5 text-[0.8125rem] text-muted-foreground">
            Switch a method off to hide it from the wallet page and the Telegram bot. Payments already started still go through.
          </p>
        </div>
      </div>
      {!gateways ? (
        <p className="text-[0.8125rem] text-muted-foreground">Loading…</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {gateways.map((g) => (
            <li key={g.id} className="flex items-center gap-3 rounded-xl px-3 py-2.5 hover:bg-white/[0.03]">
              <div className="min-w-0 flex-1">
                <p className="text-[0.8125rem] font-medium">{g.label}</p>
                <p className="text-xs text-muted-foreground">
                  {g.detail}
                  {!g.configured && <span className="text-amber-300"> · keys not set in Vercel, so customers can&apos;t see it yet</span>}
                </p>
              </div>
              <span className={g.on ? "text-xs text-emerald-300" : "text-xs text-muted-foreground"}>{g.on ? "On" : "Off"}</span>
              <Switch checked={g.on} disabled={busy === g.id} onCheckedChange={(v) => toggle(g, v)} aria-label={`${g.label} on or off`} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
