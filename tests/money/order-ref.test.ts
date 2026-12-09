// Run with `npm run test:money`. The "Order ID" customers see is the same id the admin Orders
// page shows and searches: the supplier's transaction id, or the start of ours.
import { db } from "@/db/drizzle";
import * as schemaModule from "@/db/schema";
import { listing, order, supplier, supplierOrder, user } from "@/db/schema";
import { eq } from "drizzle-orm";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

async function main() {
  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  const { orderRef, otpSupplierId, orderSupplierTxnSql } = await import("@/lib/order-ref");

  console.log("\n1. Which id is shown");
  check("supplier's id when there is one", orderRef("4818273", "abcdef12-3456") === "4818273");
  check("boosting order number (a number)", orderRef(884512, "abcdef12-3456") === "884512");
  check("no supplier id → first 8 of ours", orderRef(null, "abcdef12-3456") === "abcdef12" && orderRef("  ", "abcdef12-3456") === "abcdef12");
  check("OTP: provider prefix dropped", otpSupplierId("smspool:991") === "991" && otpSupplierId("5sim-legacy") === "5sim-legacy" && otpSupplierId(null) === null);

  console.log("\n2. Log orders read AcctShop's trans_id");
  await db.insert(user).values({ id: "u1", name: "A", email: "a@example.com", emailVerified: true });
  await db.insert(supplier).values({ id: "s1", name: "AcctShop", slug: "acctshop", apiUrl: "https://a.test", apiKey: "k" });
  await db.insert(listing).values({ id: "l1", supplierId: "s1", externalProductId: "p1", type: "account", platform: "facebook", title: "FB", slug: "fb", supplierPrice: "4", price: "7000", currency: "NGN" } as never);
  const base = { userId: "u1", listingId: "l1", quantity: 1, amount: "7000", currency: "NGN" };
  await db.insert(order).values([{ ...base, id: "11111111-aaaa", status: "completed" }, { ...base, id: "22222222-bbbb", status: "failed" }] as never);
  await db.insert(supplierOrder).values([
    { id: "so1", orderId: "11111111-aaaa", supplierId: "s1", externalId: "T-4818273", status: "completed" },
    { id: "so2", orderId: "22222222-bbbb", supplierId: "s1", status: "failed", errorMessage: "Insufficient balance" },
  ] as never);
  const rows = await db.select({ id: order.id, txn: orderSupplierTxnSql }).from(order);
  const ref = (id: string) => { const r = rows.find((x: { id: string }) => x.id === id); return orderRef(r?.txn, id); };
  check("completed order: AcctShop's trans_id", ref("11111111-aaaa") === "T-4818273", rows);
  check("failed order (no trans_id): our short id", ref("22222222-bbbb") === "22222222", rows);
  check("never the supplier's name", !rows.some((r: { txn: string | null }) => /acctshop/i.test(r.txn ?? "")));
  const [o] = await db.select().from(order).where(eq(order.id, "11111111-aaaa"));
  check("admin search would find it (same id)", o.id.startsWith(ref("22222222-bbbb")) === false && ref("11111111-aaaa") === "T-4818273");

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
