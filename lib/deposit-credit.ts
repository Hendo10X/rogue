import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db/drizzle";
import { deposit } from "@/db/schema";
import { creditWallet, logTransaction } from "@/lib/wallet";
import { rewardReferralForDeposit } from "@/lib/referral";
import { alertAdminOfDeposit, type DepositProvider } from "@/lib/admin-alerts";

/**
 * Credits a deposit the gateway has confirmed as paid. Claims it with one
 * conditional update first, so a retried or duplicate callback can never
 * credit twice: only the caller that flips it to "completed" pays out.
 * The wallet gets the ₦ amount the customer asked for (deposit.amount).
 */
export async function creditConfirmedDeposit(
  dep: { id: string; userId: string; walletId: string; amount: string },
  args: { provider: DepositProvider; txnId: string; metadata?: Record<string, unknown> },
): Promise<boolean> {
  const [claimed] = await db
    .update(deposit)
    .set({ status: "completed", completedAt: new Date(), plisioTxnId: args.txnId })
    .where(and(eq(deposit.id, dep.id), ne(deposit.status, "completed")))
    .returning({ id: deposit.id });
  if (!claimed) return false;

  const amountNgn = Number(dep.amount);
  await creditWallet(dep.walletId, String(amountNgn), "NGN");
  await rewardReferralForDeposit({ userId: dep.userId, depositId: dep.id, amountNgn });
  await logTransaction({
    walletId: dep.walletId,
    type: "deposit",
    amount: String(amountNgn),
    currency: "NGN",
    status: "completed",
    externalReference: args.txnId,
    metadata: { provider: args.provider, depositId: dep.id, ...args.metadata },
  });
  console.log(`[${args.provider}] credited ${amountNgn} NGN for deposit ${dep.id}`);
  void import("@/lib/telegram-bot/accounts")
    .then(({ notifyBotUser }) =>
      notifyBotUser(dep.userId, `✅ <b>₦${amountNgn.toLocaleString("en-NG")}</b> added to your wallet. Send /menu to shop.`),
    )
    .catch(() => {});
  await alertAdminOfDeposit({ userId: dep.userId, amountNgn, provider: args.provider });
  return true;
}
