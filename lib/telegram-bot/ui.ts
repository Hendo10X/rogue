import { formatAmount } from "@/lib/currency";
import { getWalletBalance } from "@/lib/wallet";
import type { Button, Keyboard } from "./api";
import type { MemberAccount } from "./accounts";
import type { T } from "./i18n";

/**
 * Where a reply goes: edit the pressed message, or send a new one. `out.t`
 * translates into the customer's language (lib/telegram-bot/i18n.ts).
 */
export type Out = ((text: string, keyboard?: Keyboard) => Promise<unknown>) & { t: T };

export function makeOut(t: T, deliver: (text: string, keyboard?: Keyboard) => Promise<unknown>): Out {
  return Object.assign(deliver, { t });
}

/** Everything a member screen needs. `chatId` is for extra messages (long deliveries). */
export type Ctx = { out: Out; chatId: number; account: MemberAccount };

export const naira = (n: number | string) => `₦${formatAmount(n)}`;
export const menuRow = (t: T): Button[] => [{ text: t("nav.menu"), callback_data: "m" }];
export const menuButton = (t: T): Keyboard => [menuRow(t)];
export const PAGE = 8;

export async function balanceOf(account: MemberAccount): Promise<number> {
  const w = await getWalletBalance(account.userId, "NGN").catch(() => null);
  return Number((w as { balance?: string } | null)?.balance ?? 0) || 0;
}

/** Buttons two per row. */
export function pairs(buttons: Button[]): Keyboard {
  const rows: Keyboard = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  return rows;
}

/** "⬅️ Back" / "More ➡️" for a paged list; `cb(page)` builds the button data. */
export function pager(t: T, page: number, hasMore: boolean, cb: (p: number) => string): Keyboard {
  const nav = [
    ...(page > 0 ? [{ text: t("nav.back"), callback_data: cb(page - 1) }] : []),
    ...(hasMore ? [{ text: t("nav.more"), callback_data: cb(page + 1) }] : []),
  ];
  return nav.length ? [nav] : [];
}

/** Telegram button data is capped at 64 bytes. */
export const fits = (data: string) => new TextEncoder().encode(data).length <= 64;

/** The "not enough balance" screen, with a fund button. */
export function shortOf(ctx: Ctx, what: string, total: number, balance: number, back: string) {
  const { t } = ctx.out;
  return ctx.out(t("short.body", { what, total: naira(total), balance: naira(balance), need: naira(Math.ceil(total - balance)) }), [
    [{ text: t("menu.fund"), callback_data: "fund", style: "success" }],
    [{ text: t("nav.back"), callback_data: back }],
    menuRow(t),
  ]);
}

/** Sends long text (deliveries) as one or more <pre> blocks; Telegram caps messages at 4096 characters. */
export async function sendBlocks(send: (text: string) => Promise<unknown>, text: string, esc: (s: string) => string) {
  for (let i = 0; i < text.length; i += 3500) await send(`<pre>${esc(text.slice(i, i + 3500))}</pre>`);
}
