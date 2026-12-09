"use client";

import { plainError } from "@/lib/plain-error";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HugeiconsIcon } from "@hugeicons/react";
import { Loading03Icon } from "@hugeicons/core-free-icons";
import { toast } from "sonner";
import { useCurrency } from "@/components/currency-provider";
import { formatMoney } from "@/lib/currency";
import { cn } from "@/lib/utils";
import type { ManualFunding } from "@/lib/manual-funding";

type PaymentProvider = "korapay" | "flutterwave" | "nowpayments" | "webmoney" | "manual";

/** Gateways that only show once their keys are set on the server. */
export type OptionalMethods = { nowpayments: boolean; webmoney: boolean };

const KORAPAY_SCRIPT_URL =
  "https://korablobstorage.blob.core.windows.net/modal-bucket/korapay-collections.min.js";
const FLUTTERWAVE_SCRIPT_URL = "https://checkout.flutterwave.com/v3.js";

declare global {
  interface Window {
    Korapay?: {
      initialize: (config: {
        key: string;
        reference: string;
        amount: number;
        currency?: string;
        customer: { name: string; email: string };
        notification_url?: string;
        onSuccess?: (data: { amount: string; reference: string; status: string }) => void;
        onFailed?: (data: unknown) => void;
        onClose?: () => void;
      }) => void;
    };
    FlutterwaveCheckout?: (config: {
      public_key: string;
      tx_ref: string;
      amount: number;
      currency: string;
      payment_options?: string;
      customer: { email: string; name: string };
      customizations?: { title: string; description: string };
      callback: (data: { status: string; transaction_id: number; tx_ref: string; flw_ref: string }) => void;
      onclose: () => void;
    }) => void;
  }
}

const PAYMENT_OPTIONS: { value: PaymentProvider; label: string }[] = [
  { value: "korapay", label: "Card & Bank Transfer (Korapay)" },
  { value: "flutterwave", label: "Card & Bank Transfer (Flutterwave)" },
  { value: "nowpayments", label: "Crypto (NOWPayments)" },
  { value: "webmoney", label: "WebMoney Keeper" },
  { value: "manual", label: "Manual Bank Transfer" },
];

const METHOD_COPY: Record<PaymentProvider, [string, string]> = {
  korapay: ["Korapay", "Card, bank transfer or USSD · NGN"],
  flutterwave: ["Flutterwave", "Card or bank transfer · NGN"],
  nowpayments: ["Crypto", "USDT, BTC, ETH, LTC and more · NOWPayments"],
  webmoney: ["WebMoney", "WebMoney Keeper · paid in WMZ"],
  manual: ["Manual transfer", "Pay into our account, send the receipt"],
};

/** Smallest top-up per method (crypto coins have minimums of a few dollars). */
const MIN_NGN: Partial<Record<PaymentProvider, number>> = { nowpayments: 5000 };

