import { NextResponse } from "next/server";
import { deliveryColumns, formatForListing } from "@/lib/log-fields";
import { learnLogFormatLater } from "@/lib/log-format-ai";
import { getBulkPricing, listingCostNgn, unitPriceForQuantity } from "@/lib/bulk-pricing";
import { claimManualLogItems } from "@/lib/manual-logs";
import { db } from "@/db/drizzle";
import {
  listing,
  supplier,
  order,
  wallet,
  supplierOrder,
  accountDelivery,
  transaction,
  user,
} from "@/db/schema";
import { eq } from "drizzle-orm";
import {
  getOrCreateWallet,
  debitWallet,
  creditWallet,
  logTransaction,
} from "@/lib/wallet";
import { getUSDtoNGNRate } from "@/lib/currency";
import { getMarketplacePricing } from "@/lib/pricing";
import { getLogProfits, priceListingNgn } from "@/lib/log-profit";
import { purchaseFromSupplier } from "@/lib/suppliers/adapter";
import {
  alertSupplierInsufficientBalance,
  isInsufficientBalanceError,
} from "@/lib/suppliers/balance-alert";
import { isOutOfStockError, isProductGoneError } from "@/lib/suppliers/errors";
import { hideGoneListing } from "@/lib/suppliers/gone";
import { setListingStock, supplierStockShortfall } from "@/lib/suppliers/stock";

export type PurchaseBody = { listingSlug: string; quantity: number; coupon?: string };

/**
 * Buys a marketplace log for a user: charges the wallet, fulfils from manual
 * stock or the supplier, refunds on failure. Shared by the website purchase
 * route and the Telegram bot. Returns the HTTP response to send.
 */
