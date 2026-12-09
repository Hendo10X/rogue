import { createHash } from "crypto";

/**
 * FKWallet top-ups by wallet transfer. FKWallet's API keys can't create a
 * payment page, but they can read the wallet's history, where an incoming
 * transfer shows the sender's wallet number (info.account, "F…"), the amount
 * received and a unique id. So the customer sends the exact amount from their
 * wallet to ours, taps "I've paid", and we look for that transfer.
 *
 * API: https://api.fkwallet.io/v1/{public key}/…, GET signed with
 * Bearer sha256(private key).
 */
const API = "https://api.fkwallet.io/v1";

/** Currencies a customer can send. */
export const FK_CURRENCIES = ["USD", "RUB"] as const;
export type FkCurrency = (typeof FK_CURRENCIES)[number];

function env() {
  return {
    publicKey: process.env.FKWALLET_PUBLIC_KEY?.trim() ?? "",
    privateKey: process.env.FKWALLET_PRIVATE_KEY?.trim() ?? "",
    walletId: normalizeWallet(process.env.FKWALLET_WALLET_ID ?? ""),
  };
}

/** "f 7202 4974…" or "7202…" → "F7202…"; "" when it isn't a wallet number. */
export function normalizeWallet(raw: string): string {
  const s = raw.replace(/\s+/g, "").toUpperCase();
  const w = /^\d+$/.test(s) ? `F${s}` : s;
  return /^F\d{6,24}$/.test(w) ? w : "";
}

export function fkwalletEnabled(): boolean {
  const e = env();
  return !!(e.publicKey && e.privateKey && e.walletId);
}

/** Our wallet number, shown to the customer. */
export function fkwalletPayTo(): string {
  return env().walletId;
}

export function isFkCurrency(c: unknown): c is FkCurrency {
  return typeof c === "string" && (FK_CURRENCIES as readonly string[]).includes(c);
}

/**
 * What the customer sends for `amountNgn`: at the foreign rate, rounded up to
 * the cent, plus random cents (0.01–0.49) so each payment is easy to tell apart.
 */
export function fkAmount(amountNgn: number, perUsd: number, foreignNgnPerUsd: number, rand = Math.random()): string {
  const base = Math.ceil(((amountNgn / foreignNgnPerUsd) * perUsd) * 100) / 100;
  const extra = (1 + Math.floor(rand * 49)) / 100;
  return (base + extra).toFixed(2);
}

/** Stored in deposit.invoiceUrl: "fkwallet:USD:6.27:F7202…". */
export function fkRef(currency: FkCurrency, amount: string, sender: string): string {
  return `fkwallet:${currency}:${amount}:${sender}`;
}

export function parseFkRef(ref: string | null | undefined): { currency: FkCurrency; amount: number; sender: string } | null {
  const [tag, currency, amount, sender] = (ref ?? "").split(":");
  if (tag !== "fkwallet" || !isFkCurrency(currency) || !normalizeWallet(sender ?? "")) return null;
  const n = Number(amount);
  return Number.isFinite(n) && n > 0 ? { currency, amount: n, sender } : null;
}

export type FkHistoryItem = {
  id: number;
  currency_code: string;
  amount: number;
  date: string;
  operation?: string | null;
  info?: { id?: number; status?: string | null; account?: string | null; sub_type?: string | null; description?: string | null } | null;
};

const day = (d: Date) => d.toISOString().slice(0, 10);

/** The wallet's history between two dates (a few pages at most). */
export async function fetchFkHistory(from: Date, to: Date): Promise<FkHistoryItem[]> {
  const { publicKey, privateKey } = env();
  const auth = `Bearer ${createHash("sha256").update(privateKey).digest("hex")}`;
  const out: FkHistoryItem[] = [];
  for (let page = 1; page <= 3; page++) {
    const res = await fetch(`${API}/${publicKey}/history?date_from=${day(from)}&date_to=${day(to)}&page=${page}&limit=50`, {
      headers: { Authorization: auth, Accept: "application/json" },
      cache: "no-store",
    });
    const body = (await res.json().catch(() => null)) as { status?: string; data?: unknown; message?: string } | null;
    if (!res.ok || body?.status !== "ok") throw new Error(`FKWallet history ${res.status}: ${body?.message ?? "bad reply"}`);
    const items = Array.isArray(body.data) ? (body.data as FkHistoryItem[]) : [];
    out.push(...items);
    if (items.length < 50) break;
  }
  return out;
}

/** FKWallet's dates have no zone; read them as UTC and allow hours of slack either way. */
function itemTime(date: string): number {
  const t = Date.parse(`${date.replace(" ", "T")}Z`);
  return Number.isFinite(t) ? t : NaN;
}

/**
 * The incoming, completed transfer that pays this deposit: from the customer's
 * wallet, in its currency, at least the amount asked, made after the deposit
 * was created, and not already used for another deposit.
 */
export function findFkPayment(
  items: FkHistoryItem[],
  want: { currency: FkCurrency; amount: number; sender: string; createdAt: Date },
  isUsed: (txnId: string) => boolean,
): { txnId: string; amount: number } | null {
  const earliest = want.createdAt.getTime() - 4 * 3600_000; // timezone slack
  for (const it of items) {
    const info = it.info ?? {};
    if (it.operation !== "Transfer" || info.sub_type !== "income" || info.status !== "success") continue;
    if (normalizeWallet(info.account ?? "") !== want.sender) continue;
    if (it.currency_code !== want.currency) continue;
    if (!(Number(it.amount) >= want.amount - 0.005)) continue;
    const t = itemTime(it.date);
    if (Number.isFinite(t) && t < earliest) continue;
    const txnId = `fk:${info.id ?? it.id}`;
    if (isUsed(txnId)) continue;
    return { txnId, amount: Number(it.amount) };
  }
  return null;
}
