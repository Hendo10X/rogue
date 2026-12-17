// Run with `npm run test:money`. The Telegram bot in the website's languages, against a real
// Postgres (PGlite). Groq is mocked: it "translates" by putting [code] in front of each
// string, so the tests can see which language a customer got.
import { eq } from "drizzle-orm";
import { db } from "@/db/drizzle";
import * as schemaModule from "@/db/schema";
import { botTranslation, telegramAccount, user } from "@/db/schema";
import { LANGUAGES } from "@/lib/i18n/languages";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

const sent: { method: string; chatId?: number | string; text?: string; keyboard?: unknown; body: Record<string, unknown> }[] = [];
const aiCalls: string[] = [];
let limitOnce: string | null = null;
let aiMode: "ok" | "down" | "breaks-placeholders" = "ok";

process.env.TELEGRAM_SHOP_BOT_TOKEN = "test-token";
delete process.env.GROQ_API_KEY;

const codeOfName = (name: string) => LANGUAGES.find((l) => l.name === name)?.code ?? "??";

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("api.telegram.org")) {
    const method = url.split("/").pop()!;
    const body = JSON.parse(String(init?.body ?? "{}"));
    sent.push({ method, chatId: body.chat_id, text: body.text, keyboard: body.reply_markup?.inline_keyboard, body });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1, username: "roguetestbot" } }));
  }
  if (url.includes("api.groq.com")) {
    const req = JSON.parse(String(init?.body ?? "{}"));
    const lang = codeOfName(String(req.messages[0].content).match(/into (.+?) \(/)?.[1] ?? "");
    aiCalls.push(lang);
    if (limitOnce) {
      const after = limitOnce;
      limitOnce = null;
      return new Response("rate limit", { status: 429, headers: { "retry-after": after } });
    }
    if (aiMode === "down") return new Response("overloaded", { status: 529 });
    const strings = JSON.parse(req.messages[1].content) as string[];
    const t = strings.map((s) => (aiMode === "breaks-placeholders" ? `[${lang}] ${s.replace(/\{\w+\}/g, "")}` : `[${lang}] ${s}`));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ t }) } }] }));
  }
  if (url.includes("exchangerate")) return new Response(JSON.stringify({ rates: { NGN: 1500 } }));
  return new Response("not mocked", { status: 500 });
}) as typeof fetch;

const textsTo = (chatId: number) => sent.filter((s) => s.text && String(s.chatId) === String(chatId));
const lastTo = (chatId: number) => textsTo(chatId).at(-1)?.text ?? "";
const lastKbTo = (chatId: number) => JSON.stringify(textsTo(chatId).at(-1)?.keyboard ?? []);

