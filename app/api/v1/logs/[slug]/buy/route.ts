import { NextRequest, NextResponse } from "next/server";
import { listingCostNgn } from "@/lib/bulk-pricing";
import { deliveryColumns, formatForListing } from "@/lib/log-fields";
import { learnLogFormatLater } from "@/lib/log-format-ai";
import { alertApiOrder } from "@/lib/api-order-alert";
import { db } from "@/db/drizzle";
import {
  listing,
  supplier,
  order,
  supplierOrder,
  accountDelivery,
  user,
} from "@/db/schema";
import { eq } from "drizzle-orm";
import {
  authenticateApiRequest,
  getApiMarkupPercent,
  applyApiMarkup,
  ApiErrors,
} from "@/lib/api-auth";
import { formatAmount, getUSDtoNGNRate } from "@/lib/currency";
import {
  getOrCreateWallet,
  debitWallet,
  creditWallet,
  logTransaction,
} from "@/lib/wallet";
import { purchaseFromSupplier } from "@/lib/suppliers/adapter";
import { publicSupplierError } from "@/lib/supplier-codename";
import {
  alertSupplierInsufficientBalance,
  isInsufficientBalanceError,
} from "@/lib/suppliers/balance-alert";
import { isOutOfStockError, isProductGoneError } from "@/lib/suppliers/errors";
import { hideGoneListing } from "@/lib/suppliers/gone";
import { setListingStock, supplierStockShortfall } from "@/lib/suppliers/stock";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function err502(message: string) {
  return new NextResponse(JSON.stringify({ error: message }), {
    status: 502,
    headers: { "Content-Type": "application/json" },
  });
}

