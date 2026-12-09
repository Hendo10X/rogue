import { NextRequest, NextResponse } from "next/server";
import { isUserSuspended, SUSPENDED_MESSAGE } from "@/lib/suspension";
import { auth } from "@/utils/auth";
import { headers } from "next/headers";
import { getOrCreateWallet } from "@/lib/wallet";
import { db } from "@/db/drizzle";
import { deposit } from "@/db/schema";
import { getForeignUSDtoNGNRate, getRates } from "@/lib/currency";
import { fkAmount, fkRef, fkwalletEnabled, fkwalletPayTo, isFkCurrency, normalizeWallet } from "@/lib/fkwallet";
import { and, eq } from "drizzle-orm";
import { createNowpaymentsInvoice, nowpaymentsEnabled } from "@/lib/nowpayments";
import { newPaymentNo, webmoneyEnabled, webmoneyForm, wmInvoiceRef, wmOrderNumber } from "@/lib/webmoney";

/** Crypto starts higher: NOWPayments' coin minimums sit around a few dollars. */
const CRYPTO_MIN_NGN = 5000;

export async function POST(req: NextRequest) {
  const session = await auth.api.getSession({
    headers: await headers(),
  });

  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (await isUserSuspended(session.user.id)) {
    return NextResponse.json({ error: SUSPENDED_MESSAGE }, { status: 403 });
  }

  let body: { amount: number; currency?: string; provider?: string; fkCurrency?: string; fkSender?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid request body" },
      { status: 400 }
    );
  }

  // Crypto is NOWPayments now (Plisio was removed after its Nov 2026 security incident).
  const provider = body.provider;
  const available =
    provider === "korapay" ||
    provider === "flutterwave" ||
    (provider === "nowpayments" && nowpaymentsEnabled()) ||
    (provider === "webmoney" && webmoneyEnabled()) ||
    (provider === "fkwallet" && fkwalletEnabled());
  if (!available) {
    return NextResponse.json(
      { error: "That payment method isn't available. Please pay by card or bank transfer." },
      { status: 400 }
    );
  }
  const amount = Number(body.amount);
  const maxAmount = 10000000;

  // Card/transfer deposits start at ₦500 (stops ₦100 top-ups for ₦20 boosts).
  const minAmount = provider === "nowpayments" ? CRYPTO_MIN_NGN : 500;
  if (!Number.isFinite(amount) || amount < minAmount || amount > maxAmount) {
    return NextResponse.json(
      { error: `Amount must be between ${minAmount} and ${maxAmount}` },
      { status: 400 }
    );
  }

  const wallet = await getOrCreateWallet(session.user.id, "NGN");

  const depositId = crypto.randomUUID();
  const orderNumber = `dep_${depositId.replace(/-/g, "")}`;

  const baseUrl =
    process.env.NEXT_PUBLIC_APP_URL ??
    (process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : "http://localhost:3000");

  if (provider === "korapay") {
    const publicKey = process.env.KORAPAY_PUBLIC_KEY;
    if (!publicKey) {
      return NextResponse.json(
        { error: "Korapay payment provider not configured" },
        { status: 500 }
      );
    }

    const usdToNgn = Number(process.env.NEXT_PUBLIC_USD_TO_NGN) || 1300;
    // For Korapay, the user provides the amount in NGN
    const amountNgn = Math.round(amount);
    const amountUsd = amountNgn / usdToNgn;

    await db.insert(deposit).values({
      id: depositId,
      userId: session.user.id,
      walletId: wallet.id,
      amount: amountNgn.toString(),
      currency: "NGN",
      provider: "korapay",
      plisioOrderNumber: orderNumber,
      status: "pending",
    });

    return NextResponse.json({
      provider: "korapay",
      depositId,
      orderNumber,
      amountUsd: amountUsd,
      amount: amountNgn,
      currency: "NGN",
      publicKey,
      customer: {
        name: session.user.name ?? "Customer",
        email: session.user.email ?? "",
      },
      notificationUrl: `${baseUrl}/api/webhooks/korapay`,
    });
  }

  if (provider === "flutterwave") {
    const publicKey = process.env.FLUTTERWAVE_PUBLIC_KEY;
    if (!publicKey) {
      return NextResponse.json(
        { error: "Flutterwave payment provider not configured" },
        { status: 500 }
      );
    }

    const amountNgn = Math.round(amount);

    await db.insert(deposit).values({
      id: depositId,
      userId: session.user.id,
      walletId: wallet.id,
      amount: amountNgn.toString(),
      currency: "NGN",
      provider: "flutterwave",
      plisioOrderNumber: orderNumber,
      status: "pending",
    });

    return NextResponse.json({
      provider: "flutterwave",
      depositId,
      orderNumber,
      amount: amountNgn,
      currency: "NGN",
      publicKey,
      customer: {
        name: session.user.name ?? "Customer",
        email: session.user.email ?? "",
      },
    });
  }

  // Hosted pages: NOWPayments (crypto) and WebMoney Keeper. The
  // browser goes to their page; their callback credits the wallet.
  const amountNgn = Math.round(amount);
  const base = { id: depositId, userId: session.user.id, walletId: wallet.id, amount: amountNgn.toString(), currency: "NGN", plisioOrderNumber: orderNumber, status: "pending" };

  if (provider === "nowpayments") {
    const priceUsd = amountNgn / (await getForeignUSDtoNGNRate());
    let invoice;
    try {
      invoice = await createNowpaymentsInvoice({
        orderId: orderNumber,
        priceUsd,
        description: `Rogue wallet top-up ₦${amountNgn.toLocaleString("en-NG")}`,
        ipnUrl: `${baseUrl}/api/webhooks/nowpayments`,
        successUrl: `${baseUrl}/wallet/deposit/success`,
        cancelUrl: `${baseUrl}/wallet/deposit`,
      });
    } catch (err) {
      console.error("[NOWPayments] invoice failed", err);
      return NextResponse.json({ error: "Crypto payments are unavailable right now. Please try another method." }, { status: 502 });
    }
    await db.insert(deposit).values({ ...base, provider: "nowpayments", invoiceUrl: invoice.invoiceUrl });
    return NextResponse.json({ provider: "nowpayments", depositId, orderNumber, amount: amountNgn, redirectUrl: invoice.invoiceUrl });
  }

  if (provider === "webmoney") {
    // WMZ (dollars) at the site rate; the browser posts `form` to WebMoney.
    const amountUsd = (amountNgn / (await getForeignUSDtoNGNRate())).toFixed(2);
    const paymentNo = newPaymentNo();
    const form = webmoneyForm({ paymentNo, amountUsd, description: `Rogue wallet top-up ₦${amountNgn.toLocaleString("en-NG")}`, baseUrl });
    await db.insert(deposit).values({ ...base, provider: "webmoney", plisioOrderNumber: wmOrderNumber(paymentNo), invoiceUrl: wmInvoiceRef(amountUsd) });
    return NextResponse.json({ provider: "webmoney", depositId, orderNumber: wmOrderNumber(paymentNo), amount: amountNgn, amountUsd, form });
  }

  if (provider === "fkwallet") {
    // A wallet-to-wallet transfer: the customer sends the exact amount from
    // their FKWallet to ours, then "I've paid" finds it in our history.
    const sender = normalizeWallet(String(body.fkSender ?? ""));
    if (!sender) {
      return NextResponse.json({ error: "Enter your FKWallet wallet number (it starts with F)." }, { status: 400 });
    }
    if (sender === fkwalletPayTo()) {
      return NextResponse.json({ error: "Enter the wallet number you'll pay from." }, { status: 400 });
    }
    const cur = isFkCurrency(body.fkCurrency) ? body.fkCurrency : "USD";
    const [foreign, rates] = await Promise.all([getForeignUSDtoNGNRate(), getRates()]);
    const perUsd = cur === "USD" ? 1 : rates[cur];
    if (!perUsd) {
      return NextResponse.json({ error: "That currency isn't available right now. Try USD." }, { status: 502 });
    }
    const payAmount = fkAmount(amountNgn, perUsd, foreign);
    // One open FKWallet top-up per customer, so a transfer can only match one.
    await db
      .update(deposit)
      .set({ status: "expired" })
      .where(and(eq(deposit.userId, session.user.id), eq(deposit.provider, "fkwallet"), eq(deposit.status, "pending")));
    await db.insert(deposit).values({ ...base, provider: "fkwallet", invoiceUrl: fkRef(cur, payAmount, sender) });
    return NextResponse.json({ provider: "fkwallet", depositId, orderNumber, amount: amountNgn, payTo: fkwalletPayTo(), payAmount, payCurrency: cur, sender });
  }

  return NextResponse.json({ error: "That payment method isn't available." }, { status: 400 });
}
