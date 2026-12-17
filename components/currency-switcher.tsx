"use client";

import { useCurrency } from "@/components/currency-provider";
import { useSiteLanguage } from "@/components/language-picker";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const MAIN = ["NGN", "USD", "RUB", "EUR", "GBP"];
const NAMES: Record<string, string> = {
  NGN: "Nigerian naira", USD: "US dollar", RUB: "Russian rouble", EUR: "Euro", GBP: "British pound",
  CAD: "Canadian dollar", GHS: "Ghanaian cedi", KES: "Kenyan shilling", ZAR: "South African rand", INR: "Indian rupee",
  UAH: "Ukrainian hryvnia", KZT: "Kazakhstani tenge", VND: "Vietnamese dong", BDT: "Bangladeshi taka", TRY: "Turkish lira",
  BRL: "Brazilian real", CNY: "Chinese yuan", JPY: "Japanese yen", KRW: "South Korean won", IDR: "Indonesian rupiah",
  PHP: "Philippine peso", PKR: "Pakistani rupee", THB: "Thai baht", MYR: "Malaysian ringgit", PLN: "Polish zloty", UZS: "Uzbekistani som",
};
// Distinct codes (the map has an alias), the main ones first.
const OTHERS = [...new Set(Object.values(SUPPORTED_CURRENCIES).map((c) => c.code))].filter((c) => !MAIN.includes(c));

/** The currency menu, next to the language menu: every price on the site in the currency picked. */
export function CurrencySwitcher({ className }: { className?: string }) {
  const { currency, setCurrency, rates } = useCurrency();
  const language = useSiteLanguage();
  // Only offer currencies we actually have a live rate for.
  const hasRate = (c: string) => c === "NGN" || !!rates[c];

  function pick(code: string) {
    if (code === currency) return;
    setCurrency(code);
    // Google Translate swaps out the page's text, so prices already on screen can't update in place.
    if (language !== "en") location.reload();
  }

  const item = (code: string) => (
    <DropdownMenuItem key={code} onClick={() => pick(code)} className="cursor-pointer text-xs">
      <span className="w-9 shrink-0 text-muted-foreground">{SUPPORTED_CURRENCIES[code].symbol}</span>
      <span className="flex-1">{NAMES[code] ?? code}</span>
      <span className="text-muted-foreground">{code}</span>
      {code === currency && <span className="text-primary ml-1">●</span>}
    </DropdownMenuItem>
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" aria-label="Currency" translate="no" className={cn("notranslate gap-1 text-xs", className)}>
          <span>{SUPPORTED_CURRENCIES[currency]?.symbol.trim()}</span>
          <span>{currency}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" translate="no" className="notranslate max-h-80 w-60 overflow-y-auto p-1">
        {MAIN.filter(hasRate).map(item)}
        <DropdownMenuSeparator />
        {OTHERS.filter(hasRate).map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
