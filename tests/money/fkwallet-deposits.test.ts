// Run with `npm run test:money`. FKWallet top-ups by wallet transfer: the customer sends the exact
// amount from their wallet; "I've paid" finds it in our history (sender + currency + amount) once.
let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

process.env.FKWALLET_PUBLIC_KEY = "pub123";
process.env.FKWALLET_PRIVATE_KEY = "priv456";
process.env.FKWALLET_WALLET_ID = "F1111222233334444";

let lastUrl = "";
let lastAuth = "";
let history: unknown[] = [];
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  lastUrl = String(input);
  lastAuth = new Headers(init?.headers).get("authorization") ?? "";
  if (lastUrl.includes("api.fkwallet.io")) return new Response(JSON.stringify({ status: "ok", data: history }));
  return new Response("not mocked", { status: 500 });
}) as typeof fetch;

// The real shape of an incoming transfer, from the client's wallet history.
const income = (over: Record<string, unknown> = {}, info: Record<string, unknown> = {}) => ({
  id: 61518545, currency: 1, currency_code: "USD", amount: 6.27, date: "2026-12-09 15:40:04", operation: "Transfer", operation_title: "Перевод",
  info: { id: 15407716, amount: 6.3, amount_to: 6.27, fee: 0.03, status: "success", description: "Перевод #15407716. Payment ID: 118488", account: "F7202497459962865", sub_type: "income", ...info },
  ...over,
});

async function main() {
  const { createHash } = await import("crypto");
  const { normalizeWallet, fkwalletEnabled, fkwalletPayTo, fkAmount, fkRef, parseFkRef, findFkPayment, fetchFkHistory } = await import("@/lib/fkwallet");

  console.log("\n1. Setup and amounts");
  check("enabled with both keys and our wallet", fkwalletEnabled() && fkwalletPayTo() === "F1111222233334444");
  check("wallet numbers tidied: spaces, lower-case f, missing F", normalizeWallet(" f7202 4974 5996 2865") === "F7202497459962865" && normalizeWallet("7202497459962865") === "F7202497459962865");
  check("rejects things that aren't wallet numbers", normalizeWallet("hello") === "" && normalizeWallet("F12") === "" && normalizeWallet("") === "");
  // ₦10,000 at $1 = ₦1,600 → $6.25, plus 0.01–0.49 so each payment is distinct.
  const a = Number(fkAmount(10000, 1, 1600, 0));
  const b = Number(fkAmount(10000, 1, 1600, 0.999));
  check("USD: $6.25 + 1–49 cents", a === 6.26 && b === 6.74, [a, b]);
  check("RUB at 90/$: ₽562.50 + cents", Number(fkAmount(10000, 90, 1600, 0)) === 562.51);
  const ref = fkRef("USD", "6.27", "F7202497459962865");
  check("stored reference reads back", JSON.stringify(parseFkRef(ref)) === JSON.stringify({ currency: "USD", amount: 6.27, sender: "F7202497459962865" }));
  check("other references don't parse", parseFkRef("webmoney:Z1:7.30") === null && parseFkRef(null) === null);

  console.log("\n2. Reading the history");
  history = [income()];
  const items = await fetchFkHistory(new Date("2026-12-08T00:00:00Z"), new Date("2026-12-10T00:00:00Z"));
  check("asks /v1/{public key}/history with the dates", lastUrl.startsWith("https://api.fkwallet.io/v1/pub123/history?date_from=2026-12-08&date_to=2026-12-10"), lastUrl);
  check("signed with sha256(private key)", lastAuth === `Bearer ${createHash("sha256").update("priv456").digest("hex")}`);
  check("returns the items", items.length === 1);

  console.log("\n3. Matching the transfer");
  const want = { currency: "USD" as const, amount: 6.27, sender: "F7202497459962865", createdAt: new Date("2026-12-09T15:30:00Z") };
  const none = () => false;
  check("matching transfer found, by its transfer id", findFkPayment([income()], want, none)?.txnId === "fk:15407716");
  check("overpaying still matches", !!findFkPayment([income({ amount: 7 })], want, none));
  check("underpaid: no", findFkPayment([income({ amount: 6.2 })], want, none) === null);
  check("from another wallet: no", findFkPayment([income({}, { account: "F9999999999999999" })], want, none) === null);
  check("other currency: no", findFkPayment([income({ currency_code: "RUB" })], want, none) === null);
  check("outgoing transfer: no", findFkPayment([income({ amount: -6.27 }, { sub_type: "outcome" })], want, none) === null);
  check("exchange, not a transfer: no", findFkPayment([income({ operation: "Exchange" })], want, none) === null);
  check("not completed yet: no", findFkPayment([income({}, { status: "in_process" })], want, none) === null);
  check("made a day before the top-up: no", findFkPayment([income({ date: "2026-12-08 10:00:00" })], want, none) === null);
  check("FKWallet's clock a few hours off: still matches", !!findFkPayment([income({ date: "2026-12-09 13:00:00" })], want, none));
  check("already used for another top-up: no", findFkPayment([income()], want, (id) => id === "fk:15407716") === null);
  check("skips a used one and takes the next", findFkPayment([income(), income({}, { id: 2 })], want, (id) => id === "fk:15407716")?.txnId === "fk:2");

  console.log("\n4. Crediting once");
  const { db } = await import("@/db/drizzle");
  const schemaModule = await import("@/db/schema");
  const { deposit, user, wallet } = schemaModule;
  const { eq } = await import("drizzle-orm");
  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  await db.insert(user).values({ id: "u1", name: "Ivan", email: "ivan@example.com", emailVerified: true });
  await db.insert(wallet).values({ id: "w1", userId: "u1", currency: "NGN", balance: "0" });
  await db.insert(deposit).values({ id: "df", userId: "u1", walletId: "w1", amount: "10000", currency: "NGN", provider: "fkwallet", plisioOrderNumber: "dep_fk1", invoiceUrl: ref });
  const { creditConfirmedDeposit } = await import("@/lib/deposit-credit");
  const [dep] = await db.select().from(deposit).where(eq(deposit.id, "df"));
  const m = findFkPayment([income()], { ...parseFkRef(dep.invoiceUrl)!, createdAt: new Date("2026-12-09T15:30:00Z") }, none)!;
  const first = await creditConfirmedDeposit(dep, { provider: "FKWallet", txnId: m.txnId });
  const again = await creditConfirmedDeposit(dep, { provider: "FKWallet", txnId: m.txnId });
  const [w] = await db.select().from(wallet).where(eq(wallet.id, "w1"));
  const [after] = await db.select().from(deposit).where(eq(deposit.id, "df"));
  check("credited ₦10,000 exactly once", first && !again && Number(w.balance) === 10000, w.balance);
  check("top-up remembers the transfer it used", after.status === "completed" && after.plisioTxnId === "fk:15407716");

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
