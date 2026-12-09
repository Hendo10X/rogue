"use client";

import { useEffect } from "react";
import { LANGUAGES, langFromGoogCookie } from "@/lib/i18n/languages";

declare global {
  interface Window {
    googleTranslateElementInit?: () => void;
    google?: { translate?: { TranslateElement: new (opts: Record<string, unknown>, id: string) => unknown } };
  }
}

/**
 * Google Translate translating the page into the language picked in the menu
 * (its `googtrans` cookie). English visitors load nothing at all.
 *
 * Google swaps text nodes for <font> wrappers, which React doesn't expect: a
 * later update then throws "removeChild … not a child". The two patches below
 * make those calls tolerant, the usual fix for React apps.
 */
function patchDomForTranslation() {
  const w = window as unknown as { __rogueDomPatched?: boolean };
  if (w.__rogueDomPatched) return;
  w.__rogueDomPatched = true;
  const removeChild = Node.prototype.removeChild;
  Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (child.parentNode !== this) return child;
    return removeChild.call(this, child) as T;
  };
  const insertBefore = Node.prototype.insertBefore;
  Node.prototype.insertBefore = function <T extends Node>(this: Node, node: T, ref: Node | null): T {
    if (ref && ref.parentNode !== this) return node;
    return insertBefore.call(this, node, ref) as T;
  };
}

export function GoogleTranslate() {
  useEffect(() => {
    const m = document.cookie.match(/(?:^|;\s*)googtrans=([^;]*)/);
    const lang = langFromGoogCookie(m?.[1]);
    // The admin panel always stays in English.
    if (lang === "en" || location.pathname.startsWith("/ozymandias")) return;
    document.documentElement.lang = lang;
    patchDomForTranslation();
    window.googleTranslateElementInit = () => {
      if (!window.google?.translate) return;
      new window.google.translate.TranslateElement(
        { pageLanguage: "en", autoDisplay: false, includedLanguages: LANGUAGES.map((l) => l.code).join(",") },
        "google_translate_element",
      );
    };
    if (document.getElementById("google-translate-script")) return;
    const s = document.createElement("script");
    s.id = "google-translate-script";
    s.src = "https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit";
    s.async = true;
    document.body.appendChild(s);
  }, []);
  return <div id="google_translate_element" className="hidden" aria-hidden />;
}
