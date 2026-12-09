// Run with `npm run test:money`. NOWPayments (crypto) and FKWallet (via FreeKassa) deposits:
// credited once, only when the gateway really confirms the full payment.
import { createHash } from "crypto";
import { db } from "@/db/drizzle";
import * as schemaModule from "@/db/schema";
import { deposit, transaction, user, wallet } from "@/db/schema";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

process.env.NOWPAYMENTS_API_KEY = "np-key";
process.env.FREEKASSA_SHOP_ID = "7012";
process.env.FREEKASSA_SECRET_1 = "s1";
process.env.FREEKASSA_SECRET_2 = "s2";
process.env.TELEGRAM_BOT_TOKEN = "admin-bot";
process.env.TELEGRAM_CHAT_ID = "999";

const admin: string[] = [];
const npPayments: Record<string, { payment_id: number; payment_status: string; order_id: string; price_amount: number; pay_currency: string }> = {};
let npAuth = "";
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("api.telegram.org/botadmin-bot/sendMessage")) {
    admin.push(JSON.parse(String(init?.body ?? "{}")).text);
    return new Response(JSON.stringify({ ok: true, result: {} }));
  }
  const m = url.match(/api\.nowpayments\.io\/v1\/payment\/(\d+)/);
  if (m) {
    npAuth = new Headers(init?.headers).get("x-api-key") ?? "";
    const p = npPayments[m[1]];
    return p ? new Response(JSON.stringify(p)) : new Response(JSON.stringify({ message: "not found" }), { status: 404 });
  }
  return new Response("not mocked", { status: 500 });
}) as typeof fetch;

const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const balance = async () => Number((await db.select().from(wallet).where(eq(wallet.id, "w1")))[0].balance);