// POST /api/v1/logs/:slug/buy — buy an auto-fulfilled log via the API.
// Body: { "quantity": number }  (defaults to 1)
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const auth = await authenticateApiRequest(req);
  if (!auth) return ApiErrors.unauthorized();

  const { slug } = await params;
  let body: { quantity?: number } = {};
  try {
    body = await req.json();
  } catch {
    /* quantity optional */
  }
  const quantity = Math.max(1, Math.min(1000, Number(body.quantity) || 1));

  const [list] = await db
    .select({
      id: listing.id,
      externalProductId: listing.externalProductId,
      supplierId: listing.supplierId,
      title: listing.title,
      supplierPrice: listing.supplierPrice,
      stock: listing.stock,
      status: listing.status,
      platform: listing.platform,
      metadata: listing.metadata,
      description: listing.description,
    })
    .from(listing)
    .where(eq(listing.slug, slug))
    .limit(1);

  // AccsZone logs are website-only: invisible to the API.
  if (!list || (list.metadata as { source?: string } | null)?.source === "accszone") return ApiErrors.notFound("Log not found");

  const isManual = !!(list.metadata && (list.metadata as any).manual === true);
  if (isManual) {
    return ApiErrors.badRequest(
      "This log requires manual delivery and cannot be bought via the API.",
    );
  }
  if (list.status !== "active") return ApiErrors.badRequest("This log is no longer available.");
  if (list.stock < quantity) return ApiErrors.badRequest("Insufficient stock");

  const [sup] = await db
    .select()
    .from(supplier)
    .where(eq(supplier.id, list.supplierId))
    .limit(1);
  if (!sup?.apiUrl || !sup?.apiKey || sup.apiUrl.startsWith("manual")) {
    return ApiErrors.badRequest(
      "This log isn't available for automated delivery.",
    );
  }

  // Our stock can be up to a sync behind: ask the supplier before charging.
  const shortfall = await supplierStockShortfall(
    { baseUrl: sup.apiUrl, apiKey: sup.apiKey },
    list,
    quantity,
  );
  if (shortfall) return ApiErrors.badRequest(shortfall);

  const [apiMarkup, rate] = await Promise.all([
    getApiMarkupPercent("logs"),
    getUSDtoNGNRate(),
  ]);
  const unitPriceNgn = Math.round(applyApiMarkup(listingCostNgn(list, rate), apiMarkup));
  const totalAmount = (unitPriceNgn * quantity).toFixed(2);

  const walletRow = await getOrCreateWallet(auth.userId, "NGN");
  if (parseFloat(walletRow.balance) + 0.01 < parseFloat(totalAmount)) {
    return ApiErrors.badRequest(
      `Insufficient balance (NGN ${formatAmount(walletRow.balance)} < NGN ${formatAmount(totalAmount)}). Fund your wallet first.`,
    );
  }

  try {
    await debitWallet(walletRow.id, totalAmount, "NGN");
  } catch {
    return ApiErrors.badRequest("Failed to debit wallet. Try again.");
  }

  const orderId = crypto.randomUUID();
  await db.insert(order).values({
    id: orderId,
    userId: auth.userId,
    listingId: list.id,
    status: "processing",
    amount: totalAmount,
    currency: "NGN",
    quantity,
    walletId: walletRow.id,
    apiKeyId: auth.keyId,
    appliedMarkupPercent: String(apiMarkup),
    metadata: { via: "api" },
  });

  try {
    const result = await purchaseFromSupplier(
      { baseUrl: sup.apiUrl, apiKey: sup.apiKey },
      list.externalProductId,
      quantity,
    );
    if (result.status !== "success" || !result.trans_id) {
      throw new Error(result.msg ?? "Supplier rejected the order");
    }

    const credentials = result.data ?? [];
    const logFormat = formatForListing(list.metadata, list.description);
    const cols = deliveryColumns(credentials, logFormat);
    learnLogFormatLater(list.id, credentials);

    await db.insert(supplierOrder).values({
      id: crypto.randomUUID(),
      orderId,
      supplierId: sup.id,
      externalId: result.trans_id,
      status: "completed",
      responsePayload: result as any,
    });
    await db.insert(accountDelivery).values({
      id: crypto.randomUUID(),
      orderId,
      platform: list.platform,
      ...cols,
      deliveryStatus: "delivered",
      deliveredAt: new Date(),
      notes: credentials.join("\n"),
    });
    await logTransaction({
      walletId: walletRow.id,
      type: "order_payment",
      amount: `-${totalAmount}`,
      currency: "NGN",
      status: "completed",
      orderId,
      externalReference: result.trans_id,
      metadata: { via: "api", listingSlug: slug },
    });
    await db
      .update(listing)
      .set({ stock: list.stock - quantity, updatedAt: new Date() })
      .where(eq(listing.id, list.id));
    await db
      .update(order)
      .set({ status: "completed", updatedAt: new Date() })
      .where(eq(order.id, orderId));

    // Email the credentials as a backup copy (non-critical).
    try {
      const [usr] = await db
        .select()
        .from(user)
        .where(eq(user.id, auth.userId))
        .limit(1);
      if (usr?.email) {
        const { sendOrderDeliveryEmail } = await import("@/lib/email");
        await sendOrderDeliveryEmail({
          to: usr.email,
          orderId,
          platform: list.platform,
          details: { notes: credentials.join("\n") },
          format: logFormat,
        });
      }
    } catch {
      /* non-critical */
    }

    await alertApiOrder({
      userId: auth.userId,
      keyId: auth.keyId,
      kind: "log",
      product: list.title ?? slug,
      quantity,
      amountNgn: totalAmount,
      status: "completed",
      orderId,
    });

    return NextResponse.json({
      data: {
        order_id: orderId,
        // The supplier's transaction id (no supplier name): quote it to support to trace an order.
        transaction_id: result.trans_id,
        status: "completed",
        charge: totalAmount,
        currency: "NGN",
        quantity,
        credentials,
      },
    });
  } catch (e) {
    // API buyers can't wait on manual review — refund and fail cleanly.
    const msg = e instanceof Error ? e.message : "Supplier failed";
    try {
      await creditWallet(walletRow.id, totalAmount, "NGN");
      await logTransaction({
        walletId: walletRow.id,
        type: "refund",
        amount: totalAmount,
        currency: "NGN",
        status: "completed",
        metadata: { reason: "api_log_purchase_failed", orderId },
      });
      // Record WHY the supplier rejected it. Previously the message was only
      // sent back in this response and then lost, so a run of failures left
      // nothing to diagnose from (balance exhausted vs. out of stock, etc.).
      await db.insert(supplierOrder).values({
        id: crypto.randomUUID(),
        orderId,
        supplierId: sup.id,
        status: "failed",
        errorMessage: msg,
      });
      await db
        .update(order)
        .set({
          status: "failed",
          metadata: { via: "api", error: msg },
          updatedAt: new Date(),
        })
        .where(eq(order.id, orderId));
    } catch {
      /* best effort */
    }
    if (isProductGoneError(msg)) await hideGoneListing(list.id);
    // Sold out at the supplier: show it as out of stock until the next sync.
    else if (isOutOfStockError(msg)) await setListingStock(list.id, 0);
    // The supplier saying "insufficient balance" means EVERY order will now
    // fail until the admin tops up — tell them immediately (rate-limited).
    if (isInsufficientBalanceError(msg)) {
      await alertSupplierInsufficientBalance({
        supplierId: sup.id,
        supplierName: sup.name,
        detail: msg,
      });
    }
    // The raw supplier message can name the supplier; resellers get plain wording.
    return err502(`Order failed and your wallet was refunded. ${publicSupplierError(msg)}`);
  }
}
