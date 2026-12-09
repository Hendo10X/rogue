/**
 * NOWPayments (crypto). Replaces Plisio, which was removed after its Nov 2026
 * security incident.
 *
 * Flow: we create a hosted invoice priced in USD (the ₦ amount at the site
 * rate), the customer pays in any coin on NOWPayments' page, and NOWPayments
 * calls /api/webhooks/nowpayments. We never trust that callback's body: we
 * take only its payment_id and ask NOWPayments' API for the payment, then
 * credit when it is "finished" for one of our invoices.
 *
 * Env: NOWPAYMENTS_API_KEY. Without it the option is hidden.
 */

const API = "https://api.nowpayments.io/v1";

export function nowpaymentsEnabled(): boolean {
  return !!process.env.NOWPAYMENTS_API_KEY?.trim();
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const key = process.env.NOWPAYMENTS_API_KEY?.trim();
  if (!key) throw new Error("NOWPAYMENTS_API_KEY is not set");
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { "x-api-key": key, "Content-Type": "application/json", ...(init?.headers ?? {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok || !json) throw new Error(`NOWPayments ${res.status}: ${json?.message ?? "no response"}`);
  return json;
}

export async function createNowpaymentsInvoice(p: {
  orderId: string;
  priceUsd: number;
  description: string;
  ipnUrl: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<{ id: string; invoiceUrl: string }> {
  const inv = await call<{ id: string | number; invoice_url: string }>("/invoice", {
    method: "POST",
    body: JSON.stringify({
      price_amount: Math.round(p.priceUsd * 100) / 100,
      price_currency: "usd",
      order_id: p.orderId,
      order_description: p.description,
      ipn_callback_url: p.ipnUrl,
      success_url: p.successUrl,
      cancel_url: p.cancelUrl,
    }),
  });
  if (!inv.invoice_url) throw new Error("NOWPayments returned no invoice link");
  return { id: String(inv.id), invoiceUrl: inv.invoice_url };
}

export type NowpaymentsPayment = {
  payment_id: number | string;
  payment_status: string;
  order_id?: string | null;
  price_amount?: number;
  price_currency?: string;
  pay_currency?: string;
  actually_paid?: number;
};

/** The payment as NOWPayments' own API reports it (the source of truth). */
export function getNowpaymentsPayment(paymentId: string | number): Promise<NowpaymentsPayment> {
  return call<NowpaymentsPayment>(`/payment/${encodeURIComponent(String(paymentId))}`);
}
