import { db } from "@/db/drizzle";
import { deposit } from "@/db/schema";
import { getOrCreateWallet } from "@/lib/wallet";
import { getManualFunding, type ManualFunding } from "@/lib/manual-funding";
import { getGatewaysOff } from "@/lib/payment-gateways";
import { SITE_URL } from "@/lib/site";
import { getForeignUSDtoNGNRate } from "@/lib/currency";
import { createNowpaymentsInvoice } from "@/lib/nowpayments";

export const MIN_FUND = 1000;
export const MAX_FUND = 10_000_000;

/**
 * Wallet top-ups from the bot, with the same payment methods as the website.
 * Each one creates the same kind of deposit row as the website (tx_ref
 * "dep_…"), so the existing webhooks credit it and message the bot customer.
 */
export type FundMethod = "flutterwave" | "korapay" | "nowpayments";

export const FUND_METHODS: { id: FundMethod; label: string; note: string; env: string; min: number }[] = [
  { id: "korapay", label: "💳 Card / transfer (Korapay)", note: "card or bank transfer", env: "KORAPAY_SECRET_KEY", min: MIN_FUND },
  { id: "flutterwave", label: "💳 Card / transfer / USSD (Flutterwave)", note: "card, transfer or USSD", env: "FLUTTERWAVE_SECRET_KEY", min: MIN_FUND },
  // Same minimum as the website: coins have minimums of a few dollars.
  { id: "nowpayments", label: "🪙 Crypto (USDT, BTC, ETH…)", note: "crypto, in any coin", env: "NOWPAYMENTS_API_KEY", min: 5000 },
];

/** Methods that have their keys set and aren't switched off in admin. */
export async function availableFundMethods() {
  const off = await getGatewaysOff();
  return FUND_METHODS.filter((m) => !!process.env[m.env]?.trim() && !off.includes(m.id));
}

/** Whether manual bank transfers are switched on in admin. */
export async function manualFundingOn(): Promise<boolean> {
  return !(await getGatewaysOff()).includes("manual");
}

type Customer = { userId: string; email: string; name: string };

async function newDeposit(c: Customer, provider: FundMethod, amount: string) {
  const wallet = await getOrCreateWallet(c.userId, "NGN");
  const id = crypto.randomUUID();
  const ref = `dep_${id.replace(/-/g, "")}`;
  return {
    id,
    ref,
    insert: (extra: Partial<typeof deposit.$inferInsert> = {}) =>
      db.insert(deposit).values({
        id,
        userId: c.userId,
        walletId: wallet.id,
        amount,
        currency: "NGN",
        provider,
        plisioOrderNumber: ref,
        status: "pending",
        ...extra,
      }),
  };
}

/** Starts a top-up and returns the hosted payment link to send the customer to. */
export async function createFundingLink(method: FundMethod, c: Customer, amountNgn: number): Promise<string> {
  const amount = Math.round(amountNgn);
  if (method === "nowpayments") return cryptoLink(c, amount);
  return method === "flutterwave" ? flutterwaveLink(c, amount) : korapayLink(c, amount);
}

/** What a crypto top-up of this many ₦ costs, in USD (the website's rate). */
export async function cryptoUsd(amountNgn: number): Promise<number> {
  return Math.round((amountNgn / (await getForeignUSDtoNGNRate())) * 100) / 100;
}

/** NOWPayments' hosted page, as on the website; its webhook credits the wallet and messages the customer. */
async function cryptoLink(c: Customer, amount: number): Promise<string> {
  const dep = await newDeposit(c, "nowpayments", String(amount));
  const invoice = await createNowpaymentsInvoice({
    orderId: dep.ref,
    priceUsd: await cryptoUsd(amount),
    description: `Rogue wallet top-up ₦${amount.toLocaleString("en-NG")}`,
    ipnUrl: `${SITE_URL}/api/webhooks/nowpayments`,
    successUrl: `${SITE_URL}/api/telegram/paid`,
    cancelUrl: `${SITE_URL}/api/telegram/paid`,
  });
  await dep.insert({ invoiceUrl: invoice.invoiceUrl });
  return invoice.invoiceUrl;
}

async function flutterwaveLink(c: Customer, amount: number): Promise<string> {
  const key = process.env.FLUTTERWAVE_SECRET_KEY?.trim();
  if (!key) throw new Error("Flutterwave isn't configured");
  const dep = await newDeposit(c, "flutterwave", String(amount));
  await dep.insert();
  const res = await fetch("https://api.flutterwave.com/v3/payments", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      tx_ref: dep.ref,
      amount,
      currency: "NGN",
      redirect_url: `${SITE_URL}/api/telegram/paid`,
      customer: { email: c.email, name: c.name },
      customizations: { title: "Rogue Socials wallet" },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => null)) as { data?: { link?: string }; message?: string } | null;
  if (!res.ok || !data?.data?.link) {
    console.error("[ShopBot] Flutterwave link failed", data?.message);
    throw new Error("Couldn't create the payment link");
  }
  return data.data.link;
}

/** Korapay's hosted checkout (the website uses its popup instead; same reference scheme and webhook). */
async function korapayLink(c: Customer, amount: number): Promise<string> {
  const key = process.env.KORAPAY_SECRET_KEY?.trim();
  if (!key) throw new Error("Korapay isn't configured");
  const dep = await newDeposit(c, "korapay", String(amount));
  await dep.insert();
  const res = await fetch("https://api.korapay.com/merchant/api/v1/charges/initialize", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      reference: dep.ref,
      amount,
      currency: "NGN",
      narration: "Rogue Socials wallet",
      redirect_url: `${SITE_URL}/api/telegram/paid`,
      notification_url: `${SITE_URL}/api/webhooks/korapay`,
      customer: { name: c.name, email: c.email },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => null)) as { status?: boolean; data?: { checkout_url?: string }; message?: string } | null;
  if (!res.ok || !data?.data?.checkout_url) {
    console.error("[ShopBot] Korapay link failed", data?.message);
    throw new Error("Couldn't create the payment link");
  }
  return data.data.checkout_url;
}

/** Bank-transfer details (same as the website's manual deposit). */
export function manualFunding(): Promise<ManualFunding> {
  return getManualFunding();
}
