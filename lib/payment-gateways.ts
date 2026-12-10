import { getSetting, setSetting } from "@/lib/admin-auth";
import { nowpaymentsEnabled } from "@/lib/nowpayments";
import { webmoneyEnabled } from "@/lib/webmoney";
import { fkwalletEnabled } from "@/lib/fkwallet";

/** Every way to fund a wallet, in the order the deposit page shows them. */
export const GATEWAYS = [
  { id: "korapay", label: "Korapay", detail: "Card, bank transfer, USSD (₦)" },
  { id: "flutterwave", label: "Flutterwave", detail: "Card, bank transfer (₦)" },
  { id: "nowpayments", label: "Crypto (NOWPayments)", detail: "USDT, BTC, ETH…" },
  { id: "webmoney", label: "WebMoney Keeper", detail: "WMZ" },
  { id: "fkwallet", label: "FKWallet", detail: "Wallet transfer, USD or RUB" },
  { id: "manual", label: "Manual bank transfer", detail: "Customer sends a receipt" },
] as const;

export type GatewayId = (typeof GATEWAYS)[number]["id"];

const KEY = "payment_gateways_off";

export function isGatewayId(v: unknown): v is GatewayId {
  return typeof v === "string" && GATEWAYS.some((g) => g.id === v);
}

/** Gateways an admin has switched off (all on by default). */
export async function getGatewaysOff(): Promise<GatewayId[]> {
  try {
    const raw = await getSetting(KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter(isGatewayId) : [];
  } catch {
    return [];
  }
}

export async function setGatewaysOff(off: GatewayId[]): Promise<void> {
  await setSetting(KEY, JSON.stringify([...new Set(off.filter(isGatewayId))]));
}

/** Whether the keys a gateway needs are set (Korapay/Flutterwave/manual always count as set up). */
export function gatewayConfigured(id: GatewayId): boolean {
  if (id === "nowpayments") return nowpaymentsEnabled();
  if (id === "webmoney") return webmoneyEnabled();
  if (id === "fkwallet") return fkwalletEnabled();
  return true;
}

/** Gateways customers can use right now: set up and not switched off. */
export async function availableGateways(): Promise<GatewayId[]> {
  const off = new Set(await getGatewaysOff());
  return GATEWAYS.map((g) => g.id).filter((id) => !off.has(id) && gatewayConfigured(id));
}
