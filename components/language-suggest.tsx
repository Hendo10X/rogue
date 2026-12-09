"use client";

import { createContext, useContext, useMemo, useState, useSyncExternalStore } from "react";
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
import { chooseLanguage, rememberLanguageChoice } from "@/components/language-picker";
import { suggestedLanguage } from "@/lib/i18n/geo";
import { languageByCode } from "@/lib/i18n/languages";

const noSubscribe = () => () => {};

type PromptState = { code: string | null; dismissed: boolean; close: () => void };
const LanguagePromptContext = createContext<PromptState>({ code: null, dismissed: true, close: () => {} });

/**
 * Holds the language to offer this visitor (worked out on the server from the
 * IP country and their cookies), so the prompt and anything that should wait
 * for it (the announcement popup) agree from the first paint.
 */
export function LanguagePromptProvider({ initialCode, children }: { initialCode: string | null; children: React.ReactNode }) {
  const [dismissed, setDismissed] = useState(false);
  const value = useMemo(() => ({ code: initialCode, dismissed, close: () => setDismissed(true) }), [initialCode, dismissed]);
  return <LanguagePromptContext.Provider value={value}>{children}</LanguagePromptContext.Provider>;
}

/** `?country=FR` previews the prompt for another country. Never in the admin panel. */
function previewOrBlocked(): string | null {
  if (location.pathname.startsWith("/ozymandias")) return "blocked";
  return suggestedLanguage(new URLSearchParams(location.search).get("country"));
}

/** The language being offered right now, or null (answered, none to offer, or admin panel). */
function useOfferedLanguage(): string | null {
  const { code, dismissed } = useContext(LanguagePromptContext);
  const override = useSyncExternalStore(noSubscribe, previewOrBlocked, () => null);
  if (dismissed || override === "blocked") return null;
  return override ?? code;
}

/** True while the "view the site in …?" prompt is waiting for an answer. */
export function useLanguagePromptOpen(): boolean {
  return useOfferedLanguage() !== null;
}

/** First visit from abroad: "View the site in Français?" based on the visitor's country (IP). */
export function LanguageSuggest() {
  const { close } = useContext(LanguagePromptContext);
  const lang = languageByCode(useOfferedLanguage());
  if (!lang) return null;

  const keepEnglish = () => {
    rememberLanguageChoice();
    close();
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
