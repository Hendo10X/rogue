// Run with `npm run test:money`. NOWPayments (crypto) and WebMoney Keeper deposits:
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
process.env.WEBMONEY_PURSE = "Z145179295679";
process.env.WEBMONEY_SECRET_KEY = "wm-secret";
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

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex").toUpperCase();
const balance = async () => Number((await db.select().from(wallet).where(eq(wallet.id, "w1")))[0].balance);

async function main() {
  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  await db.insert(user).values({ id: "u1", name: "Ivan", email: "ivan@example.com", emailVerified: true });
  await db.insert(wallet).values({ id: "w1", userId: "u1", currency: "NGN", balance: "0" });
  const { webmoneyForm, newPaymentNo, wmOrderNumber, wmInvoiceRef, webmoneyEnabled } = await import("@/lib/webmoney");
  const { POST: npHook } = await import("@/app/api/webhooks/nowpayments/route");
  const { POST: wmHook } = await import("@/app/api/webhooks/webmoney/route");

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

  console.log("\n2. WebMoney payment form");
  check("enabled with a Z purse and a secret", webmoneyEnabled());
  const no = newPaymentNo(1765000000000);
  check("payment number: digits only, at most 15", /^\d{15}$/.test(no) && Number(no) < 999999999999999, no);
  const form = webmoneyForm({ paymentNo: no, amountUsd: "7.30", description: "Rogue wallet top-up ₦10,000", baseUrl: "https://roguesocials.com" });
  check("posts to WebMoney Merchant (UTF-8 form)", form.action === "https://merchant.web.money/lmi/payment_utf.asp", form.action);
  check("our purse, amount and number", form.fields.LMI_PAYEE_PURSE === "Z145179295679" && form.fields.LMI_PAYMENT_AMOUNT === "7.30" && form.fields.LMI_PAYMENT_NO === no);
  check("description sent as Base64 UTF-8", Buffer.from(form.fields.LMI_PAYMENT_DESC_BASE64, "base64").toString("utf8") === "Rogue wallet top-up ₦10,000");
  check("result URL is our webhook", form.fields.LMI_RESULT_URL === "https://roguesocials.com/api/webhooks/webmoney");
  check("secret key never goes in the form", !JSON.stringify(form).includes("wm-secret"));

  console.log("\n3. WebMoney pre-request and notification");
  await db.insert(deposit).values({ id: "dw", userId: "u1", walletId: "w1", amount: "10000", currency: "NGN", provider: "webmoney", plisioOrderNumber: wmOrderNumber(no), invoiceUrl: wmInvoiceRef("7.30") });
  const post = (fields: Record<string, string>) =>
    wmHook(new NextRequest("http://x/api/webhooks/webmoney", { method: "POST", body: new URLSearchParams(fields).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } }));
  const pre = { LMI_PREREQUEST: "1", LMI_PAYEE_PURSE: "Z145179295679", LMI_PAYMENT_AMOUNT: "7.30", LMI_PAYMENT_NO: no, LMI_MODE: "0", LMI_PAYER_WM: "123456789012", LMI_PAYER_PURSE: "Z111111111111" };
  check("pre-request for our order: exactly YES", (await (await post(pre)).text()) === "YES");
  check("pre-request with a lower amount: not YES", (await (await post({ ...pre, LMI_PAYMENT_AMOUNT: "1.00" })).text()) !== "YES");
  check("pre-request for an unknown order: not YES", (await (await post({ ...pre, LMI_PAYMENT_NO: "1" })).text()) !== "YES");
  check("pre-request credits nothing", (await balance()) === 10000);

  const paid = (over: Record<string, string> = {}, secret = "wm-secret") => {
    const n: Record<string, string> = { LMI_PAYEE_PURSE: "Z145179295679", LMI_PAYMENT_AMOUNT: "7.30", LMI_PAYMENT_NO: no, LMI_MODE: "0", LMI_SYS_INVS_NO: "555", LMI_SYS_TRANS_NO: "777001", LMI_SYS_TRANS_DATE: "20261209 14:00:00", LMI_PAYER_PURSE: "Z111111111111", LMI_PAYER_WM: "123456789012", ...over };
    n.LMI_HASH = sha256(n.LMI_PAYEE_PURSE + n.LMI_PAYMENT_AMOUNT + n.LMI_PAYMENT_NO + n.LMI_MODE + n.LMI_SYS_INVS_NO + n.LMI_SYS_TRANS_NO + n.LMI_SYS_TRANS_DATE + secret + n.LMI_PAYER_PURSE + n.LMI_PAYER_WM);
    return n;
  };
  check("wrong secret refused", (await post(paid({}, "guess"))).status === 400 && (await balance()) === 10000);
  const tampered = paid();
  tampered.LMI_PAYMENT_AMOUNT = "70.00"; // changed after signing
  check("amount changed after signing refused", (await post(tampered)).status === 400);
  check("test-mode payment refused (LMI_MODE=1)", (await post(paid({ LMI_MODE: "1" }))).status === 400);
  check("underpaid ($1 of $7.30) refused", (await post(paid({ LMI_PAYMENT_AMOUNT: "1.00" }))).status === 400 && (await balance()) === 10000);
  check("another purse refused", (await post(paid({ LMI_PAYEE_PURSE: "Z999999999999" }))).status === 400);
  const lower = paid();
  lower.LMI_HASH = lower.LMI_HASH.toLowerCase();
  const ok = await post(lower);
  check("genuine notification (any hash case): accepted", ok.status === 200, await ok.clone().text());
  check("credited ₦10,000", (await balance()) === 20000, await balance());
  await post(paid());
  check("repeat notification: not credited twice", (await balance()) === 20000);
  const [dw] = await db.select().from(deposit).where(eq(deposit.id, "dw"));
  check("deposit completed with WebMoney's transaction no", dw.status === "completed" && dw.plisioTxnId === "777001", dw);
  check("admin alert says WebMoney", admin.some((t) => t === "💰 <b>₦10,000</b> deposit · WebMoney · Ivan · ivan@example.com"), admin);
  check("pre-request after payment: not YES", (await (await post(pre)).text()) !== "YES");

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