export function DepositForm({ manualFunding, optional = { nowpayments: false, webmoney: false } }: { manualFunding: ManualFunding; optional?: OptionalMethods }) {
  const options = PAYMENT_OPTIONS.filter((o) => (o.value === "nowpayments" || o.value === "webmoney" ? optional[o.value] : true));
  const router = useRouter();
  const { currency, convert } = useCurrency();
  const [amount, setAmount] = useState("");
  const [provider, setProvider] = useState<PaymentProvider>("korapay");
  const [loading, setLoading] = useState(false);

  // Naira providers settle in NGN; show the equivalent in the visitor's
  // currency so international customers know what they're paying.
  const enteredNgn = parseFloat(amount);
  const showEquivalent =
    (provider === "korapay" || provider === "flutterwave") &&
    currency !== "NGN" &&
    Number.isFinite(enteredNgn) &&
    enteredNgn > 0;

  useEffect(() => {
    if (provider === "korapay") {
      if (document.querySelector(`script[src="${KORAPAY_SCRIPT_URL}"]`)) return;
      const script = document.createElement("script");
      script.src = KORAPAY_SCRIPT_URL;
      script.async = true;
      document.body.appendChild(script);
    }
    if (provider === "flutterwave") {
      if (document.querySelector(`script[src="${FLUTTERWAVE_SCRIPT_URL}"]`)) return;
      const script = document.createElement("script");
      script.src = FLUTTERWAVE_SCRIPT_URL;
      script.async = true;
      document.body.appendChild(script);
    }
  }, [provider]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const num = parseFloat(amount);
    const min = MIN_NGN[provider] ?? 500;
    if (!Number.isFinite(num) || num < min) {
      toast.error(`The minimum deposit is ₦${min.toLocaleString()}.`);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/wallet/deposit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: num,
          currency: "NGN",
          provider,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(plainError(data.error, "We couldn't start your payment. Please try again."));
        return;
      }

      // Hosted checkout pages: the gateway's webhook credits the wallet once paid.
      if (data.provider === "nowpayments" && data.redirectUrl) {
        toast.success("Taking you to the payment page…");
        window.location.href = data.redirectUrl;
        return;
      }
      // WebMoney takes a posted form, not a link.
      if (data.provider === "webmoney" && data.form) {
        toast.success("Taking you to WebMoney…");
        const f = document.createElement("form");
        f.method = "POST";
        f.action = data.form.action;
        f.acceptCharset = "utf-8";
        for (const [name, value] of Object.entries(data.form.fields as Record<string, string>)) {
          const input = document.createElement("input");
          input.type = "hidden";
          input.name = name;
          input.value = value;
          f.appendChild(input);
        }
        document.body.appendChild(f);
        f.submit();
        return;
      }

      if (data.provider === "korapay") {
        if (!window.Korapay) {
          toast.error("The payment window is still loading. Wait a second and try again.");
          return;
        }
        window.Korapay.initialize({
          key: data.publicKey,
          reference: data.orderNumber,
          amount: data.amount,
          currency: "NGN",
          customer: data.customer,
          notification_url: data.notificationUrl,
          onSuccess: () => {
            toast.success("Payment successful. Adding it to your wallet…");
            setTimeout(() => {
              router.refresh();
              router.push("/wallet/deposit/success");
            }, 3000);
          },
          onFailed: () => {
            toast.error("Your payment didn't go through. You haven't been charged — please try again.");
            setLoading(false);
          },
          onClose: () => {
            router.refresh();
            setLoading(false);
          },
        });
        return;
      }

      if (data.provider === "flutterwave") {
        if (!window.FlutterwaveCheckout) {
          toast.error("The payment window is still loading. Wait a second and try again.");
          setLoading(false);
          return;
        }
        window.FlutterwaveCheckout({
          public_key: data.publicKey,
          tx_ref: data.orderNumber,
          amount: data.amount,
          currency: "NGN",
          payment_options: "card,banktransfer,ussd",
          customer: data.customer,
          customizations: {
            title: "Rogue Socials",
            description: "Wallet deposit",
          },
          callback: async (response) => {
            if (response.status === "successful") {
              toast.success("Payment received. Adding it to your wallet…");
              try {
                const verifyRes = await fetch("/api/wallet/deposit/flutterwave-verify", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    transaction_id: response.transaction_id,
                    tx_ref: response.tx_ref,
                  }),
                });
                const verifyData = await verifyRes.json();
                if (verifyRes.ok) {
                  toast.success("Done! The money is in your wallet.");
                  router.refresh();
                  router.push("/wallet/deposit/success");
                } else {
                  toast.error(plainError(verifyData.error, "We got your payment but couldn't add it to your wallet yet. Contact support and we'll sort it out."));
                  setLoading(false);
                }
              } catch {
                toast.error("We got your payment but couldn't confirm it yet. If your balance doesn't update in a few minutes, contact support.");
                setLoading(false);
              }
            } else {
              toast.error("The payment wasn't finished. Please try again.");
              setLoading(false);
            }
          },
          onclose: () => {
            setLoading(false);
          },
        });
        return;
      }

      toast.error("We couldn't start your payment. Please try again.");
    } catch {
      toast.error("We couldn't start your payment. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const presets = [2000, 5000, 10000, 25000];

  return (
    <form onSubmit={handleSubmit} className="surface flex flex-col gap-5 rounded-3xl p-5 sm:p-6">
      <span className="text-sm font-medium">Payment method</span>
      <div role="radiogroup" aria-label="Payment method" className="grid gap-2 sm:grid-cols-2">
        {options.map((opt) => {
          const on = provider === opt.value;
          const [name, detail] = METHOD_COPY[opt.value];
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setProvider(opt.value)}
              className={cn(
                "relative flex w-full items-center gap-3 rounded-2xl px-4 py-3.5 text-left transition-all duration-200 active:scale-[0.99]",
                on
                  ? "ring-rogue bg-[linear-gradient(140deg,rgb(255_90_31/0.14),rgb(255_211_26/0.04))]"
                  : "bg-white/[0.03] hover:bg-white/[0.055]"
              )}
            >
              <span
                className={cn(
                  "flex size-[18px] shrink-0 items-center justify-center rounded-full transition-all duration-200",
                  on ? "bg-rogue-gradient" : "shadow-[inset_0_0_0_1.5px_rgb(255_255_255/0.2)]"
                )}
              >
                <span className={cn("size-1.5 rounded-full bg-white transition-transform duration-200", on ? "scale-100" : "scale-0")} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[0.8125rem] font-medium">{name}</span>
                <span className="block text-xs text-muted-foreground">{detail}</span>
              </span>
            </button>
          );
        })}
      </div>

      {provider === "manual" ? (
        <div className="flex flex-col">
          <dl className="grid gap-2 sm:grid-cols-3">
            {[
              ["Account name", manualFunding.accountName],
              ["Account number", manualFunding.accountNumber],
              ["Bank", manualFunding.bank],
            ].map(([term, value]) => (
              <div key={term} className="rounded-2xl bg-white/[0.03] px-4 py-3.5">
                <dt className="text-xs text-muted-foreground">{term}</dt>
                <dd
                  className={cn(
                    "mt-1.5 text-xs font-medium",
                    term === "Account number" && "font-mono text-sm tracking-wider"
                  )}
                >
                  {value}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 rounded-2xl bg-amber-400/10 px-4 py-3 text-[0.8125rem] leading-relaxed text-amber-200">
            A ₦50 charge applies to every manual deposit. It&apos;s taken from the amount
            you send, e.g. send ₦1,050 to get ₦1,000.
          </p>
          <p className="py-4 text-[0.8125rem] leading-relaxed text-muted-foreground">
            Pay the exact amount to the account above. Then tap the button
            below to send your payment receipt to us on Telegram — we&apos;ll
            credit your wallet manually.
          </p>
          <div>
            <Button asChild size="lg" className="w-full">
              <a
                href={manualFunding.proofUrl}
                target="_blank"
                rel="noopener noreferrer">
                I have paid — send receipt
              </a>
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col">
          <div className="flex flex-col gap-3">
            <label htmlFor="amount" className="text-sm font-medium">
              Amount (NGN)
            </label>
            <div className="relative">
              <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-lg text-muted-foreground">
                ₦
              </span>
              <Input
                id="amount"
                type="number"
                min={MIN_NGN[provider] ?? 500}
                max={10000000}
                step={1}
                placeholder="1000"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                disabled={loading}
                className="h-14 rounded-2xl pl-9 text-2xl font-semibold tracking-[-0.03em] tabular-nums md:text-2xl"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              {presets.map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setAmount(String(v))}
                  className={cn(
                    "h-8 rounded-full px-3.5 text-[0.8125rem] tabular-nums transition-all duration-200 active:scale-95",
                    amount === String(v)
                      ? "bg-[#ff7a1a]/15 text-[#ffc08f] shadow-[inset_0_0_0_1px_rgb(255_140_60/0.4)]"
                      : "bg-white/[0.04] text-muted-foreground hover:bg-white/[0.07] hover:text-foreground"
                  )}
                >
                  {`₦${v.toLocaleString()}`}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              {provider === "nowpayments"
                ? `Pay the dollar equivalent in crypto · from ₦${(MIN_NGN.nowpayments ?? 0).toLocaleString()}`
                : provider === "webmoney"
                  ? "You pay the dollar equivalent (WMZ) from WebMoney Keeper"
                  : "Pay with card or bank transfer (Naira)"}
              {showEquivalent && (
                <> · ≈ {formatMoney(convert(enteredNgn), currency)} at today&apos;s rate</>
              )}
            </p>
          </div>
          <div className="pt-2">
            <Button type="submit" disabled={loading} size="lg" className="w-full">
              {loading ? (
                <>
                  <HugeiconsIcon icon={Loading03Icon} size={16} className="size-4 animate-spin" />
                  Creating payment…
                </>
              ) : (
                "Continue to payment"
              )}
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}
