import { createHash } from "node:crypto";
import { after } from "next/server";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/drizzle";
import { botTranslation } from "@/db/schema";
import { LANGUAGES, languageByCode } from "@/lib/i18n/languages";
import { askGroqJson, groqEnabled, GroqLimitError } from "@/lib/groq";
import { tg } from "./api";
import { getBotTexts } from "./settings";
import { EN, type StringKey } from "./strings";

/**
 * The bot in every language the website offers (lib/i18n/languages.ts).
 *
 * The site translates itself in the browser with Google Translate; a bot can't
 * do that, so the bot's English (lib/telegram-bot/strings.ts) is translated by
 * AI (lib/groq.ts), once per language, and saved in `bot_translation`. Each screen then
 * just looks its text up. A language is translated the first time someone uses
 * it (in the background, so they see English for that one moment), when they
 * pick it in 🌍 Language (they wait a few seconds), or for every language at
 * once from Admin → Telegram bot. Editing an English string makes it "new", so
 * it's translated again on its own.
 *
 * Text written elsewhere (admin messages, announcements, errors from checkout)
 * goes through `t.free()`, translated on first sight and saved the same way.
 * Without GROQ_API_KEY, or if Groq fails, the bot simply stays English.
 *
 * Language: the one picked in the bot (or on the website when connecting),
 * else the language of their Telegram app, else English.
 */

// Small batches, so one fits Groq's per-minute limit on the free plan.
const CHUNK_CHARS = 1500;
const MAX_TOKENS = 4000;
const PARALLEL = 2;
const COOLDOWN_MS = 10 * 60_000;
const CACHE_MS = 5 * 60_000;

export type Vars = Record<string, string | number>;

/** `t("key", { vars })` → the text in the customer's language. */
export type T = ((key: StringKey, vars?: Vars) => string) & {
  lang: string;
  /** Any other text (admin-written, checkout errors): translated and saved on first sight, English if that fails. */
  free(text: string): Promise<string>;
  freeMany(texts: string[]): Promise<string[]>;
};

export function translationEnabled(): boolean {
  return groqEnabled();
}

export const hashOf = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);

const KEY_HASH = new Map<string, string>(Object.entries(EN).map(([k, v]) => [k, hashOf(v)]));
const CATALOG_HASHES = [...new Set(KEY_HASH.values())];

/** Fills {placeholders}; unknown ones are left as they are. */
export function fillVars(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

// ── Which language ──────────────────────────────────────────────────────────

/** Telegram reports IETF tags ("pt-br", "zh-hans", "he"); the site uses Google's codes ("pt", "zh-CN", "iw"). */
const ALIASES: Record<string, string> = {
  he: "iw",
  fil: "tl",
  nb: "no",
  nn: "no",
  zh: "zh-CN",
  "zh-hans": "zh-CN",
  "zh-cn": "zh-CN",
  "zh-sg": "zh-CN",
  "zh-hant": "zh-TW",
  "zh-tw": "zh-TW",
  "zh-hk": "zh-TW",
  "zh-mo": "zh-TW",
};

/** A Telegram app language → one of the site's languages, or null when the site doesn't offer it. */
export function fromTelegramCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const c = code.trim().toLowerCase().replace(/_/g, "-");
  if (ALIASES[c]) return ALIASES[c];
  const exact = LANGUAGES.find((l) => l.code.toLowerCase() === c);
  if (exact) return exact.code;
  const base = c.split("-")[0];
  return ALIASES[base] ?? languageByCode(base)?.code ?? null;
}

/** The language to talk to a bot customer in. */
export function languageOf(account: { language?: string | null; telegramLanguage?: string | null }): string {
  return languageByCode(account.language)?.code ?? fromTelegramCode(account.telegramLanguage) ?? "en";
}

/** For dates: Google's codes → locale tags that Intl knows. */
export function localeOf(lang: string): string {
  return ({ iw: "he", tl: "fil", no: "nb" } as Record<string, string>)[lang] ?? lang;
}