export async function purchaseListing(userId: string, body: PurchaseBody): Promise<NextResponse> {
  const quantity = Math.max(1, Math.min(1000, body.quantity ?? 1));

  const [list] = await db
    .select({
      id: listing.id,
      externalProductId: listing.externalProductId,
      supplierId: listing.supplierId,
      title: listing.title,
      price: listing.price,
      supplierPrice: listing.supplierPrice,
      stock: listing.stock,
      status: listing.status,
      platform: listing.platform,
      metadata: listing.metadata,
      description: listing.description,
    })
    .from(listing)
    .where(eq(listing.slug, body.listingSlug))
    .limit(1);

  if (!list) {
    return NextResponse.json({ error: "Listing not found" }, { status: 404 });
  }
  // How this listing's logs are laid out, so deliveries show labelled fields.
  const logFormat = formatForListing(list.metadata, list.description);

  // A hidden log can still be reached from an open page or an old link.
  if (list.status !== "active") {
    return NextResponse.json(
      { error: "This log is no longer available." },
      { status: 400 }
    );
  }

  if (list.stock < quantity) {
    return NextResponse.json(
      { error: "Insufficient stock" },
      { status: 400 }
    );
  }

  const isManual =
    !!(list.metadata && (list.metadata as any).manual === true);

  let sup: (typeof supplier)["$inferSelect"] | undefined;
  if (!isManual) {
    [sup] = await db
      .select()
      .from(supplier)
      .where(eq(supplier.id, list.supplierId))
      .limit(1);

    if (!sup?.apiUrl || !sup?.apiKey) {
      return NextResponse.json(
        { error: "Supplier not configured" },
        { status: 500 }
      );
    }

    // Our stock can be up to a sync behind: ask the supplier before charging.
    const shortfall = await supplierStockShortfall(
      { baseUrl: sup.apiUrl, apiKey: sup.apiKey },
      list,
      quantity
    );
    if (shortfall) {
      return NextResponse.json({ error: shortfall }, { status: 400 });
    }
  }

  const [pricing, rate, profits] = await Promise.all([
    getMarketplacePricing(),
    getUSDtoNGNRate(),
    getLogProfits(),
  ]);

  // Charge exactly the price customers see (same rule as the store).
  // Buying the bulk quantity or more makes every piece cheaper (Settings → Bulk pricing).
  // Never below what the log costs us (see lib/bulk-pricing.ts).
  const unitPriceNgn = unitPriceForQuantity(priceListingNgn(list, rate, pricing, profits), listingCostNgn(list, rate), quantity, await getBulkPricing());
  const totalAmount = (unitPriceNgn * quantity).toFixed(2);

  const walletRow = await getOrCreateWallet(userId, "NGN");

  const balance = parseFloat(walletRow.balance);

  if (balance < parseFloat(totalAmount)) {
    return NextResponse.json(
      { error: "Insufficient wallet balance. Fund your wallet first." },
      { status: 400 }
    );
  }

  const orderId = crypto.randomUUID();

  // 1. Debit wallet
  try {
    await debitWallet(walletRow.id, totalAmount, "NGN");
  } catch (e) {
    return NextResponse.json(
      { error: "Failed to debit wallet. Try again." },
      { status: 400 }
    );
  }

  // 2. Initial order record
  await db.insert(order).values({
    id: orderId,
    userId: userId,
    listingId: list.id,
    status: isManual ? "manual_review" : "processing",
    amount: totalAmount,
    currency: "NGN",
    quantity,
    walletId: walletRow.id,
    metadata: {
      coupon: body.coupon,
      ...(isManual ? { manual: true } : {}),
    },
  });

  // Manual listing with uploaded logs: deliver instantly from the pool.
  // Anything short of a full claim falls through to the admin-fulfilled path.
  if (isManual) {
    let claimed: string[] = [];
    try {
      claimed = await claimManualLogItems(list.id, quantity, orderId);
    } catch (err) {
      console.error("[Purchase] manual log claim failed", err);
    }

    if (claimed.length === quantity) {
      const deliveryData = claimed.join("\n");
      const cols = deliveryColumns(claimed, logFormat);
      learnLogFormatLater(list.id, claimed);
      await db.insert(accountDelivery).values({
        id: crypto.randomUUID(),
        orderId,
        platform: list.platform,
        ...cols,
        deliveryStatus: "delivered",
        deliveredAt: new Date(),
        notes: deliveryData,
      });
      await db.insert(transaction).values({
        id: crypto.randomUUID(),
        walletId: walletRow.id,
        type: "order_payment",
        amount: `-${totalAmount}`,
        currency: "NGN",
        status: "completed",
        orderId,
      });
      await db
        .update(order)
        .set({ status: "completed", updatedAt: new Date() })
        .where(eq(order.id, orderId));

      // Same emails as a supplier delivery: credentials to the buyer, a note to admin.
      try {
        const [usr] = await db.select().from(user).where(eq(user.id, userId)).limit(1);
        if (usr?.email) {
          const { sendOrderDeliveryEmail, sendAdminOrderNotification } = await import("@/lib/email");
          await Promise.allSettled([
            sendOrderDeliveryEmail({
              to: usr.email,
              orderId,
              platform: list.platform,
              details: { notes: deliveryData },
              format: logFormat,
            }),
            sendAdminOrderNotification({
              orderId,
              orderType: "marketplace",
              userEmail: usr.email,
              userName: usr.name,
              amount: totalAmount,
              currency: "NGN",
              platform: list.platform,
              product: list.title,
              quantity,
              status: "completed — delivered from uploaded logs",
            }),
          ]);
        }
      } catch {
        // non-critical
      }

      return NextResponse.json({
        orderId,
        status: "completed",
        message: "Purchase successful! Credentials delivered — check your orders.",
      });
    }
  }

  // If this is a manual listing without enough uploaded logs, we stop here and
  // let admin fulfill.
  if (isManual) {
    await db.insert(accountDelivery).values({
      id: crypto.randomUUID(),
      orderId,
      platform: list.platform,
      deliveryStatus: "pending",
      notes: "Manual listing purchase — awaiting admin delivery.",
    });

    await db.insert(transaction).values({
      id: crypto.randomUUID(),
      walletId: walletRow.id,
      type: "order_payment",
      amount: `-${totalAmount}`,
      currency: "NGN",
      status: "completed",
      orderId,
    });

    try {
      const [usr] = await db
        .select()
        .from(user)
        .where(eq(user.id, userId))
        .limit(1);
      if (usr?.email) {
        const { sendAdminOrderNotification } = await import("@/lib/email");
        await sendAdminOrderNotification({
          orderId,
          orderType: "marketplace",
          userEmail: usr.email,
          userName: usr.name,
          amount: totalAmount,
          currency: "NGN",
          platform: list.platform,
          product: list.title,
          quantity,
          status: "manual_review — manual listing",
          // Paid, but the admin has to hand over the logs.
          needsDelivery: true,
        });
      }
    } catch {
      // non-critical
    }

    return NextResponse.json({
      orderId,
      status: "manual_review",
      message:
        "Order placed successfully. Admin will deliver the credentials shortly.",
    });
  }

  // 3. Talk to Supplier for non-manual listings
  try {
    if (!sup) {
      throw new Error("Supplier not configured");
    }

    console.log(`[PurchaseAPI] Calling supplier:`, {
      orderId,
      supplierId: sup.id,
      supplierName: sup.name,
      baseUrl: sup.apiUrl,
      productId: list.externalProductId,
      quantity,
    });

    const purchaseResult = await purchaseFromSupplier(
      { baseUrl: sup.apiUrl, apiKey: sup.apiKey },
      list.externalProductId,
      quantity,
      body.coupon
    );

    console.log(`[PurchaseAPI] Supplier response for order ${orderId}:`, JSON.stringify(purchaseResult));

    if (purchaseResult.status !== "success" || !purchaseResult.trans_id) {
      throw new Error(purchaseResult.msg ?? `Supplier returned: ${JSON.stringify(purchaseResult)}`);
    }

    // Success flow
    await db.insert(supplierOrder).values({
      id: crypto.randomUUID(),
      orderId,
      supplierId: sup.id,
      externalId: purchaseResult.trans_id,
      status: "completed",
      responsePayload: purchaseResult as any,
    });

    const credentials = purchaseResult.data ?? [];
    const deliveryData = credentials.join("\n");
    const cols = deliveryColumns(credentials, logFormat);
    learnLogFormatLater(list.id, credentials);

    await db.insert(accountDelivery).values({
      id: crypto.randomUUID(),
      orderId,
      platform: list.platform,
      ...cols,
      deliveryStatus: "delivered",
      deliveredAt: new Date(),
      notes: deliveryData,
    });

    await db.insert(transaction).values({
      id: crypto.randomUUID(),
      walletId: walletRow.id,
      type: "order_payment",
      amount: `-${totalAmount}`,
      currency: "NGN",
      status: "completed",
      orderId,
      externalReference: purchaseResult.trans_id,
    });

    await db.update(listing).set({
      stock: list.stock - quantity,
      updatedAt: new Date(),
    }).where(eq(listing.id, list.id));

    await db.update(order).set({ status: "completed", updatedAt: new Date() }).where(eq(order.id, orderId));

    // Email Delivery + Admin Notification
    const [usr] = await db.select().from(user).where(eq(user.id, userId)).limit(1);
    if (usr?.email) {
      try {
        const { sendOrderDeliveryEmail, sendAdminOrderNotification } = await import("@/lib/email");
        await Promise.allSettled([
          sendOrderDeliveryEmail({
            to: usr.email,
            orderId,
            platform: list.platform,
            details: { notes: deliveryData },
            format: logFormat,
          }),
          sendAdminOrderNotification({
            orderId,
            orderType: "marketplace",
            userEmail: usr.email,
            userName: usr.name,
            amount: totalAmount,
            currency: "NGN",
            platform: list.platform,
            product: list.title,
            quantity,
            status: "completed",
          }),
        ]);
      } catch (ee) {
        console.error("Email delivery failed:", ee);
      }
    }

    return NextResponse.json({
      orderId,
      message: "Purchase successful! Your credentials have been emailed.",
      status: "completed",
      credentials: credentials,
    });

  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(`[PurchaseAPI] Supplier failure for order ${orderId}:`, errMsg);
    // Supplier balance exhausted => every order fails until topped up. Alert now.
    if (sup && isInsufficientBalanceError(errMsg)) {
      await alertSupplierInsufficientBalance({
        supplierId: sup.id,
        supplierName: sup.name,
        detail: errMsg,
      });
    }

    // Automatic delivery failed, so refund and close the order out. This
    // mirrors the public API path (app/api/v1/logs/[slug]/buy) so a customer is
    // never left charged for something we could not deliver.
    //
    // Deliberately NOT manual_review on success: that status keeps a "Fulfil"
    // action in the admin panel, and fulfilling an order we have already
    // refunded would hand out the account for free. Listings that are genuinely
    // manual-delivery take the isManual branch far above and are unaffected.
    let refunded = false;
    try {
      await creditWallet(walletRow.id, totalAmount, "NGN");
      await logTransaction({
        walletId: walletRow.id,
        type: "refund",
        amount: totalAmount,
        currency: "NGN",
        status: "completed",
        orderId,
        metadata: { reason: "marketplace_purchase_failed", error: errMsg },
      });
      refunded = true;
    } catch (refundErr) {
      // The debit stood but the credit did not — a human has to settle this.
      console.error(
        `[PurchaseAPI] REFUND FAILED for order ${orderId}:`,
        refundErr
      );
    }

    // Stop the next customer hitting the same wall.
    if (isProductGoneError(errMsg)) await hideGoneListing(list.id);
    else if (isOutOfStockError(errMsg)) await setListingStock(list.id, 0);

    await db
      .update(order)
      .set({
        status: refunded ? "failed" : "manual_review",
        updatedAt: new Date(),
        metadata: {
          ...(body.coupon ? { coupon: body.coupon } : {}),
          error: errMsg,
          refunded,
          ...(refunded ? {} : { pending_fulfillment: true }),
        },
      })
      .where(eq(order.id, orderId));

    // Only queue a delivery record when the refund failed: that is the one case
    // still needing a human. A refunded order has nothing left to deliver, and
    // the admin fulfil route creates this row on demand anyway.
    if (!refunded) {
      await db.insert(accountDelivery).values({
        id: crypto.randomUUID(),
        orderId,
        platform: list.platform,
        deliveryStatus: "pending",
        notes: `Automatic fulfillment failed: ${errMsg} — REFUND ALSO FAILED, customer is still charged.`,
      });
    }

    // Admin chat is for successful orders: a failed order that was refunded
    // needs nothing from anyone, so it isn't announced. Only a failed refund
    // (customer charged, nothing delivered) is, because someone must act.
    if (!refunded) {
      try {
        const [usr] = await db.select().from(user).where(eq(user.id, userId)).limit(1);
        const { sendAdminActionNeeded } = await import("@/lib/email");
        await sendAdminActionNeeded(
          "refund failed",
          `${usr?.email ?? userId} was charged ₦${totalAmount} for ${quantity} × ${list.title} but got nothing. Deliver or refund it on Ozymandias → Orders.`,
        );
      } catch { /* non-critical */ }
    }

    return NextResponse.json(
      {
        error: refunded
          ? "We couldn't deliver this log, so your money has been put back in your wallet."
          : "We couldn't deliver this log automatically. Our team has been told and will send it to you soon.",
        orderId,
        status: refunded ? "failed" : "manual_review",
        refunded,
      },
      { status: 502 }
    );
  }
}
