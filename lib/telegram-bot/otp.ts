import { and, eq } from "drizzle-orm";
import { db } from "@/db/drizzle";
import { otpOrder } from "@/db/schema";
import { isUserSuspended, SUSPENDED_MESSAGE } from "@/lib/suspension";
import { getApps, getCountries, getOtpPricer, otpOnSale } from "@/lib/otp/settings";
import { outOfStockApps } from "@/lib/otp/stock";
import { placeOtpOrder } from "@/lib/otp/place-order";
import { pickOption, pricedOptions } from "@/lib/otp/options";
import { cancelAndRefund, getOtpOrders, OTP_WAIT_MINUTES } from "@/lib/otp/orders";
import { appLabel } from "@/lib/otp/labels";
import { countryLabel } from "@/lib/otp/catalog";
import { esc, send, type Keyboard } from "./api";
import { claimPurchase, setPending } from "./accounts";
import type { T } from "./i18n";
import { balanceOf, fits, menuButton, menuRow, naira, pager, pairs, shortOf, type Ctx, type Out } from "./ui";

/** OTP numbers: country → app → buy → wait for the code here (or cancel for a refund). */

const POPULAR_COUNTRIES = ["us", "gb", "ca", "ng", "de", "fr", "nl", "id", "in", "ph"];
const POPULAR_APPS = ["whatsapp", "telegram", "google", "facebook", "instagram", "tiktok", "twitter", "snapchat", "discord", "openai"];
const otpRow = (t: T) => [{ text: t("otp.allCountries"), callback_data: "ot:0" }];

async function notOnSale(out: Out) {
  if (await otpOnSale()) return false;
  await out(out.t("otp.notOnSale"), menuButton(out.t));
  return true;
}

export async function showOtpCountries(out: Out, page: number) {
  const { t } = out;
  if (await notOnSale(out)) return;
  const all = await getCountries().catch(() => []);
  if (!all.length) return out(t("otp.countriesFailed"), menuButton(t));
  const popular = POPULAR_COUNTRIES.map((id) => all.find((c) => c.id === id)).filter((c): c is (typeof all)[number] => !!c);
  const rest = all.filter((c) => !POPULAR_COUNTRIES.includes(c.id));
  const per = 12;
  const list = page === 0 ? popular : rest.slice((page - 1) * per, page * per);
  const hasMore = page === 0 ? rest.length > 0 : rest.length > page * per;
  return out(page === 0 ? t("otp.pickCountry") : t("otp.countriesPage", { page: page + 1 }), [
    ...pairs(list.map((c) => ({ text: c.name.slice(0, 28), callback_data: `oc:${c.id}:0` }))),
    ...pager(t, page, hasMore, (p) => `ot:${p}`),
    [{ text: t("otp.find"), callback_data: "ots" }],
    menuRow(t),
  ]);
}

export async function searchOtpCountries(out: Out, term: string) {
  const { t } = out;
  const q = term.trim().toLowerCase();
  const found = (await getCountries().catch(() => [])).filter((c) => c.name.toLowerCase().includes(q)).slice(0, 20);
  if (!found.length) return out(t("otp.noMatch", { term: esc(term) }), [otpRow(t), menuRow(t)]);
  return out(t("otp.matching", { term: esc(term) }), [
    ...pairs(found.map((c) => ({ text: c.name.slice(0, 28), callback_data: `oc:${c.id}:0` }))),
    otpRow(t),
    menuRow(t),
  ]);
}

/** Apps on sale for a country, popular first, with the ₦ price per number. */
async function appsFor(country: string) {
  // Bot prices (Admin → Telegram bot can set a bot-only markup); checkout charges the same.
  const [apps, price, hidden] = await Promise.all([getApps(country), getOtpPricer("bot"), outOfStockApps(country)]);
  const rank = (name: string) => {
    const i = POPULAR_APPS.indexOf(name);
    return i === -1 ? POPULAR_APPS.length : i;
  };
  return apps
    .filter((a) => !hidden.has(a.name))
    .map((a) => ({ name: a.name, label: a.label, priceNgn: price(a.priceUsd) }))
    .sort((a, b) => rank(a.name) - rank(b.name) || a.label.localeCompare(b.label));
}

export async function showOtpApps(out: Out, country: string, page: number) {
  const { t } = out;
  if (await notOnSale(out)) return;
  let apps: Awaited<ReturnType<typeof appsFor>>;
  try {
    apps = (await appsFor(country)).filter((a) => fits(`ob:${country}:${a.name}:9999999`));
  } catch {
    return out(t("otp.appsFailed"), [otpRow(t), menuRow(t)]);
  }
  if (!apps.length) return out(t("otp.noNumbers", { country: esc(countryLabel(country)) }), [otpRow(t), menuRow(t)]);
  const per = 10;
  return out(t("otp.pickApp", { country: esc(countryLabel(country)) }), [
    ...apps.slice(page * per, page * per + per).map((a) => [{ text: `${a.label.slice(0, 32)} · ${t("otp.from", { price: naira(a.priceNgn) })}`, callback_data: `ov:${country}:${a.name}` }]),
    ...pager(t, page, apps.length > (page + 1) * per, (p) => `oc:${country}:${p}`),
    otpRow(t),
    menuRow(t),
  ]);
}

