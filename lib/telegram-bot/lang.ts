import { LANGUAGES, languageByCode } from "@/lib/i18n/languages";
import type { Keyboard } from "./api";
import { setLanguage, type BotAccount } from "./accounts";
import { languageReady, translateLanguage, translationEnabled, translator } from "./i18n";
import { makeOut, menuRow, pager, pairs, type Out } from "./ui";

/**
 * 🌍 Language: the same languages as the website's menu, each in its own
 * script so people spot theirs. Picking one saves it on the account.
 */

const PER = 12;

export function showLanguages(out: Out, account: BotAccount, page = 0) {
  const { t } = out;
  const current = t.lang;
  const list = LANGUAGES.slice(page * PER, page * PER + PER);
  const keyboard: Keyboard = [
    ...pairs(list.map((l) => ({ text: `${l.code === current ? "✅ " : ""}${l.native}`, callback_data: `ls:${l.code}` }))),
    ...pager(t, page, LANGUAGES.length > (page + 1) * PER, (p) => `lg:${p}`),
    ...(account.userId ? [menuRow(t)] : []),
  ];
  return out(t("lang.pick"), keyboard);
}

/**
 * Saves the choice and returns a translator for it. The first person to pick a
 * language waits while it's translated (a few seconds), so the next screen is
 * already in it.
 */
export async function pickLanguage(out: Out, account: BotAccount, code: string): Promise<Out | null> {
  const lang = languageByCode(code);
  if (!lang) return null;
  await setLanguage(account.telegramId, lang.code);
  if (lang.code !== "en" && translationEnabled() && !(await languageReady(lang.code))) {
    await out(`⏳ ${lang.native}…`);
    await translateLanguage(lang.code, 40_000).catch(() => undefined);
  }
  return makeOut(await translator(lang.code), (text, kb) => out(text, kb));
}
