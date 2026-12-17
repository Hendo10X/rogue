import { answer, edit, send } from "./api";
import { getOrCreateAccount, isMember, setPending, type BotAccount, type MemberAccount, type Pending, type TgUser } from "./accounts";
import { balanceOf, makeOut, menuButton, naira, type Ctx, type Out } from "./ui";
import { languageOf, translator } from "./i18n";
import { pickLanguage, showLanguages } from "./lang";
import { buyOtp, cancelOtp, checkOtp, confirmOtp, searchOtpCountries, showOtpApps, showOtpCountries, showOtpOptions } from "./otp";
import { onProxyButton, showProxyOrder, showProxyTypes } from "./proxies";
import { askFundAmount, chooseMethod, gotFundAmount, showBalance, showBankTransfer, showFund, startFunding } from "./wallet";
import { showOrders } from "./orders";
import { showAlreadyConnected, showJoin } from "./members";
import { getBotTexts, getSupportUrl, renderText } from "./settings";
import { askTotp, gotTotpSecret, showTotpCode } from "./totp";
import type { FundMethod } from "./funding";

/**
 * The Rogue Socials Telegram bot: OTP numbers (SMS) and proxies, paid from the
 * member's Rogue wallet. Members only: until someone connects their Rogue
 * Socials account, they only see how to sign up and connect. Logs and boosting
 * stay on the website. Every purchase goes through the same code as the
 * website, at the bot's prices (Admin → Telegram bot). Everything is shown in
 * the customer's language (lib/telegram-bot/i18n.ts). This file only routes
 * messages and buttons to the sections.
 */

type Message = { message_id: number; chat: { id: number; type: string }; from?: TgUser; text?: string };
type Callback = { id: string; from: TgUser; data?: string; message?: Message };
export type Update = { message?: Message; callback_query?: Callback };

export async function handleUpdate(update: Update): Promise<unknown> {
  if (update.callback_query) return onCallback(update.callback_query);
  const msg = update.message;
  // Private chats only: numbers and proxy logins must never land in a group.
  if (!msg?.from || msg.chat.type !== "private") return;
  const { account } = await getOrCreateAccount(msg.from, msg.chat.id);
  const out = makeOut(await translator(languageOf(account)), (text, kb) => send(msg.chat.id, text, kb));
  const text = (msg.text ?? "").trim();
  const cmd = text.split(/[\s@]/)[0].toLowerCase();

  if (cmd === "/language") return showLanguages(out, account);
  if (!isMember(account)) return showJoin(out, account, msg.from.first_name);

  const ctx: Ctx = { out, chatId: msg.chat.id, account };
  if (cmd === "/start" || cmd === "/menu") {
    await setPending(account.telegramId, null);
    return showMenu(out, account, msg.from.first_name);
  }
  const command: Record<string, () => Promise<unknown>> = {
    "/balance": () => showBalance(out, account),
    "/orders": () => showOrders(out, account),
    "/fund": () => showFund(out),
    "/otp": () => showOtpCountries(out, 0),
    "/proxies": () => showProxyTypes(out),
    "/2fa": () => askTotp(ctx),
    "/connect": () => showAlreadyConnected(out),
    "/help": () => showHelp(out),
  };
  if (command[cmd]) {
    await setPending(account.telegramId, null);
    return command[cmd]();
  }

  // Typed text answers whatever the bot asked for last.
  const pending = account.pending as Pending;
  switch (pending?.kind) {
    case "fund_amount":
      return gotFundAmount(ctx, text);
    case "otp_search":
      await setPending(account.telegramId, null);
      return searchOtpCountries(out, text.slice(0, 40));
    case "totp":
      return gotTotpSecret(ctx, text);
  }
  return showMenu(out, account, msg.from.first_name);
}