async function main() {
  const { pushSchema } = await import("drizzle-kit/api");
  const { apply } = await pushSchema(schemaModule as Record<string, unknown>, db as never);
  await apply();
  const { handleUpdate } = await import("@/lib/telegram-bot/handler");
  const { redeemLinkCode } = await import("@/lib/telegram-bot/link");
  const { notifyBotUser } = await import("@/lib/telegram-bot/accounts");
  const i18n = await import("@/lib/telegram-bot/i18n");
  const broadcast = await import("@/lib/telegram-bot/broadcast");

  type From = { id: number; first_name: string; username: string; language_code?: string };
  const say = (text: string, who: From) => handleUpdate({ message: { message_id: 1, chat: { id: who.id, type: "private" }, from: who, text } });
  const tap = (data: string, who: From) =>
    handleUpdate({ callback_query: { id: "cb", from: who, data, message: { message_id: 9, chat: { id: who.id, type: "private" } } } });
  async function connect(who: From, webId: string, siteLanguage?: string) {
    await say("/start", who);
    const m = lastKbTo(who.id).match(/code=([A-Z0-9]{8})/);
    await db.insert(user).values({ id: webId, name: who.first_name, email: `${webId}@example.com`, emailVerified: true });
    return redeemLinkCode(m?.[1] ?? "", webId, siteLanguage);
  }
  const accountOf = async (id: number) => (await db.select().from(telegramAccount).where(eq(telegramAccount.telegramId, String(id))))[0];

  console.log("\n1. Telegram's language → the site's languages");
  check("he → Hebrew (iw)", i18n.fromTelegramCode("he") === "iw");
  check("pt-br → Portuguese", i18n.fromTelegramCode("pt-br") === "pt");
  check("zh-hans → Chinese (Simplified)", i18n.fromTelegramCode("zh-hans") === "zh-CN");
  check("zh-hant → Chinese (Traditional)", i18n.fromTelegramCode("zh-hant") === "zh-TW");
  check("fil → Filipino (tl)", i18n.fromTelegramCode("fil") === "tl");
  check("unknown language → none", i18n.fromTelegramCode("xx") === null);
  check("picked language wins over Telegram's", i18n.languageOf({ language: "fr", telegramLanguage: "ru" }) === "fr");
  check("Telegram's language when nothing is picked", i18n.languageOf({ language: null, telegramLanguage: "ru" }) === "ru");
  check("English when neither is known", i18n.languageOf({ language: null, telegramLanguage: "xx" }) === "en");
  const unmapped = LANGUAGES.filter((l) => i18n.fromTelegramCode(l.code) !== l.code).map((l) => l.code);
  check(`all ${LANGUAGES.length} site languages are bot languages`, unmapped.length === 0, unmapped);

  console.log("\n2. Without GROQ_API_KEY the bot stays English");
  const ivan: From = { id: 7001, first_name: "Ivan", username: "ivan", language_code: "ru" };
  await say("/start", ivan);
  await i18n.settleTranslations();
  check("Telegram's language is saved", (await accountOf(7001))?.telegramLanguage === "ru");
  check("join screen in English", /for Rogue Socials members/.test(lastTo(7001)), lastTo(7001));
  check("Groq never called", aiCalls.length === 0);

  console.log("\n3. With a key: a Telegram app in French gets the bot in French");
  process.env.GROQ_API_KEY = "gsk-test";
  const marie: From = { id: 7002, first_name: "Marie", username: "marie", language_code: "fr" };
  await say("/start", marie);
  await i18n.settleTranslations();
  check("French translated in the background", aiCalls.includes("fr") && (await i18n.languageReady("fr")), aiCalls);
  await say("/start", marie);
  check("join screen now in French", lastTo(7002).startsWith("[fr] ") && /Rogue Socials/.test(lastTo(7002)), lastTo(7002));
  check("join buttons in French, with 🌍 Language", lastKbTo(7002).includes("[fr] 🌍") && lastKbTo(7002).includes("lg:0"), lastKbTo(7002));
  const frMenu = sent.find((s) => s.method === "setMyCommands" && s.body.language_code === "fr");
  check("Telegram's / menu set in French", !!frMenu && JSON.stringify(frMenu.body.commands).includes("[fr] "), frMenu?.body);
  const frRows = await db.select().from(botTranslation).where(eq(botTranslation.lang, "fr"));
  check("translations saved for next time", frRows.length >= Object.keys((await import("@/lib/telegram-bot/strings")).EN).length - 5, frRows.length);
  const callsBefore = aiCalls.length;
  await say("/start", marie);
  check("saved translations reused (no new Groq call)", aiCalls.length === callsBefore, aiCalls.slice(callsBefore));

  console.log("\n4. Connecting carries the website's language over");
  const r = await connect(marie, "web-marie", "es");
  check("connected", r.ok, r);
  await i18n.settleTranslations();
  check("website language (Spanish) saved", (await accountOf(7002))?.language === "es");
  check("'connected' message in French or Spanish", /^\[(fr|es)\] /.test(textsTo(7002).find((s) => /Rogue Socials/.test(s.text ?? "") && /Connected|connect/i.test(s.text ?? ""))?.text ?? lastTo(7002)), lastTo(7002));
  await say("/menu", marie);
  check("menu in Spanish", lastTo(7002).startsWith("[es] "), lastTo(7002));
  check("menu has a 🌍 Language button", lastKbTo(7002).includes("lg:0"), lastKbTo(7002));

  console.log("\n5. Picking a language in the bot");
  await tap("lg:0", marie);
  check("list shows languages in their own script", lastKbTo(7002).includes("Русский") && lastKbTo(7002).includes("ls:ru"), lastKbTo(7002));
  check("current language ticked", lastKbTo(7002).includes("✅ Español"), lastKbTo(7002));
  await tap("lg:1", marie);
  check("more languages on the next page", lastKbTo(7002).includes("ls:") && !lastKbTo(7002).includes("ls:ru"), lastKbTo(7002));
  await tap("ls:ru", marie);
  check("Russian saved", (await accountOf(7002))?.language === "ru");
  check("menu straight away in Russian", lastTo(7002).startsWith("[ru] "), lastTo(7002));
  await tap("ls:en", marie);
  check("back to English", lastTo(7002).startsWith("Hi Marie") || /Balance|balance/.test(lastTo(7002)), lastTo(7002));
  await tap("ls:zz", marie);
  check("unknown code ignored", (await accountOf(7002))?.language === "en");
  await say("/language", ivan);
  check("/language works before connecting", lastKbTo(7001).includes("ls:ru"), lastKbTo(7001));

  console.log("\n6. Messages the bot sends on its own");
  await tap("ls:ru", marie);
  await notifyBotUser("web-marie", "deposit.credited", { amount: "₦5,000" });
  const credited = lastTo(7002);
  check("deposit message in Russian with the amount", credited.startsWith("[ru] ") && credited.includes("₦5,000"), credited);

  const lee: From = { id: 7003, first_name: "Lee", username: "lee" };
  await connect(lee, "web-lee");
  const mark = sent.length;
  let b = await broadcast.startBroadcast("🔥 **OTP numbers are cheaper!**", { text: "Open", url: "https://roguesocials.com" });
  let guard = 0;
  while (b.status === "sending" && guard++ < 10) b = await broadcast.sendNextBatch(b.id);
  const msgs = sent.slice(mark).filter((s) => s.method === "sendMessage");
  const toMarie = msgs.find((m) => String(m.chatId) === "7002");
  const toLee = msgs.find((m) => String(m.chatId) === "7003");
  check("announcement sent to both", b.status === "done" && b.sent === 2, b);
  check("Russian member gets it in Russian, still bold", !!toMarie?.text?.startsWith("[ru] ") && toMarie.text.includes("<b>"), toMarie?.text);
  check("its button translated too", JSON.stringify(toMarie?.keyboard).includes("[ru] Open"), toMarie?.keyboard);
  check("English member gets the original", toLee?.text === "🔥 <b>OTP numbers are cheaper!</b>", toLee?.text);

  console.log("\n7. Bad or missing translations fall back to English");
  check("a translation that drops a {placeholder} is refused", !i18n.sameShape("Hi {name}, top up", "Salut, rechargez"));
  check("a translation that changes <code> is refused", !i18n.sameShape("Your code <code>123</code>", "Ton code <code>456</code>"));
  check("a good translation passes", i18n.sameShape("Hi {name}, <b>{balance}</b>", "Salut {name}, <b>{balance}</b>"));
  aiMode = "breaks-placeholders";
  const bad = await i18n.translateLanguage("de");
  const de = await i18n.translator("de");
  check("broken strings not saved", bad.missing > 0, bad);
  check("so those show in English", de("deposit.credited", { amount: "₦1" }).includes("₦1") && !de("deposit.credited", { amount: "₦1" }).startsWith("[de]"), de("deposit.credited", { amount: "₦1" }));
  aiMode = "ok";
  limitOnce = "1";
  check("a short rate limit is waited out", (await i18n.translateLanguage("pt")).missing === 0);
  limitOnce = "3600";
  const cut = await i18n.translateLanguage("tr");
  check("a long one stops instead of hanging", cut.missing > 0, cut);
  check("the next try carries on and finishes", (await i18n.translateLanguage("tr")).missing === 0);
  aiMode = "down";
  const ana: From = { id: 7004, first_name: "Ana", username: "ana", language_code: "it" };
  await say("/start", ana);
  await i18n.settleTranslations();
  check("Groq down: the bot still answers, in English", /for Rogue Socials members/.test(lastTo(7004)), lastTo(7004));
  const status = await i18n.translationStatus();
  check("admin status counts finished languages", status.enabled && status.languages.find((l) => l.code === "fr")?.done === status.total && (status.languages.find((l) => l.code === "it")?.done ?? 0) === 0, status.languages.filter((l) => l.done));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
