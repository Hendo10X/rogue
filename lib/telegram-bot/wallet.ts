import { eq } from "drizzle-orm";
import { db } from "@/db/drizzle";
import { user } from "@/db/schema";
import { esc } from "./api";
import { setPending, type MemberAccount } from "./accounts";
import { availableFundMethods, createFundingLink, cryptoUsd, manualFunding, manualFundingOn, MAX_FUND, MIN_FUND, type FundMethod } from "./funding";
import { balanceOf, menuButton, menuRow, naira, pairs, type Ctx, type Out } from "./ui";

/** Balance and funding (every website payment method). */

const FUND_AMOUNTS = [2000, 5000, 10000, 20000, 50000, 100000];

export async function showBalance(out: Out, account: MemberAccount) {
  const { t } = out;
  const bal = await balanceOf(account);
  return out(t("balance.show", { balance: naira(bal) }), [[{ text: t("menu.fund"), callback_data: "fund" }], menuRow(t)]);
}

export function showFund(out: Out) {
  const { t } = out;
  return out(t("fund.title"), [
    ...pairs(FUND_AMOUNTS.map((n) => ({ text: naira(n), callback_data: `f:${n}` }))),
    [{ text: t("fund.other"), callback_data: "fo" }],
    [{ text: t("fund.bank"), callback_data: "fbk" }],
    menuRow(t),
  ]);
}

export async function askFundAmount(ctx: Ctx) {
  await setPending(ctx.account.telegramId, { kind: "fund_amount" });
  const { t } = ctx.out;
  return ctx.out(t("fund.askAmount", { min: naira(MIN_FUND), max: naira(MAX_FUND) }), menuButton(t));
}

/** The customer typed an amount. */
export async function gotFundAmount(ctx: Ctx, text: string) {
  const amount = Math.round(Number(text.replace(/[₦,\s]/g, "")));
  if (!Number.isFinite(amount) || amount < MIN_FUND || amount > MAX_FUND) {
    const { t } = ctx.out;
    return ctx.out(t("fund.badAmount", { min: naira(MIN_FUND), max: naira(MAX_FUND) }), menuButton(t));
  }
  await setPending(ctx.account.telegramId, null);
  return chooseMethod(ctx, amount);
}

/** Step 2: how to pay. One method skips straight to its link. */
export async function chooseMethod(ctx: Ctx, amount: number) {
  const { out } = ctx;
  const { t } = out;
  if (!Number.isFinite(amount) || amount < MIN_FUND || amount > MAX_FUND) return showFund(out);
  const [all, bankOn] = await Promise.all([availableFundMethods(), manualFundingOn()]);
  const methods = all.filter((m) => amount >= m.min);
  const tooSmall = all.find((m) => amount < m.min);
  const from = tooSmall ? t("fund.methodFrom", { method: t(`method.${tooSmall.id}.label`), min: naira(tooSmall.min) }) : "";
  const bank = bankOn ? [[{ text: t("fund.bank"), callback_data: "fbk" }]] : [];
  if (!methods.length && tooSmall) return out(from, [...bank, [{ text: t("fund.changeAmount"), callback_data: "fund" }], menuRow(t)]);
  if (!methods.length && !bankOn) return out(t("fund.paused"), [menuRow(t)]);
  if (methods.length === 1 && !tooSmall) return startFunding(ctx, methods[0].id, amount);
  if (!methods.length) return out(t("fund.onlineOff"), [...bank, menuRow(t)]);
  return out(t("fund.chooseMethod", { amount: naira(amount) }) + (from && `\n\n${from}`), [
    ...methods.map((m) => [{ text: t(`method.${m.id}.label`), callback_data: `fp:${m.id}:${amount}` }]),
    ...bank,
    [{ text: t("fund.changeAmount"), callback_data: "fund" }],
    menuRow(t),
  ]);
}

export async function startFunding(ctx: Ctx, method: FundMethod, amount: number) {
  const { t } = ctx.out;
  const m = (await availableFundMethods()).find((x) => x.id === method);
  if (!m || !Number.isFinite(amount) || amount < m.min || amount > MAX_FUND) return showFund(ctx.out);
  const [u] = await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, ctx.account.userId)).limit(1);
  try {
    const link = await createFundingLink(method, { userId: ctx.account.userId, email: u?.email ?? "", name: u?.name ?? "Customer" }, amount);
    // Crypto is paid in dollars, so show those too.
    const shown = method === "nowpayments" ? `${naira(amount)} ($${(await cryptoUsd(amount)).toFixed(2)})` : naira(amount);
    return ctx.out(t("fund.payLink", { amount: shown, method: t(`method.${m.id}.note`) }), [
      [{ text: t("fund.payButton", { amount: naira(amount) }), url: link, style: "success" }],
      menuRow(t),
    ]);
  } catch {
    return ctx.out(t("fund.startFailed"), [[{ text: t("menu.fund"), callback_data: "fund" }], menuRow(t)]);
  }
}

export async function showBankTransfer(out: Out) {
  const { t } = out;
  if (!(await manualFundingOn())) {
    return out(t("fund.bankOff"), [[{ text: t("menu.fund"), callback_data: "fund" }], menuRow(t)]);
  }
  const b = await manualFunding();
  return out(
    [
      t("bank.title"),
      "",
      t("bank.bank", { bank: esc(b.bank) }),
      t("bank.accountName", { name: esc(b.accountName) }),
      t("bank.accountNumber", { number: esc(b.accountNumber) }),
      "",
      t("bank.after"),
    ].join("\n"),
    [[{ text: t("bank.sendReceipt"), url: b.proofUrl }], [{ text: t("bank.otherWays"), callback_data: "fund" }], menuRow(t)],
  );
}
