// Run with `npm run test:money`. Admin can switch each wallet-funding method on or off; a method
// that's off disappears from the website and the Telegram bot.
import { db } from "@/db/drizzle";
import * as schemaModule from "@/db/schema";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

process.env.KORAPAY_SECRET_KEY = "k";
process.env.FLUTTERWAVE_SECRET_KEY = "f";
process.env.NOWPAYMENTS_API_KEY = "np";
process.env.FKWALLET_PUBLIC_KEY = "pub";
process.env.FKWALLET_PRIVATE_KEY = "priv";
process.env.FKWALLET_WALLET_ID = "F1111222233334444";
delete process.env.WEBMONEY_PURSE;

async function main() {
  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  const { availableGateways, getGatewaysOff, setGatewaysOff, gatewayConfigured } = await import("@/lib/payment-gateways");
  const { availableFundMethods, manualFundingOn } = await import("@/lib/telegram-bot/funding");

  console.log("\n1. Default: everything that's set up is on");
  check("nothing switched off", (await getGatewaysOff()).length === 0);
  check("WebMoney without keys isn't offered", !gatewayConfigured("webmoney") && !(await availableGateways()).includes("webmoney"));
  check("the rest are offered", JSON.stringify(await availableGateways()) === JSON.stringify(["korapay", "flutterwave", "nowpayments", "fkwallet", "manual"]), await availableGateways());
  check("bot: Korapay + Flutterwave + crypto + bank transfer", (await availableFundMethods()).length === 3 && (await manualFundingOn()));

  console.log("\n2. Switching off");
  await setGatewaysOff(["fkwallet", "korapay", "manual"]);
  check("website drops FKWallet, Korapay and manual", JSON.stringify(await availableGateways()) === JSON.stringify(["flutterwave", "nowpayments"]), await availableGateways());
  check("bot drops Korapay and bank transfer", JSON.stringify((await availableFundMethods()).map((m) => m.id)) === JSON.stringify(["flutterwave", "nowpayments"]) && !(await manualFundingOn()));
  await setGatewaysOff(["korapay", "nonsense" as never, "korapay"]);
  check("unknown names and repeats are ignored", JSON.stringify(await getGatewaysOff()) === JSON.stringify(["korapay"]));
  await setGatewaysOff([]);
  check("switching back on restores them", (await availableGateways()).length === 5 && (await availableFundMethods()).length === 3);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
