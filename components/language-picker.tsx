"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { LanguageCircleIcon } from "@hugeicons/core-free-icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LANGUAGES, langFromGoogCookie, languageByCode } from "@/lib/i18n/languages";
import { cn } from "@/lib/utils";

const noSubscribe = () => () => {};

function readGoogCookie(): string | null {
  const m = document.cookie.match(/(?:^|;\s*)googtrans=([^;]*)/);
  return m ? m[1] : null;
}

/** Every domain the cookie may sit on (Google sets it on the parent domain too). */
function cookieDomains(): (string | null)[] {
  const host = location.hostname;
  const parts = host.split(".");
  const parent = parts.length > 2 ? `.${parts.slice(-2).join(".")}` : `.${host}`;
  return [null, host, parent];
}

/** Set once the visitor has picked a language (or answered the prompt), so they aren't asked again. */
export const LANG_CHOSEN_COOKIE = "rogue_lang_chosen";

export function rememberLanguageChoice() {
  document.cookie = `${LANG_CHOSEN_COOKIE}=1; path=/; max-age=31536000; samesite=lax`;
}

/** The site language the visitor picked ("en" until they pick one; always "en" on the server). */
export function useSiteLanguage(): string {
  return useSyncExternalStore(noSubscribe, () => langFromGoogCookie(readGoogCookie()), () => "en");
}

/** Sets (or clears, for English) Google Translate's cookie and reloads the page in that language. */
export function chooseLanguage(code: string) {
  rememberLanguageChoice();
  const expire = "expires=Thu, 01 Jan 1970 00:00:00 GMT";
  // Prices follow the new language (lib/detect-currency.ts) until a currency is picked again.
  document.cookie = `rogue_currency=; path=/; ${expire}`;
  for (const d of cookieDomains()) {
    const domain = d ? `; domain=${d}` : "";
    document.cookie = `googtrans=; path=/; ${expire}${domain}`;
    if (code !== "en") document.cookie = `googtrans=/en/${code}; path=/; max-age=31536000${domain}`;
  }
  location.reload();
}

/** The language menu: ~70 languages, translated automatically (Google Translate). */
export function LanguagePicker({ className, compact = false }: { className?: string; compact?: boolean }) {
  // The cookie only changes with a reload, so there is nothing to subscribe to; the server renders English.
  const current = useSiteLanguage();
  const [filter, setFilter] = useState("");

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? LANGUAGES.filter((l) => l.name.toLowerCase().includes(q) || l.native.toLowerCase().includes(q)) : LANGUAGES;
  }, [filter]);
  const lang = languageByCode(current);

  return (
    <DropdownMenu onOpenChange={(o) => !o && setFilter("")}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" aria-label="Language" className={cn("notranslate gap-1.5", className)} translate="no">
          <HugeiconsIcon icon={LanguageCircleIcon} strokeWidth={2} className="size-4" />
          {!compact && <span className="text-xs">{current === "en" ? "EN" : current.toUpperCase().slice(0, 5)}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="notranslate w-60 p-1" translate="no">
        <div className="p-1" onKeyDown={(e) => e.stopPropagation()}>
          <Input autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search language…" className="h-8 text-xs" />
        </div>
        <div className="max-h-72 overflow-y-auto">
          {shown.map((l) => (
            <DropdownMenuItem key={l.code} onClick={() => l.code !== current && chooseLanguage(l.code)} className="cursor-pointer text-xs">
              <span className="flex-1">{l.native}</span>
              {l.native !== l.name && <span className="text-muted-foreground">{l.name}</span>}
              {l.code === current && <span className="text-primary ml-1">●</span>}
            </DropdownMenuItem>
          ))}
          {shown.length === 0 && <p className="text-muted-foreground px-2 py-3 text-xs">No match</p>}
        </div>
        {lang && current !== "en" && (
          <p className="text-muted-foreground border-t border-white/5 px-2 pt-1.5 pb-1 text-[0.6875rem]">Automatic translation</p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
