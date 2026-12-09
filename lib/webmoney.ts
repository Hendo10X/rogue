import { createHash, randomInt, timingSafeEqual } from "crypto";

/**
 * WebMoney Keeper payments through WebMoney Merchant ("Web Merchant
 * Interface", merchant.web.money/conf/guide.asp). Replaces FKWallet.
 *
 * 1. The customer enters ₦; we post a form to WebMoney for the dollar
 *    equivalent (site rate) into our WMZ (Z…) purse.
 * 2. WebMoney calls our Result URL twice: a pre-request (LMI_PREREQUEST=1),
 *    answered "YES" if the order is ours and the amount is right; then the
 *    payment notification, signed with LMI_HASH = SHA256 of
 *      LMI_PAYEE_PURSE + LMI_PAYMENT_AMOUNT + LMI_PAYMENT_NO + LMI_MODE +
 *      LMI_SYS_INVS_NO + LMI_SYS_TRANS_NO + LMI_SYS_TRANS_DATE +
 *      Secret Key + LMI_PAYER_PURSE + LMI_PAYER_WM
 *    (no separators). The deposit is found by LMI_PAYMENT_NO, which is part
 *    of that signature, never by an unsigned extra field.
 *
 * Purse settings (merchant.web.money → Settings): Secret Key = WEBMONEY_SECRET_KEY,
 * signature method SHA256, "Transmit the parameters in prerequest" on,
 * Result URL https://roguesocials.com/api/webhooks/webmoney.
 * Env: WEBMONEY_PURSE (Z…), WEBMONEY_SECRET_KEY. Without them it's hidden.
 * WEBMONEY_TEST_MODE=1 also accepts test payments (LMI_MODE=1), for trying it out.
 */

export const WEBMONEY_PAY_URL = "https://merchant.web.money/lmi/payment_utf.asp";

function env() {
  return {
    purse: process.env.WEBMONEY_PURSE?.trim().toUpperCase() ?? "",
    secret: process.env.WEBMONEY_SECRET_KEY?.trim() ?? "",
    testMode: process.env.WEBMONEY_TEST_MODE === "1",
  };
}

export function webmoneyEnabled(): boolean {
  const e = env();
  return /^Z\d{12}$/.test(e.purse) && !!e.secret;
}

/** WebMoney wants a whole number of at most 15 digits: time in ms + 2 random digits. */
export function newPaymentNo(now = Date.now()): string {
  return `${now}${String(randomInt(0, 100)).padStart(2, "0")}`;
}

/** How a WebMoney deposit is stored: order number "wm<no>", expected amount on invoice_url. */
export const wmOrderNumber = (paymentNo: string) => `wm${paymentNo}`;
export const wmInvoiceRef = (amountUsd: string) => `webmoney:${env().purse}:${amountUsd}`;
export function amountFromInvoiceRef(ref: string | null | undefined): number | null {
  const n = Number(ref?.split(":")[2]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The fields of the form the browser posts to WebMoney. */
export function webmoneyForm(p: { paymentNo: string; amountUsd: string; description: string; baseUrl: string }) {
  return {
    action: WEBMONEY_PAY_URL,
    fields: {
      LMI_PAYEE_PURSE: env().purse,
      LMI_PAYMENT_AMOUNT: p.amountUsd,
      LMI_PAYMENT_NO: p.paymentNo,
      LMI_PAYMENT_DESC_BASE64: Buffer.from(p.description, "utf8").toString("base64"),
      LMI_RESULT_URL: `${p.baseUrl}/api/webhooks/webmoney`,
      LMI_SUCCESS_URL: `${p.baseUrl}/wallet/deposit/success`,
      LMI_SUCCESS_METHOD: "2",
      LMI_FAIL_URL: `${p.baseUrl}/wallet/deposit`,
      LMI_FAIL_METHOD: "2",
    } as Record<string, string>,
  };
}

export type WmNotice = Record<string, string>;

export function expectedHash(n: WmNotice): string {
  const s =
    (n.LMI_PAYEE_PURSE ?? "") +
    (n.LMI_PAYMENT_AMOUNT ?? "") +
    (n.LMI_PAYMENT_NO ?? "") +
    (n.LMI_MODE ?? "") +
    (n.LMI_SYS_INVS_NO ?? "") +
    (n.LMI_SYS_TRANS_NO ?? "") +
    (n.LMI_SYS_TRANS_DATE ?? "") +
    env().secret +
    (n.LMI_PAYER_PURSE ?? "") +
    (n.LMI_PAYER_WM ?? "");
  return createHash("sha256").update(s, "utf8").digest("hex").toUpperCase();
}

/** Problems with a payment notification, or null when it's genuine and for our purse. */
export function checkNotice(n: WmNotice): string | null {
  const { purse, secret, testMode } = env();
  if (!secret || !purse) return "not configured";
  if ((n.LMI_PAYEE_PURSE ?? "").toUpperCase() !== purse) return "wrong purse";
  if (n.LMI_MODE !== "0" && !(testMode && n.LMI_MODE === "1")) return "test payment";
  // Holds (LMI_HOLD) change the signed string and aren't used here.
  if (n.LMI_HOLD) return "hold payments aren't accepted";
  const want = Buffer.from(expectedHash(n));
  const got = Buffer.from((n.LMI_HASH ?? "").toUpperCase());
  return want.length === got.length && timingSafeEqual(want, got) ? null : "bad signature";
}
