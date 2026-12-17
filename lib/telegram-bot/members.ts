import { SITE_URL } from "@/lib/site";
import type { Keyboard } from "./api";
import type { BotAccount } from "./accounts";
import { createLinkCode } from "./link";
import { getBotTexts, getSupportUrl, renderText } from "./settings";
import type { Out } from "./ui";

/**
 * The bot is for Rogue Socials members only. Until someone connects, this is
 * all they see: one button that opens the website, where they log in or sign
 * up and are connected automatically (app/connect/telegram). The bot then
 * messages them "✅ Connected" and the full menu works.
 */

const siteName = SITE_URL.replace(/^https?:\/\//, "").replace(/\/$/, "");

export async function showJoin(out: Out, account: BotAccount, firstName?: string) {
  const { t } = out;
  const [{ join }, support, { code, minutes }] = await Promise.all([getBotTexts(), getSupportUrl(), createLinkCode(account.telegramId)]);
  const keyboard: Keyboard = [
    [{ text: t("join.connect"), url: `${SITE_URL}/connect/telegram?code=${code}`, style: "success" }],
    [{ text: t("join.connected"), callback_data: "m" }, { text: t("menu.support"), url: support }],
    [{ text: t("menu.language"), callback_data: "lg:0" }],
  ];
  const note = `\n\n${t("join.note", { minutes })}`;
  const text = await t.free(join);
  return out(renderText(text, { name: firstName ?? t("name.fallback"), site: siteName, balance: "₦0" }) + note, keyboard);
}

export function showAlreadyConnected(out: Out) {
  const { t } = out;
  return out(t("connected.already"), [
    [{ text: t("connected.openSettings"), url: `${SITE_URL}/settings` }],
    [{ text: t("nav.menu"), callback_data: "m", style: "primary" }],
  ]);
}