async function onCallback(cb: Callback): Promise<unknown> {
  const msg = cb.message;
  if (!msg || msg.chat.type !== "private") return void answer(cb.id);
  const { account } = await getOrCreateAccount(cb.from, msg.chat.id);
  let out = makeOut(await translator(languageOf(account)), (text, kb) => edit(msg.chat.id, msg.message_id, text, kb));
  const [cmd, a, b, c] = (cb.data ?? "").split(":");

  // Language works before connecting too, so the join screen can be read.
  if (cmd === "lg") {
    void answer(cb.id);
    return showLanguages(out, account, Number(a) || 0);
  }
  if (cmd === "ls") {
    void answer(cb.id);
    const picked = await pickLanguage(out, account, a ?? "");
    if (!picked) return showLanguages(out, account);
    out = picked;
    if (!isMember(account)) return showJoin(out, account, cb.from.first_name);
    await setPending(account.telegramId, null);
    return showMenu(out, account, cb.from.first_name);
  }

  if (!isMember(account)) {
    // "I've connected" lands here while not connected yet.
    if (cmd === "m") void answer(cb.id, out.t("cb.notConnected"));
    else void answer(cb.id);
    return showJoin(out, account, cb.from.first_name);
  }
  void answer(cb.id);

  const ctx: Ctx = { out, chatId: msg.chat.id, account };
  const pending = account.pending as Pending;
  switch (cmd) {
    // ── Menu, wallet, orders ──
    case "m":
      await setPending(account.telegramId, null);
      return showMenu(out, account, cb.from.first_name);
    case "bal":
      return showBalance(out, account);
    case "fund":
      return showFund(out);
    case "f":
      return chooseMethod(ctx, Number(a));
    case "fo":
      return askFundAmount(ctx);
    case "fp":
      return startFunding(ctx, a as FundMethod, Number(b));
    case "fbk":
      return showBankTransfer(out);
    case "lk":
      return showAlreadyConnected(out);
    case "ord":
      return showOrders(out, account);
    case "help":
      return showHelp(out);

    // ── 2FA codes ──
    case "tk":
      return askTotp(ctx);
    case "tf":
      return showTotpCode(out, a ?? "");

    // ── OTP numbers ──
    case "ot":
      return showOtpCountries(out, Number(a) || 0);
    case "ots":
      await setPending(account.telegramId, { kind: "otp_search" });
      return out(out.t("otp.searchPrompt", { example: "united states" }), menuButton(out.t));
    case "oc":
      return showOtpApps(out, a, Number(b) || 0);
    case "ov":
      return Number(c) > 0 ? confirmOtp(ctx, a, b, Number(c)) : showOtpOptions(ctx, a, b);
    case "ob":
      return buyOtp(ctx, a, b, Number(c) > 0 ? Number(c) : undefined);
    case "on":
      return checkOtp(ctx, a);
    case "ox":
      return cancelOtp(ctx, a);

    // ── Proxies ──
    case "px":
    case "pt":
    case "pcp":
    case "pco":
    case "ppe":
    case "pop":
    case "pro":
    case "ppr":
    case "pq":
    case "pb":
      return onProxyButton(ctx, pending, cmd, a);
    case "po":
      return showProxyOrder(ctx, a);

    default:
      return showMenu(out, account, cb.from.first_name);
  }
}

async function showMenu(out: Out, account: MemberAccount, firstName?: string) {
  const { t } = out;
  const [bal, texts, support] = await Promise.all([balanceOf(account), getBotTexts(), getSupportUrl()]);
  const welcome = await t.free(texts.welcome);
  return out(renderText(welcome, { name: firstName ?? t("name.fallback"), balance: naira(bal) }), [
    [
      { text: t("menu.otp"), callback_data: "ot:0", style: "primary" },
      { text: t("menu.proxies"), callback_data: "px", style: "primary" },
    ],
    [{ text: t("menu.totp"), callback_data: "tk", style: "primary" }],
    [
      { text: t("menu.fund"), callback_data: "fund", style: "success" },
      { text: t("menu.orders"), callback_data: "ord" },
    ],
    [
      { text: t("menu.support"), url: support },
      { text: t("menu.help"), callback_data: "help" },
    ],
    [{ text: t("menu.language"), callback_data: "lg:0" }],
  ]);
}

async function showHelp(out: Out) {
  const { t } = out;
  const [{ help }, support] = await Promise.all([getBotTexts(), getSupportUrl()]);
  return out(renderText(await t.free(help)), [[{ text: t("help.support"), url: support }], ...menuButton(t)]);
}

export type { BotAccount };
