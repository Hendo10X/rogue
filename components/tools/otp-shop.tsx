"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";

import { cn } from "@/lib/utils";
import { useCurrency } from "@/components/currency-provider";
import { plainError } from "@/lib/plain-error";
import { appLabel } from "@/lib/otp/labels";
import { countryLabel } from "@/lib/otp/catalog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { Field, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowDown01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { EmptyState, SectionLabel } from "@/components/page-header";

type Country = { id: string; name: string };
type App = { name: string; label?: string; priceNgn: number };
type Option = { priceNgn: number; stock: number; successRate: number | null };
type Order = {
  id: string;
  country: string;
  app: string;
  number: string | null;
  amount: string;
  status: string;
  code: string | null;
  sms: string | null;
  createdAt: string;
};
type State = { onSale: boolean; countries: Country[]; waitMinutes: number; orders: Order[] };

// Apps people actually ask for float to the top of a very long list.
const POPULAR = ["WhatsApp", "Telegram", "Facebook", "Instagram", "Google", "Gmail", "TikTok", "Twitter", "X", "Snapchat", "Discord", "Microsoft", "Apple", "Amazon", "PayPal", "Tinder", "Uber", "Signal"];

const STATUS: Record<string, string> = { waiting: "Waiting for code…", received: "Code received", cancelled: "Cancelled · refunded" };

