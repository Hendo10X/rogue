import { NextResponse } from "next/server";
import { formatAmount, getUSDtoNGNRate } from "@/lib/currency";
import { getAllRateInfo, rateFor, USD_LOG_SUPPLIERS, type SupplierRates } from "@/lib/supplier-rates";
import { getLowBalanceThreshold } from "@/lib/suppliers/balance-alert";

export const dynamic = "force-dynamic";
import { cookies } from "next/headers";
import { db } from "@/db/drizzle";
import { supplier } from "@/db/schema";
import { verifyAdminSession } from "@/lib/admin-auth";
import { getBalance as getBoostingBalance, ACTIVE_SUPPLIER_NAME } from "@/lib/boosting/provider";
import { fetchAccszoneBalance } from "@/lib/suppliers/accszone";
import { fetchProviderBalance, proxyProviderConfigured } from "@/lib/proxies/provider";
import { fetchBalances as fetchOtpBalances } from "@/lib/otp/provider";

async function requireAdmin() {
  const cookieStore = await cookies();
  const token = cookieStore.get("admin_session")?.value;
  if (!token) return null;
  return verifyAdminSession(token);
}


// ShopViaClone runs the same clone script as AcctShop: the reseller balance
// comes from profile.php → data.money. (balance.php does not exist — it 404s,
// which silently showed "N/A" in the admin panel.) Unlike AcctShop,
// ShopViaClone reports plain USD rather than cents — same split as the product
// prices handled in lib/suppliers/sync.ts.
async function getShopViaCloneBalance(): Promise<number | null> {
  const apiKey = process.env.SUPPLIER_SHOPVIACLONE_API_KEY?.trim();
  if (!apiKey) return null;
  try {
    const url = `https://shopviaclone22.com/api/profile.php?api_key=${apiKey}`;
    const res = await fetch(url, { next: { revalidate: 60 } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const balance =
      data?.data?.money ??
      data?.money ??
      data?.balance ??
      data?.data?.balance;
    const num = parseFloat(String(balance));
    return Number.isFinite(num) ? num : null;
  } catch {
    return null;
  }
}

// AcctShop exposes the reseller balance via profile.php → data.money (USD).
async function getAcctShopBalance(): Promise<number | null> {
  const apiKey = process.env.SUPPLIER_ACCTSHOP_API_KEY?.trim();
  if (!apiKey) return null;
  try {
    const url = `https://acctshop.com/api/profile.php?api_key=${apiKey}`;
    const res = await fetch(url, { next: { revalidate: 60 } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    // AcctShop reports money in cents (29.31 = $0.29), so convert to USD.
    const num = parseFloat(String(data?.data?.money ?? data?.money));
    return Number.isFinite(num) ? num / 100 : null;
  } catch {
    return null;
  }
}

/** "₦152,300 · $98.26": Naira first (what you compare against prices), dollars after. */
function ngnLabel(usdAmount: number | null, rate: number): string {
  return usdAmount == null ? "N/A" : `₦${formatAmount(Math.round(usdAmount * rate))} · $${usdAmount.toFixed(2)}`;
}

export async function GET() {
  const admin = await requireAdmin();
  if (!admin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // StoreSM is retired. Removing a supplier that has past orders only switches
  // it off (order history needs it), so once it's off it's hidden everywhere.
  const suppliers = (await db.select().from(supplier).orderBy(supplier.name)).filter(
    (s: { name: string; status: string }) => !(/store\s*-?sm/i.test(s.name) && s.status !== "active"),
  );
  const accszoneKey = suppliers.find((s: { slug: string }) => s.slug === "accszone")?.apiKey;
  const [siteRate, rateInfo, threshold] = await Promise.all([getUSDtoNGNRate(), getAllRateInfo(), getLowBalanceThreshold()]);
  const rates: SupplierRates = Object.fromEntries(
    Object.entries(rateInfo).flatMap(([slug, i]) => (i.effective != null ? [[slug, i.effective]] : [])),
  );
  const usdPriced = new Set<string>(USD_LOG_SUPPLIERS);

  // Fetch balances in parallel
  const [boostingBalance, svcBalance, acctShopBalance, proxyBalance, otpBalances, accszoneBalance] = await Promise.all([
    (async () => {
      if (!process.env.REALLYSIMPLESOCIAL_API_KEY?.trim()) return null;
      try { return await getBoostingBalance(); } catch { return { balance: "N/A", currency: "NGN" }; }
    })(),
    getShopViaCloneBalance(),
    getAcctShopBalance(),
    // undefined = not set up (no row shown); null = set up but unreachable.
    proxyProviderConfigured() ? fetchProviderBalance().catch(() => null) : undefined,
    fetchOtpBalances().catch(() => []),
    accszoneKey ? fetchAccszoneBalance(accszoneKey) : null,
  ]);

  const rows = suppliers.map((s: any) => {
    let num: number | null = null;
    if (s.slug === "shopviaclone") num = svcBalance;
    else if (s.slug === "acctshop") num = acctShopBalance;
    else if (s.slug === "accszone") num = accszoneBalance;
    const rate = rateFor(s.slug, siteRate, rates);
    return {
      id: s.id,
      name: s.name,
      slug: s.slug,
      status: s.status,
      balance: ngnLabel(num, rate),
      low: num != null && num * rate < threshold,
      // Log suppliers that price in USD: the admin can set their own ₦/$ rate.
      ...(usdPriced.has(s.slug)
        ? {
            ngnRate: rateInfo[s.slug]?.manual ?? null,
            autoRate: rateInfo[s.slug]?.auto?.rate ?? null,
            autoCheckedAt: rateInfo[s.slug]?.auto?.checkedAt ?? null,
            autoTriedAt: rateInfo[s.slug]?.triedAt ?? null,
            autoError: rateInfo[s.slug]?.lastError ?? null,
            // AccsZone has a different API: its rate can only be typed in.
            canAutoRate: s.slug !== "accszone",
            siteRate: Math.round(siteRate * 100) / 100,
          }
        : {}),
    };
  });

  if (boostingBalance) {
    const ngn = parseFloat(String(boostingBalance.balance));
    rows.unshift({
      id: "boosting-supplier",
      name: `${ACTIVE_SUPPLIER_NAME} (Boosting)`,
      slug: "boosting",
      status: "active",
      balance: `${formatAmount(boostingBalance.balance)} ${boostingBalance.currency}`,
      low: Number.isFinite(ngn) && ngn < 5000,
    });
  }

  // Proxies and OTP numbers are paid from prepaid USD balances too (shown in ₦ at the site rate).
  const otpRows = otpBalances
    .filter((b) => b.configured)
    .map((b) => [`otp-${b.provider}`, `${b.label} (OTP numbers)`, b.balanceUsd] as const);
  for (const [id, name, num] of [["proxy-seller", "Proxy-seller (Proxies)", proxyBalance] as const, ...otpRows]) {
    if (num === undefined) continue;
    rows.push({ id, name, slug: id, status: "active", balance: ngnLabel(num, siteRate), low: num != null && num * siteRate < threshold });
  }

  return NextResponse.json(rows);
}
