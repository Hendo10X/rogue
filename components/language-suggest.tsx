"use client";

import { useState, useSyncExternalStore } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { chooseLanguage, LANG_CHOSEN_COOKIE, rememberLanguageChoice } from "@/components/language-picker";
import { suggestedLanguage } from "@/lib/i18n/geo";
import { languageByCode } from "@/lib/i18n/languages";

const noSubscribe = () => () => {};

/**
 * Which language to offer, or null: only on a visitor's first visit (no
 * language picked, never asked before), never in the admin panel.
 * `?country=FR` previews the prompt for another country.
 */
function pendingSuggestion(country: string | null): string | null {
  if (location.pathname.startsWith("/ozymandias")) return null;
  const c = document.cookie;
  const preview = new URLSearchParams(location.search).get("country");
  if (!preview && (/(?:^|;\s*)googtrans=/.test(c) || new RegExp(`(?:^|;\\s*)${LANG_CHOSEN_COOKIE}=`).test(c))) return null;
  return suggestedLanguage(preview ?? country);
}

/** First visit from abroad: "View the site in Français?" based on the visitor's country (IP). */
export function LanguageSuggest({ country }: { country: string | null }) {
  const code = useSyncExternalStore(noSubscribe, () => pendingSuggestion(country), () => null);
  const [closed, setClosed] = useState(false);
  const lang = languageByCode(code);
  if (!code || !lang || closed) return null;

  const keepEnglish = () => {
    rememberLanguageChoice();
    setClosed(true);
  };

  return (
    <AlertDialog open onOpenChange={(o) => !o && keepEnglish()}>
      <AlertDialogContent className="notranslate sm:max-w-sm" translate="no">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-xl">{lang.native}?</AlertDialogTitle>
          <AlertDialogDescription>
            Would you like to view Rogue Socials in {lang.name}? You can change it any time from the language menu.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={keepEnglish}>Keep English</AlertDialogCancel>
          <AlertDialogAction onClick={() => chooseLanguage(lang.code)}>Switch to {lang.native}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
