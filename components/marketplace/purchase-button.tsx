"use client";

import { plainError } from "@/lib/plain-error";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HugeiconsIcon } from "@hugeicons/react";
import { Loading03Icon } from "@hugeicons/core-free-icons";
import { toast } from "sonner";
import { useCurrency } from "@/components/currency-provider";
import { getCurrencyMeta } from "@/lib/currency";
import { useBulkPricing } from "@/components/marketplace/bulk-price";

interface PurchaseButtonProps {
  slug: string;
  price: string;
  currency: string;
  stock: number;
  title: string;
  userBalance: string;
  /** ₦ per piece at the bulk quantity, from the server; null when this log has no bulk price. */
  bulkPrice?: number | null;
}

export function PurchaseButton({
  slug,
  price,
  currency,
  stock,
  title,
  userBalance,
  bulkPrice,
}: PurchaseButtonProps) {
  const router = useRouter();
  const { format, convert, currency: shownIn } = useCurrency();
  // Price per piece with enough decimals that quantity × price matches the total ($0.1733, not $0.17).
  const formatEach = (ngn: number) => {
    const { symbol, locale } = getCurrencyMeta(shownIn);
    return shownIn === "NGN" ? format(ngn) : `${symbol}${convert(ngn).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
  };
  const [open, setOpen] = useState(false);
  const [quantity, setQuantity] = useState(1);
  // What's typed in the box, so it can be cleared to type e.g. 500.
  const [typed, setTyped] = useState("1");
  const [loading, setLoading] = useState(false);

  const balance = parseFloat(userBalance);
  const bulk = useBulkPricing();
  const unit = parseFloat(price);
  const hasBulk = !!bulk && bulkPrice != null && bulkPrice < unit;
  const isBulk = hasBulk && quantity >= bulk.minQty;
  // Same rule as checkout: the bulk price once the quantity qualifies.
  const total = (isBulk ? bulkPrice! : unit) * quantity;
  const outOfStock = stock < 1;

  async function handlePurchase() {
    if (stock < quantity) return;
    setLoading(true);
    try {
      const res = await fetch("/api/marketplace/purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ listingSlug: slug, quantity }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(plainError(data.error, "That purchase didn't go through. Please try again."));
        return;
      }
      if (data.status === "completed") {
        toast.success("Done! Your login details are waiting in Orders.");
      } else {
        toast.info(data.message ?? "Order placed. We're getting it ready — you'll find it in Orders.");
      }
      setOpen(false);
      router.refresh();
      router.push("/orders");
    } catch {
      toast.error("That purchase didn't go through. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <Button
        size="lg"
        className="eyebrow h-11 w-full"
        disabled={outOfStock}
        onClick={() => setOpen(true)}
      >
        {outOfStock ? "Out of stock" : "Buy now"}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm purchase</AlertDialogTitle>
            <AlertDialogDescription>
              You&apos;re about to buy: {title}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <label htmlFor="qty" className="eyebrow text-muted-foreground">
                Quantity
              </label>
              <Input
                id="qty"
                type="number"
                min={1}
                max={stock}
                value={typed}
                onChange={(e) => {
                  const q = Math.max(1, Math.min(stock, parseInt(e.target.value, 10) || 1));
                  setQuantity(q);
                  setTyped(e.target.value === "" ? "" : String(q));
                }}
                onBlur={() => setTyped(String(quantity))}
                className="h-10 tabular-nums"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl bg-white/[0.03] px-4 py-3">
                <p className="eyebrow text-muted-foreground">Estimated total</p>
                {/* Not translated: Google's copy of the text would stop following the quantity. */}
                <p translate="no" className="notranslate mt-2 text-base font-semibold tabular-nums">
                  {format(total)}
                </p>
                {quantity > 1 && (
                  <p translate="no" className="notranslate mt-1 text-xs text-muted-foreground tabular-nums">
                    {quantity.toLocaleString()} × {formatEach(isBulk ? bulkPrice! : unit)}
                  </p>
                )}
                {shownIn !== "NGN" && (
                  <p translate="no" className="notranslate mt-1 text-xs text-muted-foreground tabular-nums">
                    = ₦{Math.round(total).toLocaleString("en-NG")}
                  </p>
                )}
                {isBulk && <p className="mt-1 text-xs text-emerald-400">Bulk price applied · {format(unit - bulkPrice!)} off each</p>}
              </div>
              <div className="rounded-xl bg-white/[0.03] px-4 py-3">
                <p className="eyebrow text-muted-foreground">Your balance</p>
                <p
                  translate="no"
                  className={
                    balance < total
                      ? "notranslate mt-2 text-base font-semibold text-destructive tabular-nums"
                      : "notranslate mt-2 text-base font-semibold tabular-nums"
                  }
                >
                  {format(balance)}
                </p>
              </div>
            </div>
            {hasBulk && !isBulk && stock >= bulk.minQty && (
              <button
                type="button"
                onClick={() => {
                  setQuantity(bulk.minQty);
                  setTyped(String(bulk.minQty));
                }}
                className="rounded-xl bg-emerald-400/10 px-4 py-3 text-left text-xs text-emerald-300 hover:bg-emerald-400/15"
              >
                Buy {bulk.minQty} or more and pay {format(bulkPrice!)} each ({format(unit - bulkPrice!)} off). Tap to buy {bulk.minQty}.
              </button>
            )}
            <p className="subtext text-xs text-muted-foreground">
              Final price is calculated at checkout with the live exchange rate.
            </p>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={loading}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={loading || quantity > stock}
              onClick={(e) => {
                e.preventDefault();
                handlePurchase();
              }}
            >
              {loading ? (
                <>
                  <HugeiconsIcon
                    icon={Loading03Icon}
                    size={16}
                    className="mr-2 size-4 animate-spin"
                  />
                  Processing…
                </>
              ) : (
                "Confirm purchase"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
