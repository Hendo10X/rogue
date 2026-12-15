/**
 * AccsZone (https://accszone.com/api-docs). Unlike the shop-clone suppliers it
 * has a JSON REST API: key in `X-API-Key`, prices in USD as strings,
 * 20 listings per page, and catalogue calls limited to 30 a minute.
 *
 * Only the categories the client chose are copied (FILTERS below).
 */
import type { SupplierProduct, SupplierPurchaseResponse } from "./types";

export const ACCSZONE_API = "https://accszone.com/api/v1";

export function isAccszone(baseUrl: string | null | undefined): boolean {
  return (baseUrl ?? "").includes("accszone.com");
}

/**
 * What to copy: a category or subcategory, and the platform it goes under.
 * `query` uses AccsZone's own ids; `cat`/`sub` use the names in AccsZone's
 * web addresses (accszone.com/all_ads/<cat>/<sub>), looked up once per sync.
 */
type Filter = { query?: string; cat?: string; sub?: string; category: string; platform?: string };
const FILTERS: Filter[] = [
  { query: "category_id=22", category: "Facebook" }, // platform worked out from the title
  { query: "subcategory_id=75", category: "Instagram Followers", platform: "instagram" },
  { query: "subcategory_id=31", category: "Aged Gmail USA", platform: "gmail" },
  { query: "subcategory_id=175", category: "Aged Gmail Mixed", platform: "gmail" },
  { query: "category_id=26", category: "Google Voice", platform: "google voice" },
  { query: "category_id=67", category: "WhatsApp", platform: "whatsapp" },
  { query: "subcategory_id=121", category: "Aged LinkedIn", platform: "linkedin" },
  { query: "subcategory_id=60", category: "TikTok Followers", platform: "tiktok" },
  { query: "category_id=33", category: "Reddit", platform: "reddit" },
  { query: "subcategory_id=123", category: "Monetized YouTube", platform: "youtube" },
  { query: "subcategory_id=163", category: "YouTube With Views", platform: "youtube" },
  // Every dating app goes under one platform.
  { query: "category_id=48", category: "Dating Apps", platform: "dating apps" },
  { query: "category_id=36", category: "Dating Apps", platform: "dating apps" },
  { query: "category_id=88", category: "Dating Apps", platform: "dating apps" },
  { query: "category_id=42", category: "Dating Apps", platform: "dating apps" },
  // Added for Russian buyers. Platform names match the ones already on the site.
  { cat: "odnoklassniki-okru", category: "Odnoklassniki", platform: "odnoklassniki" },
  { cat: "threads-social-platform", category: "Threads", platform: "threads" },
  { cat: "buy-telegram-accounts", category: "Telegram", platform: "Telegram" },
  { cat: "buy-twitter-x-accounts", sub: "twitter-follower", category: "Twitter With Followers", platform: "twitter" },
  { cat: "buy-apple-accounts", category: "Apple ID", platform: "apple id" },
  // Every mail provider goes under the site's existing Mails platform.
  ...[
    ["buy-outlook-accounts", "Outlook / Hotmail"],
    ["buy-yahoo-accounts", "Yahoo Mail"],
    ["buy-aol-mail-accounts", "AOL Mail"],
    ["buy-gmx-accounts", "GMX Mail"],
    ["mail-ru-accounts", "Mail.ru"],
    ["yandex-accounts", "Yandex Mail"],
    ["rambler", "Rambler Mail"],
    ["buy-protonmail-accounts", "ProtonMail"],
    ["buy-zoho-mail-accounts", "Zoho Mail"],
    ["att-mail-accounts", "AT&T Mail"],
    ["buy-onet-pl-mail", "Onet.pl Mail"],
    ["edu-mail-buy-worldwide", "EDU Mail"],
    ["random-email", "Random Email"],
  ].map(([cat, category]) => ({ cat, category, platform: "Mails" })),
];

// These Facebook subcategories get their own platform on the marketplace.
const FACEBOOK_SUBCATEGORY_PLATFORMS: Record<number, string> = {
  195: "facebook with page",
  105: "facebook with followers",
};
const FACEBOOK_SUBCATEGORY_SLUG_PLATFORMS: Record<string, string> = {
  "business-manager-with-verified-ads-accounts": "ads facebook",
  "verified-marketplace-accounts": "marketplace facebook",
};
const FACEBOOK_CATEGORY_ID = 22;

