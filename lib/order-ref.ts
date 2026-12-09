import { sql } from "drizzle-orm";

/**
 * The "Order ID" customers see and quote to support: the supplier's own
 * transaction id (AcctShop trans_id, boosting order no., proxy order, OTP
 * number id), or the start of our id when there is none. It's what the admin
 * Orders page shows and searches, so pasting it there finds the order. The
 * supplier is never named.
 */
export function orderRef(supplierTxnId: string | number | null | undefined, ourId: string): string {
  const s = supplierTxnId == null ? "" : String(supplierTxnId).trim();
  return s || ourId.slice(0, 8);
}

/** "smspool:123" → "123": the OTP provider's own id for the number. */
export function otpSupplierId(providerNumberId: string | null | undefined): string | null {
  return providerNumberId ? providerNumberId.slice(providerNumberId.indexOf(":") + 1) : null;
}

/** For a select on `order`: the supplier's transaction id from supplier_order. */
export const orderSupplierTxnSql = sql<string | null>`(select so.external_id from supplier_order so where so.order_id = "order"."id" and so.external_id is not null order by so.created_at desc limit 1)`;