// ── Saved translations ──────────────────────────────────────────────────────

const cache = new Map<string, { at: number; map: Map<string, string> }>();

async function savedFor(lang: string, fresh = false): Promise<Map<string, string>> {
  const hit = cache.get(lang);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.map;
  let rows: { hash: string; text: string }[] = [];
  try {
    rows = await db.select({ hash: botTranslation.hash, text: botTranslation.text }).from(botTranslation).where(eq(botTranslation.lang, lang));
  } catch (err) {
    // Not migrated yet (0016): the bot just stays English.
    console.error("[ShopBot] translations unavailable", err);
  }
  const map = new Map(rows.map((r) => [r.hash, r.text]));
  cache.set(lang, { at: Date.now(), map });
  return map;
}

async function save(lang: string, pairs: { source: string; text: string }[]) {
  if (!pairs.length) return;
  const map = cache.get(lang)?.map;
  for (const p of pairs) map?.set(hashOf(p.source), p.text);
  try {
    await db
      .insert(botTranslation)
      .values(pairs.map((p) => ({ lang, hash: hashOf(p.source), source: p.source, text: p.text })))
      .onConflictDoNothing();
  } catch (err) {
    console.error("[ShopBot] couldn't save translations", err);
  }
}

// ── Asking the AI ──────────────────────────────────────────────────────────────────

/**
 * What must survive translation untouched: {placeholders}, HTML tags, what's
 * inside <code>/<pre>, **bold** markers and /commands. A translation that
 * changes any of them is thrown away (English is shown instead).
 */
function shape(s: string): string {
  const placeholders = (s.match(/\{\w+\}/g) ?? []).sort().join(",");
  const tags = (s.match(/<\/?[a-z]+\b[^>]*>/gi) ?? []).map((t) => t.toLowerCase()).sort().join(",");
  const code = (s.match(/<(code|pre)>[\s\S]*?<\/\1>/gi) ?? []).join("\u0000");
  const stars = (s.match(/\*\*/g) ?? []).length;
  const commands = (s.match(/(?:^|\s)\/[a-z0-9_]+/gi) ?? []).map((c) => c.trim()).sort().join(",");
  return [placeholders, tags, code, stars, commands].join("\u0001");
}

export function sameShape(source: string, translated: string): boolean {
  return !!translated.trim() && translated.length <= source.length * 5 + 40 && shape(source) === shape(translated);
}

function systemPrompt(lang: string): string {
  const l = languageByCode(lang);
  return [
    `You translate the interface of Rogue Socials, a Telegram bot where members buy OTP (SMS verification) numbers and proxies with a wallet in Nigerian naira (₦).`,
    `Translate each English string into ${l?.name ?? lang} (${l?.native ?? lang}).`,
    "Write naturally for a customer, keep the friendly, plain tone and the line breaks, and keep button labels short.",
    "Keep exactly as they are: {placeholders} in curly braces, HTML tags (<b>, <i>, <code>, <pre>) and everything inside <code> or <pre>, **double stars** (around the matching translated words), emoji, numbers, ₦ amounts, /commands, links, @username, and these names: Rogue Socials, Telegram, Korapay, Flutterwave, USSD, OTP, 2FA, IPv4, IPv6, ISP, HTTPS, SOCKS5.",
    'Reply with JSON only: {"t": ["...", ...]} with one translation per input string, in the same order.',
  ].join("\n");
}

/** Translates strings in one call. Each result is null when it's missing or broke the rules above. */
export async function askAi(lang: string, strings: string[], timeoutMs: number): Promise<(string | null)[]> {
  const none = strings.map(() => null);
  if (!strings.length || !translationEnabled()) return none;
  const answer = await askGroqJson({ system: systemPrompt(lang), user: JSON.stringify(strings), maxTokens: MAX_TOKENS, timeoutMs });
  const list = (answer as { t?: unknown } | null)?.t;
  if (!Array.isArray(list) || list.length !== strings.length) return none;
  return strings.map((src, i) => {
    const out = list[i];
    return typeof out === "string" && sameShape(src, out) ? out : null;
  });
}