type AzListing = { id: number; title: string; price: string; available_stock: number; description?: string | null; subcategory?: { id?: number } | null };
type AzRef = { id: number; slug: string };
// /categories answers with data: [...], /categories/{id}/subcategories with data: { subcategories: [...] }.
type AzRefPage = { success?: boolean; data?: AzRef[] | { subcategories?: AzRef[] }; meta?: { current_page: number; last_page: number } };
type AzPage = { success?: boolean; data?: AzListing[]; meta?: { current_page: number; last_page: number }; error_code?: string; message?: string };

const ENTITIES: Record<string, string> = {
  nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  ndash: "–", mdash: "—", hellip: "…", bull: "•", check: "✓", copy: "©", reg: "®", trade: "™",
};

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (whole, name) => ENTITIES[name.toLowerCase()] ?? whole)
    .replace(/&amp;/gi, "&");
}

/** AccsZone descriptions are HTML: turn them into plain, readable lines. */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<li\b[^>]*>/gi, "• ")
    .replace(/<br\s*\/?>|<\/(li|tr|div)>/gi, "\n")
    .replace(/<\/(p|h[1-6]|ul|ol|table)>/gi, "\n\n")
    .replace(/<\/t[dh]>/gi, "  ")
    .replace(/<\/?[a-z!][^>]*>/gi, "");
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Customers must never see where a log comes from. */
function scrub(text: string): string {
  return text.replace(/https?:\/\/\S*accs\s*zone\S*/gi, "").replace(/accs\s*zone(\.com)?/gi, "Rogue Socials");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The catalogue allows 15 requests a minute, so space them a little over 4s apart.
const GAP_MS = 4100;

async function call<T>(apiKey: string, path: string, init?: RequestInit): Promise<{ status: number; body: T; retryAfter: number }> {
  const res = await fetch(`${ACCSZONE_API}${path}`, {
    ...init,
    headers: { "X-API-Key": apiKey, Accept: "application/json", "Content-Type": "application/json", ...init?.headers },
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body, retryAfter: Number(res.headers.get("retry-after")) || 0 };
}

/**
 * Every in-stock listing in the chosen categories. Pages of 100 are read
 * most-stock first and stop at the first sold-out row, and requests are spaced
 * ~4s apart to stay under the 15-a-minute limit, so a full read takes 2–3 minutes.
 */
/**
 * A catalogue GET, spaced out. A 429 (the minute's allowance already used, e.g.
 * by a sync that overlapped this one) waits for the window to reset and tries
 * again, up to 4 times, instead of failing the whole sync.
 */
async function catalogue<T>(apiKey: string, path: string) {
  let r = await call<T>(apiKey, path);
  for (let tries = 1; r.status === 429 && tries <= 4; tries++) {
    await sleep(Math.max(20, r.retryAfter) * 1000);
    r = await call<T>(apiKey, path);
  }
  await sleep(GAP_MS);
  if (r.status === 401 || r.status === 403) throw new Error("AccsZone rejected the API key");
  return r;
}

async function readRefs(apiKey: string, path: string): Promise<AzRef[]> {
  const all: AzRef[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await catalogue<AzRefPage>(apiKey, `${path}?per_page=100&page=${page}`);
    if (r.status >= 400 || !r.body.success) throw new Error(`AccsZone categories failed (${r.status})`);
    const data = r.body.data;
    const rows = Array.isArray(data) ? data : Array.isArray(data?.subcategories) ? data.subcategories : [];
    all.push(...rows);
    const meta = r.body.meta;
    if (!meta || meta.current_page >= meta.last_page) break;
  }
  return all;
}

// Category ids rarely change, so a warm server keeps them for a day.
let idCache: { at: number; cats: Map<string, number>; subs: Map<string, number> } | null = null;

/** Turns the address names in FILTERS into AccsZone's ids. Unknown names are skipped, not fatal. */
async function resolveIds(apiKey: string) {
  if (idCache && Date.now() - idCache.at < 24 * 3600_000) return idCache;
  const cats = new Map((await readRefs(apiKey, "/categories")).map((c) => [c.slug, c.id]));
  const subs = new Map<string, number>();
  const parents = new Set(FILTERS.filter((f) => f.sub && f.cat).map((f) => f.cat!));
  parents.add("buy-facebook-accounts");
  for (const slug of parents) {
    const id = slug === "buy-facebook-accounts" ? cats.get(slug) ?? FACEBOOK_CATEGORY_ID : cats.get(slug);
    if (!id) continue;
    for (const s of await readRefs(apiKey, `/categories/${id}/subcategories`)) subs.set(`${slug}/${s.slug}`, s.id);
  }
  idCache = { at: Date.now(), cats, subs };
  return idCache;
}

function filterQuery(f: Filter, ids: { cats: Map<string, number>; subs: Map<string, number> }): string | null {
  if (f.query) return f.query;
  if (f.cat && f.sub) {
    const id = ids.subs.get(`${f.cat}/${f.sub}`);
    return id ? `subcategory_id=${id}` : null;
  }
  const id = f.cat ? ids.cats.get(f.cat) : undefined;
  return id ? `category_id=${id}` : null;
}

/**
 * A full read is too slow for one 300s request (~40 rate-limited calls plus
 * saving), so syncs split FILTERS into this many parts, one request each.
 */
export const ACCSZONE_PARTS = 4;

// Vercel stops a sync at 300s; give up cleanly before that so the admin sees why.
const BUDGET_MS = 270_000;

/** part: only every ACCSZONE_PARTS-th filter from that index (all when omitted). */
export async function fetchAccszoneProducts(apiKey: string, part?: number): Promise<SupplierProduct[]> {
  const started = Date.now();
  const out = new Map<string, SupplierProduct>();
  const ids = await resolveIds(apiKey);
  // Facebook subcategories (by id) that get their own platform, as well as the fixed ones above.
  const fbPlatforms: Record<number, string> = { ...FACEBOOK_SUBCATEGORY_PLATFORMS };
  for (const [slug, platform] of Object.entries(FACEBOOK_SUBCATEGORY_SLUG_PLATFORMS)) {
    const id = ids.subs.get(`buy-facebook-accounts/${slug}`);
    if (id) fbPlatforms[id] = platform;
  }
  const filters = part === undefined ? FILTERS : FILTERS.filter((_, i) => i % ACCSZONE_PARTS === part);
  for (const f of filters) {
    const query = filterQuery(f, ids);
    if (!query) {
      console.warn(`[AccsZone] no category found for ${f.cat}${f.sub ? "/" + f.sub : ""}; skipped`);
      continue;
    }
    for (let page = 1; page <= 20; page++) {
      if (Date.now() - started > BUDGET_MS) {
        throw new Error("AccsZone was too slow to answer this time (rate limited); nothing was changed, try Re-sync again in a few minutes");
      }
      const path = `/listings?${query}&sort=available_stock&direction=desc&include=description&per_page=100&page=${page}`;
      const r = await catalogue<AzPage>(apiKey, path);
      if (r.status >= 400 || !r.body.success) throw new Error(`AccsZone listings failed (${r.body.error_code ?? r.status})`);
      const rows = r.body.data ?? [];
      let soldOut = false;
      for (const l of rows) {
        if (!(l.available_stock > 0)) {
          soldOut = true;
          break;
        }
        out.set(String(l.id), {
          id: String(l.id),
          name: scrub(decodeEntities(l.title)),
          price: l.price,
          amount: l.available_stock,
          description: scrub(htmlToText(l.description ?? "")),
          min: "1",
          max: String(l.available_stock),
          categoryId: query,
          categoryName: f.category,
          platform: fbPlatforms[l.subcategory?.id ?? 0] ?? f.platform,
        });
      }
      const meta = r.body.meta;
      if (soldOut || !rows.length || !meta || meta.current_page >= meta.last_page) break;
    }
  }
  return [...out.values()];
}

/** Buys accounts; the reply is shaped like the shop-clone suppliers' so checkout is unchanged. */
export async function purchaseAccszone(apiKey: string, adId: string, quantity: number, coupon?: string): Promise<SupplierPurchaseResponse> {
  const r = await call<{
    success?: boolean;
    data?: { order_id?: number | string; accounts?: string[] };
    error_code?: string;
    message?: string;
  }>(apiKey, "/purchase", {
    method: "POST",
    body: JSON.stringify({
      ad_id: Number(adId),
      quantity,
      client_reference: crypto.randomUUID(),
      ...(coupon ? { promo_code: coupon } : {}),
    }),
  });
  if (!r.body.success || !r.body.data?.order_id) {
    // e.g. "insufficient_balance: …" so the balance alert still recognises it.
    return { status: "error", msg: `${r.body.error_code ?? `HTTP ${r.status}`}: ${r.body.message ?? "purchase failed"}` };
  }
  return { status: "success", trans_id: String(r.body.data.order_id), data: r.body.data.accounts ?? [] };
}

export async function fetchAccszoneBalance(apiKey: string): Promise<number | null> {
  const r = await call<{ data?: { balance?: string } }>(apiKey, "/user/balance").catch(() => null);
  const n = Number(r?.body.data?.balance);
  return Number.isFinite(n) ? n : null;
}