/** Buy a one-time number for an app, wait for the SMS code, or cancel for a refund. */
export function OtpShop() {
  const queryClient = useQueryClient();
  const { format } = useCurrency();
  const [state, setState] = useState<State | null>(null);
  const [country, setCountry] = useState("");
  const [apps, setApps] = useState<App[] | null>(null);
  const [search, setSearch] = useState("");
  const [countryOpen, setCountryOpen] = useState(false);
  const [countrySearch, setCountrySearch] = useState("");
  // The app being bought and its prices (null while they load).
  const [picked, setPicked] = useState<App | null>(null);
  const [options, setOptions] = useState<Option[] | null>(null);
  const [buying, setBuying] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  // Bumped after a failed purchase so the list reloads without the empty app.
  const [appsVersion, setAppsVersion] = useState(0);

  const load = useCallback(async () => {
    const res = await fetch("/api/otp");
    if (res.ok) setState(await res.json());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Check for codes every 10 seconds while a number is waiting and the tab is open.
  const waiting = state?.orders.some((o) => o.status === "waiting");
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 10_000);
    return () => window.clearInterval(id);
  }, [waiting, load]);

  useEffect(() => {
    setSearch("");
    setPicked(null);
  }, [country]);

  // The different prices for the app picked, loaded fresh each time.
  const [optionsVersion, setOptionsVersion] = useState(0);
  useEffect(() => {
    if (!picked) return;
    let alive = true;
    setOptions(null);
    fetch(`/api/otp/options?country=${encodeURIComponent(country)}&app=${encodeURIComponent(picked.name)}`)
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error);
        if (alive) setOptions(data.options ?? []);
      })
      .catch((e) => {
        if (!alive) return;
        setPicked(null);
        toast.error(plainError(e, "We couldn't load the prices for this app. Please try again."));
      });
    return () => {
      alive = false;
    };
  }, [picked, country, optionsVersion]);

  // A new country shows the spinner; background refreshes don't.
  useEffect(() => {
    setApps(null);
  }, [country]);

  // Reload the list every 45 seconds (while the tab is open) so apps that sell out drop off by themselves.
  useEffect(() => {
    if (!country) return;
    const id = window.setInterval(() => {
      if (!document.hidden) setAppsVersion((v) => v + 1);
    }, 45_000);
    return () => window.clearInterval(id);
  }, [country]);

  const loadedFor = useRef("");
  useEffect(() => {
    if (!country) return;
    let alive = true;
    const background = loadedFor.current === country;
    fetch(`/api/otp/apps?country=${encodeURIComponent(country)}`)
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error);
        if (!alive) return;
        setApps(data.apps ?? []);
        loadedFor.current = country;
      })
      .catch((e) => {
        // A failed background refresh keeps the list already on screen.
        if (!alive || background) return;
        setApps([]);
        toast.error(plainError(e, "We couldn't load the apps for this country. Please try again."));
      });
    return () => {
      alive = false;
    };
  }, [country, appsVersion]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (apps ?? []).filter((a) => !q || (a.label ?? a.name).toLowerCase().includes(q) || a.name.toLowerCase().includes(q));
    const rank = (a: App) => {
      const i = POPULAR.findIndex((p) => p.toLowerCase() === a.name.toLowerCase());
      return i === -1 ? POPULAR.length : i;
    };
    return list.sort((a, b) => rank(a) - rank(b) || (a.label ?? a.name).localeCompare(b.label ?? b.name)).slice(0, q ? 60 : 24);
  }, [apps, search]);

  const countryName = state?.countries.find((c) => c.id === country)?.name;
  const countriesShown = useMemo(() => {
    const q = countrySearch.trim().toLowerCase();
    return (state?.countries ?? []).filter((c) => !q || c.name.toLowerCase().includes(q));
  }, [state, countrySearch]);

  async function buy(app: App, option: Option) {
    setBuying(option.priceNgn);
    try {
      const res = await fetch("/api/otp/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ country, app: app.name, priceNgn: option.priceNgn }),
      });
      const data = await res.json();
      if (data.soldOut) {
        // Sold out in the last few seconds: it just drops off the list.
        setApps((list) => list?.filter((a) => a.name !== app.name) ?? list);
        setPicked(null);
        toast.error("This app just sold out for this country.");
        return;
      }
      if (data.optionGone) setOptionsVersion((v) => v + 1);
      if (!res.ok) throw new Error(data.error);
      toast.success(`Your number is ${data.number}. Use it in ${app.label ?? app.name} — the code will show below.`);
      setPicked(null);
      void queryClient.invalidateQueries({ queryKey: ["wallet-balance"] });
      await load();
    } catch (e) {
      toast.error(plainError(e, "We couldn't get a number. Please try again."));
      setAppsVersion((v) => v + 1);
    } finally {
      setBuying(null);
    }
  }

  async function cancel(o: Order) {
    setCancelling(o.id);
    try {
      const res = await fetch("/api/otp/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: o.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast.success("Cancelled. Your money is back in your wallet.");
      void queryClient.invalidateQueries({ queryKey: ["wallet-balance"] });
      await load();
    } catch (e) {
      toast.error(plainError(e, "We couldn't cancel this number. Please try again."));
    } finally {
      setCancelling(null);
    }
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${what} copied.`);
    } catch {
      toast.error("We couldn't copy that. Select it and copy it yourself.");
    }
  }

  if (!state) {
    return (
      <div className="flex justify-center py-16">
        <Spinner className="size-6" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {!state.onSale ? (
        <EmptyState title="OTP numbers are coming soon" description="We're getting them ready. Check back shortly." />
      ) : (
        <section className="surface flex flex-col gap-4 rounded-2xl p-5">
          <ol className="flex flex-col gap-1 text-sm text-muted-foreground">
            <li>1. Pick a country and the app you&apos;re signing up for.</li>
            <li>2. Enter the number we give you in that app.</li>
            <li>3. The code appears here within a few minutes. No code in {state.waitMinutes} minutes? You&apos;re refunded automatically.</li>
          </ol>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>Country</FieldLabel>
              <Popover
                open={countryOpen}
                onOpenChange={(open) => {
                  setCountryOpen(open);
                  if (!open) setCountrySearch("");
                }}
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      "flex h-9 w-full items-center justify-between gap-2 rounded-xl bg-white/[0.04] px-3.5 text-left text-sm shadow-[inset_0_0_0_1px_rgb(255_255_255/0.07)] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30 dark:hover:bg-input/50",
                      !countryName && "text-muted-foreground",
                    )}
                  >
                    <span className="truncate">{countryName ?? "Choose a country"}</span>
                    <HugeiconsIcon icon={ArrowDown01Icon} size={16} className="shrink-0 opacity-50" />
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-(--radix-popover-trigger-width) rounded-xl p-1.5">
                  <Input
                    autoFocus
                    placeholder="Search countries"
                    value={countrySearch}
                    onChange={(e) => setCountrySearch(e.target.value)}
                    className="mb-1.5"
                  />
                  <div className="max-h-[min(18rem,var(--radix-popover-content-available-height))] overflow-y-auto">
                    {countriesShown.length === 0 ? (
                      <p className="px-3 py-2 text-sm text-muted-foreground">No country matches that.</p>
                    ) : (
                      countriesShown.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setCountry(c.id);
                            setCountryOpen(false);
                            setCountrySearch("");
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-white/[0.06]"
                        >
                          <span className="truncate">{c.name}</span>
                          {c.id === country && <HugeiconsIcon icon={Tick02Icon} size={14} className="shrink-0 text-primary" />}
                        </button>
                      ))
                    )}
                  </div>
                </PopoverContent>
              </Popover>
            </Field>
            <Field>
              <FieldLabel>App</FieldLabel>
              <Input placeholder="Search apps, e.g. WhatsApp" value={search} onChange={(e) => {
                  setSearch(e.target.value);
                  setPicked(null);
                }} disabled={!apps?.length} />
            </Field>
          </div>

          {country && apps === null ? (
            <div className="flex justify-center py-6">
              <Spinner className="size-5" />
            </div>
          ) : apps && apps.length === 0 ? (
            <p className="text-sm text-muted-foreground">No numbers for this country right now. Try another one.</p>
          ) : picked ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-medium">
                  {picked.label ?? picked.name} · {countryName}
                </p>
                <Button size="sm" variant="ghost" disabled={buying !== null} onClick={() => setPicked(null)}>
                  Change app
                </Button>
              </div>
              {options === null ? (
                <div className="flex justify-center py-6">
                  <Spinner className="size-5" />
                </div>
              ) : options.length === 0 ? (
                <p className="text-sm text-muted-foreground">No numbers for this app right now. Try another country.</p>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">
                    {options.length > 1
                      ? "Pick an option to buy. If one doesn't get your code, cancel it for a refund and try another."
                      : "Tap to buy. If no code arrives, cancel it for a refund."}
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                    {options.map((o, i) => (
                      <button
                        key={o.priceNgn}
                        type="button"
                        disabled={buying !== null}
                        onClick={() => buy(picked, o)}
                        className="flex min-h-14 items-center justify-between gap-3 rounded-xl bg-white/[0.04] px-4 py-2.5 text-left text-sm transition-colors hover:bg-white/[0.08] disabled:opacity-60"
                      >
                        <span className="flex min-w-0 flex-col">
                          <span className="font-medium">Option {i + 1}</span>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {o.stock.toLocaleString()} available
                            {o.successRate !== null && ` · ${Math.round(o.successRate)}% success`}
                          </span>
                        </span>
                        <span className="shrink-0 font-semibold tabular-nums">
                          {buying === o.priceNgn ? "Getting number…" : format(o.priceNgn)}
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : apps ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {shown.map((a) => (
                <button
                  key={a.name}
                  type="button"
                  onClick={() => setPicked(a)}
                  className="flex h-12 items-center justify-between gap-3 rounded-xl bg-white/[0.04] px-4 text-left text-sm transition-colors hover:bg-white/[0.08] disabled:opacity-60"
                >
                  <span className="truncate font-medium">{a.label ?? a.name}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    from {format(a.priceNgn)}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          {apps && !picked && apps.length > shown.length && !search && (
            <p className="text-xs text-muted-foreground">Showing popular apps. Search to find any of the {apps.length} apps.</p>
          )}
        </section>
      )}

      {state.orders.length > 0 && (
        <section className="flex flex-col gap-3">
          <SectionLabel>Your numbers</SectionLabel>
          {state.orders.map((o) => (
            <div key={o.id} className={cn("surface flex flex-col gap-3 rounded-2xl p-4", o.status === "cancelled" && "opacity-70")}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">
                  {appLabel(o.app)} · {countryLabel(o.country)} · {format(parseFloat(o.amount))}
                </p>
                <Badge variant={o.status === "received" ? "default" : "secondary"}>{STATUS[o.status] ?? o.status}</Badge>
              </div>
              {o.number && (
                <button
                  type="button"
                  onClick={() => copy(o.number!, "Number")}
                  translate="no" className="self-start rounded-full bg-white/[0.06] px-3 py-1.5 notranslate font-mono text-base tracking-wide tabular-nums hover:bg-white/[0.1]"
                >
                  {o.number}
                </button>
              )}
              {o.status === "received" && (
                <div className="flex flex-col gap-1.5 rounded-xl bg-primary/10 p-3">
                  {o.code && (
                    <button
                      type="button"
                      onClick={() => copy(o.code!, "Code")}
                      translate="no" className="self-start notranslate font-mono text-2xl font-semibold tracking-[0.2em] text-primary tabular-nums"
                    >
                      {o.code}
                    </button>
                  )}
                  {o.sms && <p className="text-xs break-words text-muted-foreground">{o.sms}</p>}
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">Bought {formatDistanceToNow(new Date(o.createdAt), { addSuffix: true })}</p>
                {o.status === "waiting" && (
                  <Button
                    size="sm"
                    disabled={cancelling === o.id}
                    onClick={() => cancel(o)}
                    className="bg-red-600 text-white shadow-[0_0_18px_rgb(239_68_68/0.45)] hover:bg-red-500"
                  >
                    {cancelling === o.id ? "Cancelling…" : "Cancel & refund"}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