// ── Translating a whole language ────────────────────────────────────────────

const inflight = new Map<string, Promise<{ missing: number }>>();
/** Languages to leave alone until a time, after a failure or Groq's rate limit. */
const pausedUntil = new Map<string, number>();
const isPaused = (lang: string) => (pausedUntil.get(lang) ?? 0) > Date.now();
const pause = (lang: string, err?: unknown) =>
  pausedUntil.set(lang, Date.now() + (err instanceof GroqLimitError ? Math.min(err.retryMs, COOLDOWN_MS) : COOLDOWN_MS));

/** Strings grouped into batches of about CHUNK_CHARS. */
function batches(strings: string[]): string[][] {
  const out: string[][] = [];
  let size = Infinity;
  for (const s of strings) {
    if (size + s.length > CHUNK_CHARS) {
      out.push([]);
      size = 0;
    }
    out.at(-1)!.push(s);
    size += s.length;
  }
  return out;
}
const background = new Set<Promise<unknown>>();

/** Everything a language needs: the bot's own text and the admin-written messages. */
async function allSources(): Promise<string[]> {
  const texts = await getBotTexts().catch(() => null);
  return [...new Set([...Object.values(EN), ...(texts ? [texts.welcome, texts.join, texts.help] : [])])];
}

/**
 * Translates whatever a language is still missing, for at most timeoutMs, and
 * waits out Groq's rate limit when that fits. Each batch is saved as it
 * arrives, so calling again carries on. Returns how many strings are left.
 */