/** The different prices for one app (like GrizzlySMS shows them); one price goes straight to the buy screen. */
export async function showOtpOptions(ctx: Ctx, country: string, app: string): Promise<unknown> {
  const { t } = ctx.out;
  if (await notOnSale(ctx.out)) return;
  const back = [{ text: t("nav.back"), callback_data: `oc:${country}:0` }];
  let list: Awaited<ReturnType<typeof pricedOptions>>;
  try {
    list = await pricedOptions(country, app, "bot");
  } catch {
    return ctx.out(t("otp.optionsFailed"), [back, menuRow(t)]);
  }
  if (list.length === 1) return confirmOtp(ctx, country, app, list[0].option.priceNgn);
  if (!list.length) return ctx.out(t("otp.soldOut"), [back, menuRow(t)]);
  return ctx.out(t("otp.pickOption", { app: esc(appLabel(app)), country: esc(countryLabel(country)) }), [
    ...list.map(({ option: o }, i) => [
      {
        text: [
          `${i + 1}. ${naira(o.priceNgn)}`,
          t("otp.available", { count: o.stock.toLocaleString("en-NG") }),
          ...(o.successRate !== null ? [t("otp.success", { rate: Math.round(o.successRate) })] : []),
        ].join(" · "),
        callback_data: `ov:${country}:${app}:${o.priceNgn}`,
      },
    ]),
    back,
    menuRow(t),
  ]);
}

export async function confirmOtp(ctx: Ctx, country: string, app: string, priceNgn: number): Promise<unknown> {
  const { t } = ctx.out;
  const list = await pricedOptions(country, app, "bot").catch(() => []);
  const picked = pickOption(list, priceNgn);
  // That price went while they were choosing: show what's on sale now.
  if (!picked && list.length) return showOtpOptions(ctx, country, app);
  const a = picked && { label: appLabel(app), priceNgn: picked.option.priceNgn };
  if (!a) return ctx.out(t("otp.soldOut"), [[{ text: t("nav.back"), callback_data: `oc:${country}:0` }], menuRow(t)]);
  const bal = await balanceOf(ctx.account);
  const what = t("otp.what", { app: esc(a.label), country: esc(countryLabel(country)) });
  if (bal + 0.01 < a.priceNgn) return shortOf(ctx, what, a.priceNgn, bal, `oc:${country}:0`);
  return ctx.out(t("otp.confirm", { what, price: naira(a.priceNgn), minutes: OTP_WAIT_MINUTES, after: naira(bal - a.priceNgn) }), [
    [{ text: t("buy.button", { price: naira(a.priceNgn) }), callback_data: `ob:${country}:${app}:${a.priceNgn}`, style: "success" }],
    [{ text: t("nav.back"), callback_data: list.length > 1 ? `ov:${country}:${app}` : `oc:${country}:0` }],
  ]);
}

export async function buyOtp(ctx: Ctx, country: string, app: string, priceNgn?: number) {
  const { account, chatId, out } = ctx;
  const { t } = out;
  if (await isUserSuspended(account.userId)) return out(esc(await t.free(SUSPENDED_MESSAGE)), menuButton(t));
  if (!(await claimPurchase(account.telegramId))) return;
  await out(t("otp.getting"));
  const r = await placeOtpOrder(account.userId, { country, app, priceNgn }, { channel: "bot" }).finally(() => setPending(account.telegramId, null));
  if (!r.ok) {
    const gone = !!r.extra?.optionGone;
    return send(chatId, `❌ ${esc(await t.free(r.error))}`, [
      [{ text: gone ? t("otp.otherOptions") : t("nav.back"), callback_data: gone ? `ov:${country}:${app}` : `oc:${country}:0` }],
      menuRow(t),
    ]);
  }
  return send(
    chatId,
    t("otp.yourNumber", { app: esc(appLabel(app)), number: esc(r.data.number), button: t("otp.check").replace(/^🔄\s*/, "") }),
    otpButtons(t, r.data.id),
  );
}

function otpButtons(t: T, id: string): Keyboard {
  return [
    [{ text: t("otp.check"), callback_data: `on:${id}`, style: "primary" }],
    [{ text: t("otp.cancelRefund"), callback_data: `ox:${id}`, style: "danger" }],
    menuRow(t),
  ];
}

/** Checks the number (same check as the website: saves the code, or refunds after the wait). */
export async function checkOtp(ctx: Ctx, id: string) {
  const { t } = ctx.out;
  const rows = await getOtpOrders(ctx.account.userId);
  const o = rows.find((r) => r.id === id);
  if (!o) return ctx.out(t("otp.notFound"), menuButton(t));
  const head = `📱 ${esc(appLabel(o.app))} · ${esc(countryLabel(o.country))}\n<code>${esc(o.number ?? "")}</code>`;
  if (o.status === "received") {
    return ctx.out(`${head}\n\n${t("otp.code", { code: esc(o.code ?? "") })}${o.sms ? `\n\n${esc(o.sms)}` : ""}`, [
      [{ text: t("otp.another"), callback_data: "ot:0" }],
      menuRow(t),
    ]);
  }
  if (o.status !== "waiting") return ctx.out(`${head}\n\n${t("otp.cancelledRefunded")}`, [otpRow(t), menuRow(t)]);
  const left = Math.max(0, OTP_WAIT_MINUTES - Math.floor((Date.now() - new Date(o.createdAt).getTime()) / 60_000));
  return ctx.out(`${head}\n\n${t("otp.noCodeYet", { minutes: left })}`, otpButtons(t, id));
}

export async function cancelOtp(ctx: Ctx, id: string) {
  const { t } = ctx.out;
  const [row] = await db
    .select()
    .from(otpOrder)
    .where(and(eq(otpOrder.id, id), eq(otpOrder.userId, ctx.account.userId)))
    .limit(1);
  if (!row) return ctx.out(t("otp.notFound"), menuButton(t));
  const result = await cancelAndRefund(row, "otp_cancelled_by_customer");
  if (!result.ok) return ctx.out(t("otp.cantCancel"), otpButtons(t, id));
  return ctx.out(t("otp.cancelled", { amount: naira(row.amount) }), [otpRow(t), menuRow(t)]);
}
