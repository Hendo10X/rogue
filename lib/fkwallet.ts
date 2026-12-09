import { createHash, timingSafeEqual } from "crypto";

/**
 * FKWallet payments, for Russian customers. FKWallet has no merchant API of
 * its own: shops take FKWallet through FreeKassa, its sister service, with a
 * signed pay link (FreeKassa "SCI", docs.freekassa.net):
 *
 *   https://pay.fk.money/?m=<shop>&oa=<amount>&currency=RUB&o=<order>&i=1&s=<sign>
 *   sign  = md5("m:oa:secret1:currency:o")      (i=1 offers FK WALLET RUB first)
 *
 * When paid, FreeKassa calls our notification URL with MERCHANT_ID, AMOUNT,
 * MERCHANT_ORDER_ID, intid and SIGN = md5("MERCHANT_ID:AMOUNT:secret2:MERCHANT_ORDER_ID"),
 * and expects the plain text "YES" back.
 *
 * The customer enters ₦; we charge the RUB equivalent at today's rate and keep
 * the pay link (with its RUB amount) on the deposit, so the callback can check
 * the full amount was paid. Env: FREEKASSA_SHOP_ID, FREEKASSA_SECRET_1,
 * FREEKASSA_SECRET_2. Without them the option is hidden.
 */

export const FREEKASSA_PAY_URL = "https://pay.fk.money/";
/** FreeKassa's payment-method id for "FK WALLET RUB". */
const FK_WALLET_RUB = "1";

function md5(s: string): string {
  return createHash("md5").update(s).digest("hex");
}

function env() {
  return {
    shopId: process.env.FREEKASSA_SHOP_ID?.trim() ?? "",
    secret1: process.env.FREEKASSA_SECRET_1?.trim() ?? "",
    secret2: process.env.FREEKASSA_SECRET_2?.trim() ?? "",
  };
}

export function fkwalletEnabled(): boolean {
  const e = env();
  return !!(e.shopId && e.secret1 && e.secret2);
}

/** "1234.50": FreeKassa amounts, always two decimals. */
export function rubAmount(ngn: number, ngnPerUsd: number, rubPerUsd: number): string {
  return ((ngn / ngnPerUsd) * rubPerUsd).toFixed(2);
}

export function fkwalletPayUrl(p: { orderId: string; amountRub: string }): string {
  const { shopId, secret1 } = env();
  const q = new URLSearchParams({
    m: shopId,
    oa: p.amountRub,
    currency: "RUB",
    o: p.orderId,
    i: FK_WALLET_RUB,
    lang: "en",
    s: md5(`${shopId}:${p.amountRub}:${secret1}:RUB:${p.orderId}`),
  });
  return `${FREEKASSA_PAY_URL}?${q.toString()}`;
}

/** The RUB amount the pay link asked for (what the callback must match). */
export function amountFromPayUrl(url: string | null | undefined): number | null {
  if (!url) return null;
  try {
    const n = Number(new URL(url).searchParams.get("oa"));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export type FkNotification = { merchantId: string; amount: string; orderId: string; intid: string; sign: string };

export function readFkNotification(params: URLSearchParams): FkNotification {
  return {
    merchantId: params.get("MERCHANT_ID") ?? "",
    amount: params.get("AMOUNT") ?? "",
    orderId: params.get("MERCHANT_ORDER_ID") ?? "",
    intid: params.get("intid") ?? "",
    sign: (params.get("SIGN") ?? "").toLowerCase(),
  };
}

/** True only for a callback signed with our secret word 2, for our shop. */
export function verifyFkNotification(n: FkNotification): boolean {
  const { shopId, secret2 } = env();
  if (!shopId || !secret2 || n.merchantId !== shopId || !n.sign) return false;
  const want = Buffer.from(md5(`${n.merchantId}:${n.amount}:${secret2}:${n.orderId}`));
  const got = Buffer.from(n.sign);
  return want.length === got.length && timingSafeEqual(want, got);
}