async function main() {
  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  await db.insert(user).values({ id: "u1", name: "Ivan", email: "ivan@example.com", emailVerified: true });
  await db.insert(wallet).values({ id: "w1", userId: "u1", currency: "NGN", balance: "0" });
  const { fkwalletPayUrl, rubAmount, amountFromPayUrl } = await import("@/lib/fkwallet");
  const { POST: npHook } = await import("@/app/api/webhooks/nowpayments/route");
  const { POST: fkPost, GET: fkGet } = await import("@/app/api/webhooks/fkwallet/route");

  console.log("\n1. NOWPayments: only a finished payment, looked up on their API, credits");
  await db.insert(deposit).values({ id: "dn", userId: "u1", walletId: "w1", amount: "10000", currency: "NGN", provider: "nowpayments", plisioOrderNumber: "dep_np1", invoiceUrl: "https://nowpayments.io/payment/?iid=1" });
  const ipn = (payment_id: number, extra: Record<string, unknown> = {}) =>
    npHook(new NextRequest("http://x/api/webhooks/nowpayments", { method: "POST", body: JSON.stringify({ payment_id, ...extra }) }));
  npPayments["501"] = { payment_id: 501, payment_status: "confirming", order_id: "dep_np1", price_amount: 7.3, pay_currency: "usdttrc20" };
  await ipn(501, { payment_status: "finished" }); // a forged body saying "finished" changes nothing
  check("confirming (even if the body claims finished): not credited", (await balance()) === 0);
  check("asked NOWPayments with our API key", npAuth === "np-key", npAuth);
  npPayments["501"].payment_status = "finished";
  await Promise.all([ipn(501), ipn(501)]);
  await ipn(501);
  check("finished: credited ₦10,000 exactly once", (await balance()) === 10000, await balance());
  const [dn] = await db.select().from(deposit).where(eq(deposit.id, "dn"));
  check("deposit completed with the payment id", dn.status === "completed" && dn.plisioTxnId === "501", dn);
  check("one admin alert", admin.filter((t) => t.includes("NOWPayments")).length === 1 && admin[0] === "💰 <b>₦10,000</b> deposit · NOWPayments · Ivan · ivan@example.com", admin);
  const txs = await db.select().from(transaction).where(eq(transaction.walletId, "w1"));
  check("one deposit transaction", txs.length === 1 && txs[0].type === "deposit", txs.length);
  npPayments["502"] = { payment_id: 502, payment_status: "finished", order_id: "dep_someone_else", price_amount: 7.3, pay_currency: "btc" };
  const r502 = await ipn(502);
  check("a payment for an unknown order credits nothing", r502.status === 200 && (await balance()) === 10000);
  const r404 = await ipn(999);
  check("lookup failure → 5xx so NOWPayments retries", r404.status === 502);
  await db.insert(deposit).values({ id: "dx", userId: "u1", walletId: "w1", amount: "8000", currency: "NGN", provider: "nowpayments", plisioOrderNumber: "dep_np2" });
  npPayments["503"] = { payment_id: 503, payment_status: "expired", order_id: "dep_np2", price_amount: 5, pay_currency: "btc" };
  await ipn(503);
  const [dx] = await db.select().from(deposit).where(eq(deposit.id, "dx"));
  check("expired: marked expired, nothing credited", dx.status === "expired" && (await balance()) === 10000, dx.status);

  console.log("\n2. FKWallet pay link (FreeKassa SCI)");
  const rub = rubAmount(10000, 1370, 80);
  check("₦10,000 at ₦1,370/$ and ₽80/$ = ₽583.94", rub === "583.94", rub);
  const link = fkwalletPayUrl({ orderId: "dep_fk1", amountRub: rub });
  const q = new URL(link).searchParams;
  check("pay.fk.money link with shop, amount, RUB, order, FK WALLET RUB", link.startsWith("https://pay.fk.money/?") && q.get("m") === "7012" && q.get("oa") === "583.94" && q.get("currency") === "RUB" && q.get("o") === "dep_fk1" && q.get("i") === "1", link);
  check("signed md5(m:oa:secret1:currency:o)", q.get("s") === md5("7012:583.94:s1:RUB:dep_fk1"), q.get("s"));
  check("no email or personal data in the link", !/em=|ivan/.test(link), link);
  check("amount read back from the link", amountFromPayUrl(link) === 583.94);

  console.log("\n3. FKWallet notification");
  await db.insert(deposit).values({ id: "df", userId: "u1", walletId: "w1", amount: "10000", currency: "NGN", provider: "fkwallet", plisioOrderNumber: "dep_fk1", invoiceUrl: link });
  const notify = (amount: string, opts: { secret?: string; order?: string; merchant?: string } = {}) => {
    const order = opts.order ?? "dep_fk1";
    const merchant = opts.merchant ?? "7012";
    const body = new URLSearchParams({ MERCHANT_ID: merchant, AMOUNT: amount, intid: "88001", MERCHANT_ORDER_ID: order, CUR_ID: "1", SIGN: md5(`${merchant}:${amount}:${opts.secret ?? "s2"}:${order}`) });
    return fkPost(new NextRequest("http://x/api/webhooks/fkwallet", { method: "POST", body: body.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } }));
  };
  const bad = await notify("583.94", { secret: "wrong" });
  check("wrong signature refused", bad.status === 400 && (await balance()) === 10000);
  const other = await notify("583.94", { merchant: "9999" });
  check("another shop's notification refused", other.status === 400);
  const short = await notify("300.00");
  check("underpaid (₽300 of ₽583.94) refused", short.status === 400 && (await balance()) === 10000, await short.clone().text());
  const ok = await notify("583.94");
  check("full payment: answers YES", ok.status === 200 && (await ok.text()) === "YES");
  check("credited ₦10,000", (await balance()) === 20000, await balance());
  const again = await notify("583.94");
  check("repeat notification: YES, not credited twice", (await again.text()) === "YES" && (await balance()) === 20000);
  const viaGet = await fkGet(new NextRequest(`http://x/api/webhooks/fkwallet?${new URLSearchParams({ MERCHANT_ID: "7012", AMOUNT: "583.94", intid: "1", MERCHANT_ORDER_ID: "dep_fk1", SIGN: md5("7012:583.94:s2:dep_fk1") })}`));
  check("GET notifications work too (and stay idempotent)", (await viaGet.text()) === "YES" && (await balance()) === 20000);
  const [df] = await db.select().from(deposit).where(eq(deposit.id, "df"));
  check("deposit completed with FreeKassa's id", df.status === "completed" && df.plisioTxnId === "88001", df);
  check("admin alert says FKWallet", admin.some((t) => t === "💰 <b>₦10,000</b> deposit · FKWallet · Ivan · ivan@example.com"), admin);
  const unknown = await notify("10.00", { order: "dep_nope" });
  check("unknown order refused", unknown.status === 404);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
