"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { SectionLabel } from "@/components/page-header";

type Status = {
  enabled: boolean;
  total: number;
  languages: { code: string; name: string; native: string; done: number }[];
};

/**
 * The bot's languages (the same as the website's menu). Each is translated by
 * AI (Groq) the first time someone uses it; "Translate all" does every language
 * now, a language at a time, so nobody ever sees English first.
 */
export function BotTranslations() {
  const [s, setS] = useState<Status | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const stop = useRef(false);

  const load = useCallback(() => {
    fetch("/api/admin/telegram-bot/translations")
      .then((r) => r.json())
      .then(setS)
      .catch(() => toast.error("Failed to load the bot's languages"));
  }, []);

  useEffect(load, [load]);

  async function translateAll() {
    if (!s) return;
    stop.current = false;
    let failed = 0;
    for (const l of s.languages.filter((x) => x.done < s.total)) {
      if (stop.current) break;
      setRunning(l.name);
      try {
        // Groq's per-minute limit can cut a language short: carry on while it's still getting further.
        let left = Infinity;
        for (;;) {
          const res = await fetch("/api/admin/telegram-bot/translations", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lang: l.code }),
          });
          const d = await res.json();
          if (!res.ok) throw new Error(d.error);
          if (!d.missing || d.missing >= left || stop.current) {
            left = d.missing;
            break;
          }
          left = d.missing;
        }
        if (left) failed++;
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Translation failed");
        break;
      }
      load();
    }
    setRunning(null);
    load();
    if (failed) toast.error(`${failed} language(s) aren't finished. If Groq's daily limit is used up, press Translate all again tomorrow.`);
    else if (!stop.current) toast.success("Every language is translated.");
  }

  const ready = s ? s.languages.filter((l) => l.done >= s.total).length : 0;
  const waiting = s ? s.languages.filter((l) => l.done < s.total) : [];

  return (
    <section className="surface flex flex-col gap-4 rounded-2xl p-5">
      <SectionLabel>Bot languages</SectionLabel>
      {!s ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <>
          <p className="text-sm">
            <span className="font-medium tabular-nums">
              {ready} of {s.languages.length}
            </span>{" "}
            languages translated, plus English. Customers get the bot in the language they pick under 🌍 Language, or their
            Telegram app&apos;s language.
          </p>
          {!s.enabled && (
            <p className="text-sm text-muted-foreground">
              Add GROQ_API_KEY in Vercel to switch translation on. Until then the bot stays in English.
            </p>
          )}
          {waiting.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Not done yet: {waiting.slice(0, 12).map((l) => l.name).join(", ")}
              {waiting.length > 12 ? ` and ${waiting.length - 12} more` : ""}. Each one is translated by itself the first time
              someone uses it.
            </p>
          )}
          <div className="flex items-center gap-2">
            <Button onClick={translateAll} disabled={!s.enabled || !!running || !waiting.length} className="self-start">
              {running ? `Translating ${running}…` : waiting.length ? "Translate all now" : "All translated"}
            </Button>
            {running && (
              <Button variant="outline" onClick={() => (stop.current = true)}>
                Stop
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