export function translateLanguage(lang: string, timeoutMs = 45_000): Promise<{ missing: number }> {
  const code = languageByCode(lang)?.code;
  if (!code || code === "en") return Promise.resolve({ missing: 0 });
  const running = inflight.get(code);
  if (running) return running;
  const job = (async () => {
    const have = await savedFor(code, true);
    const todo = (await allSources()).filter((s) => !have.has(hashOf(s)));
    if (!todo.length || !translationEnabled()) return { missing: todo.length };
    const deadline = Date.now() + timeoutMs;
    const queue = batches(todo);
    let saved = 0;
    let stopped: unknown;
    const worker = async () => {
      for (let batch = queue.shift(); batch && !stopped; batch = queue.shift()) {
        while (!stopped) {
          try {
            const out = await askAi(code, batch, Math.max(1_000, deadline - Date.now()));
            const pairs = batch.flatMap((source, j) => (out[j] ? [{ source, text: out[j]! }] : []));
            await save(code, pairs);
            saved += pairs.length;
            break;
          } catch (err) {
            if (err instanceof GroqLimitError && Date.now() + err.retryMs + 3_000 < deadline) {
              await new Promise((r) => setTimeout(r, err.retryMs + 250));
              continue;
            }
            console.error(`[ShopBot] translating into ${code} failed`, err);
            // The limit, a timeout or a bad key stops the rest too; one unreadable answer doesn't.
            if (err instanceof SyntaxError || /Groq 400/.test(String(err))) break;
            stopped = err;
          }
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    const missing = todo.length - saved;
    if (missing) pause(code, stopped);
    else {
      pausedUntil.delete(code);
      await setCommandsFor(code).catch(() => undefined);
    }
    return { missing };
  })().finally(() => inflight.delete(code));
  inflight.set(code, job);
  return job;
}

/** Starts translating a language after the reply has gone out (never makes a customer wait). */
export function translateLater(lang: string): void {
  if (lang === "en" || !translationEnabled() || inflight.has(lang) || isPaused(lang)) return;
  const run = () => translateLanguage(lang).catch((err) => console.error("[ShopBot] background translation failed", err));
  try {
    after(run);
  } catch {
    // Outside a request (scripts, tests): just run it.
    const p = run().finally(() => background.delete(p));
    background.add(p);
  }
}

/** Tests: waits for background translations started outside a request. */
export async function settleTranslations(): Promise<void> {
  while (background.size) await Promise.all([...background]);
}

/** Whether a language has every one of the bot's own strings translated. */
export async function languageReady(lang: string): Promise<boolean> {
  if (lang === "en") return true;
  const map = await savedFor(lang);
  return CATALOG_HASHES.every((h) => map.has(h));
}

// ── The translator for one customer ─────────────────────────────────────────

export async function translator(lang: string): Promise<T> {
  const code = languageByCode(lang)?.code ?? "en";
  const map = code === "en" ? new Map<string, string>() : await savedFor(code);
  if (code !== "en" && !CATALOG_HASHES.every((h) => map.has(h))) translateLater(code);

  const t = ((key: StringKey, vars?: Vars) => {
    const src: string = EN[key];
    const text = code === "en" ? src : (map.get(KEY_HASH.get(key)!) ?? src);
    return fillVars(text, vars);
  }) as T;
  t.lang = code;

  t.freeMany = async (texts: string[]) => {
    if (code === "en") return texts;
    const lookup = (s: string) => (s.trim() ? map.get(hashOf(s)) : s);
    const todo = [...new Set(texts.filter((s) => lookup(s) === undefined))];
    if (todo.length && translationEnabled() && !isPaused(code)) {
      try {
        const out = await askAi(code, todo, 12_000);
        const pairs = todo.flatMap((source, i) => (out[i] ? [{ source, text: out[i]! }] : []));
        for (const p of pairs) map.set(hashOf(p.source), p.text);
        await save(code, pairs);
      } catch (err) {
        pause(code, err);
        console.error(`[ShopBot] translating into ${code} failed`, err);
      }
    }
    return texts.map((s) => lookup(s) ?? s);
  };
  t.free = async (text: string) => (await t.freeMany([text]))[0];
  return t;
}

// ── Telegram's command menu ─────────────────────────────────────────────────

export function botCommands(t: T) {
  return [
    { command: "menu", description: t("cmd.menu") },
    { command: "otp", description: t("cmd.otp") },
    { command: "proxies", description: t("cmd.proxies") },
    { command: "2fa", description: t("cmd.2fa") },
    { command: "fund", description: t("cmd.fund") },
    { command: "balance", description: t("cmd.balance") },
    { command: "orders", description: t("cmd.orders") },
    { command: "language", description: t("cmd.language") },
    { command: "connect", description: t("cmd.connect") },
    { command: "help", description: t("cmd.help") },
  ];
}

/** Telegram takes two-letter codes for command menus; Traditional Chinese shares "zh" with Simplified. */
function telegramMenuCode(lang: string): string | null {
  if (lang === "iw") return "he";
  if (lang === "zh-CN") return "zh";
  return /^[a-z]{2}$/.test(lang) ? lang : null;
}

/** Shows the / command menu in this language to Telegram users whose app is set to it. */
export async function setCommandsFor(lang: string): Promise<void> {
  const code = telegramMenuCode(lang);
  if (!code || lang === "en") return;
  const t = await translator(lang);
  await tg("setMyCommands", { commands: botCommands(t), language_code: code });
}

// ── Admin ───────────────────────────────────────────────────────────────────

export type TranslationStatus = {
  enabled: boolean;
  total: number;
  languages: { code: string; name: string; native: string; done: number }[];
};

export async function translationStatus(): Promise<TranslationStatus> {
  let counts = new Map<string, number>();
  try {
    const rows: { lang: string; n: number }[] = await db
      .select({ lang: botTranslation.lang, n: sql<number>`count(*)::int` })
      .from(botTranslation)
      .where(inArray(botTranslation.hash, CATALOG_HASHES))
      .groupBy(botTranslation.lang);
    counts = new Map(rows.map((r) => [r.lang, r.n]));
  } catch {
    // Not migrated yet: nothing translated.
  }
  return {
    enabled: translationEnabled(),
    total: CATALOG_HASHES.length,
    languages: LANGUAGES.filter((l) => l.code !== "en").map((l) => ({ ...l, done: counts.get(l.code) ?? 0 })),
  };
}
