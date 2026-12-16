import { isUserSuspended, SUSPENDED_MESSAGE } from "@/lib/suspension";
import { getCatalog, MAX_PROXIES_PER_ORDER, proxiesOnSale } from "@/lib/proxies/settings";
import { IPV6_PROTOCOLS, PROXY_TYPES, type ProxyCatalog, type ProxyType } from "@/lib/proxies/provider";
import { parseProxySpec } from "@/lib/proxies/spec";
import { placeProxyOrder, quoteProxyNgn } from "@/lib/proxies/place-order";
import { asType, credentialLines, getProxyOrders } from "@/lib/proxies/orders";
import { esc, send } from "./api";
import { claimPurchase, setPending, type Pending, type ProxyDraft } from "./accounts";
import { localeOf, type T } from "./i18n";
import { balanceOf, fits, menuButton, menuRow, naira, pager, pairs, sendBlocks, shortOf, type Ctx, type Out } from "./ui";

/**
 * Proxies: type → country → period → (mobile: operator, rotation · IPv6:
 * protocol) → quantity → price → buy. The choice so far is kept in the
 * account's pending state, so buttons stay short.
 */

const typeLabel = (t: T, type: ProxyType) => t(`proxy.type.${type}`);
const proxyRow = (t: T) => [{ text: t("proxy.allTypes"), callback_data: "px" }];

async function notOnSale(out: Out) {
  if (await proxiesOnSale()) return false;
  await out(out.t("proxy.notOnSale"), menuButton(out.t));
  return true;
}

export async function showProxyTypes(out: Out) {
  const { t } = out;
  if (await notOnSale(out)) return;
  return out(t("proxy.title"), [
    ...PROXY_TYPES.map((type) => [{ text: `${typeLabel(t, type)} · ${t(`proxy.note.${type}`)}`, callback_data: `pt:${type}` }]),
    menuRow(t),
  ]);
}

async function draftOf(ctx: Ctx, pending: Pending): Promise<ProxyDraft | null> {
  if (pending?.kind === "proxy") return pending.spec;
  await showProxyTypes(ctx.out);
  return null;
}

async function save(ctx: Ctx, spec: ProxyDraft) {
  await setPending(ctx.account.telegramId, { kind: "proxy", spec });
}

/** Moves to whichever step is missing next. */
export async function nextProxyStep(ctx: Ctx, spec: ProxyDraft, page = 0): Promise<unknown> {
  const { t } = ctx.out;
  if (await notOnSale(ctx.out)) return;
  let catalog: ProxyCatalog;
  try {
    catalog = await getCatalog(spec.type);
  } catch {
    return ctx.out(t("proxy.loadFailed"), [proxyRow(t), menuRow(t)]);
  }
  const label = typeLabel(t, spec.type);

  if (!spec.country) {
    const per = 12;
    const list = catalog.countries.filter((c) => fits(`pco:${c.id}`));
    return ctx.out(t("proxy.pickCountry", { type: label }), [
      ...pairs(list.slice(page * per, page * per + per).map((c) => ({ text: c.name.slice(0, 28), callback_data: `pco:${c.id}` }))),
      ...pager(t, page, list.length > (page + 1) * per, (p) => `pcp:${p}`),
      proxyRow(t),
      menuRow(t),
    ]);
  }
  const countryName = catalog.countries.find((c) => c.id === spec.country)?.name ?? spec.country;

  if (!spec.period) {
    const periods = catalog.periods.filter((p) => fits(`ppe:${p.id}`));
    const names = await t.freeMany(periods.map((p) => p.name));
    return ctx.out(t("proxy.howLong", { type: label, country: esc(countryName) }), [
      ...pairs(periods.map((p, i) => ({ text: names[i], callback_data: `ppe:${p.id}` }))),
      proxyRow(t),
      menuRow(t),
    ]);
  }

  if (spec.type === "mobile") {
    const operators = catalog.operators?.[spec.country] ?? [];
    if (!spec.operator) {
      if (!operators.length) return ctx.out(t("proxy.noOperators", { country: esc(countryName) }), [proxyRow(t), menuRow(t)]);
      return ctx.out(t("proxy.whichOperator", { country: esc(countryName) }), [
        ...operators.filter((o) => fits(`pop:${o.id}`)).map((o) => [{ text: o.name, callback_data: `pop:${o.id}` }]),
        proxyRow(t),
        menuRow(t),
      ]);
    }
    if (spec.rotation === undefined) {
      const op = operators.find((o) => o.id === spec.operator);
      const rotations = op?.rotations ?? [{ id: 0, name: t("proxy.byLink") }];
      const names = op?.rotations ? await t.freeMany(rotations.map((r) => r.name)) : rotations.map((r) => r.name);
      return ctx.out(t("proxy.rotation"), [
        ...pairs(rotations.map((r, i) => ({ text: names[i], callback_data: `pro:${r.id}` }))),
        proxyRow(t),
        menuRow(t),
      ]);
    }
  }

  if (spec.type === "ipv6" && !spec.protocol) {
    return ctx.out(t("proxy.protocol"), [IPV6_PROTOCOLS.map((p) => ({ text: p, callback_data: `ppr:${p}` })), proxyRow(t), menuRow(t)]);
  }

  if (!spec.quantity) {
    const qtys = [1, 2, 5, 10, 20].filter((n) => n <= MAX_PROXIES_PER_ORDER);
    return ctx.out(t("proxy.howMany"), [qtys.map((n) => ({ text: String(n), callback_data: `pq:${n}` })), proxyRow(t), menuRow(t)]);
  }

  return confirmProxy(ctx, spec, countryName, catalog);
}

async function confirmProxy(ctx: Ctx, draft: ProxyDraft, countryName: string, catalog: ProxyCatalog) {
  const { t } = ctx.out;
  const spec = parseProxySpec(draft);
  if (!spec) return showProxyTypes(ctx.out);
  let total: number;
  try {
    total = await quoteProxyNgn(spec, "bot");
  } catch (err) {
    const reason = err instanceof Error ? await t.free(err.message) : t("proxy.priceFailed");
    return ctx.out(`❌ ${esc(reason)}`, [proxyRow(t), menuRow(t)]);
  }
  const period = await t.free(catalog.periods.find((p) => p.id === spec.period)?.name ?? spec.period);
  const what = t("proxy.what", { quantity: spec.quantity, type: typeLabel(t, spec.type), country: esc(countryName), period: esc(period) });
  const bal = await balanceOf(ctx.account);
  if (bal + 0.01 < total) return shortOf(ctx, what, total, bal, "px");
  return ctx.out(t("proxy.confirm", { what, total: naira(total), after: naira(bal - total) }), [
    [{ text: t("buy.button", { price: naira(total) }), callback_data: "pb", style: "success" }],
    proxyRow(t),
    menuRow(t),
  ]);
}

/** Handles every proxy button. */
export async function onProxyButton(ctx: Ctx, pending: Pending, cmd: string, a: string | undefined) {
  if (cmd === "px") return showProxyTypes(ctx.out);
  if (cmd === "pt") {
    if (!(PROXY_TYPES as readonly string[]).includes(a ?? "")) return showProxyTypes(ctx.out);
    const spec: ProxyDraft = { type: a as ProxyType };
    await save(ctx, spec);
    return nextProxyStep(ctx, spec);
  }
  const draft = await draftOf(ctx, pending);
  if (!draft) return;
  const spec: ProxyDraft = { ...draft };
  switch (cmd) {
    case "pcp":
      return nextProxyStep(ctx, spec, Number(a) || 0);
    case "pco":
      spec.country = a;
      break;
    case "ppe":
      spec.period = a;
      break;
    case "pop":
      spec.operator = a;
      break;
    case "pro":
      spec.rotation = Number(a) || 0;
      break;
    case "ppr":
      spec.protocol = a === "SOCKS5" ? "SOCKS5" : "HTTPS";
      break;
    case "pq":
      spec.quantity = Math.min(MAX_PROXIES_PER_ORDER, Math.max(1, Number(a) || 1));
      break;
    case "pb":
      return buyProxy(ctx, spec);
  }
  await save(ctx, spec);
  return nextProxyStep(ctx, spec);
}

async function buyProxy(ctx: Ctx, draft: ProxyDraft) {
  const { account, chatId, out } = ctx;
  const { t } = out;
  const spec = parseProxySpec(draft);
  if (!spec) return showProxyTypes(out);
  if (await isUserSuspended(account.userId)) return out(esc(await t.free(SUSPENDED_MESSAGE)), menuButton(t));
  if (!(await claimPurchase(account.telegramId))) return;
  await out(t("proxy.ordering"));
  const r = await placeProxyOrder(account.userId, spec, { channel: "bot" }).finally(() => setPending(account.telegramId, null));
  if (!r.ok) return send(chatId, `❌ ${esc(await t.free(r.error))}`, [proxyRow(t), menuRow(t)]);
  return send(chatId, t("proxy.ordered"), [
    [{ text: t("proxy.checkReady"), callback_data: `po:${r.data.id}`, style: "primary" }],
    menuRow(t),
  ]);
}

/** A proxy order's status, with the proxies (ip:port:login:password) once issued. */
export async function showProxyOrder(ctx: Ctx, id: string) {
  const { t } = ctx.out;
  const o = (await getProxyOrders(ctx.account.userId)).find((r) => r.id === id);
  if (!o) return ctx.out(t("proxy.notFound"), menuButton(t));
  const head = `🌐 ${o.quantity} × ${typeLabel(t, asType(o.proxyType))} · ${esc(o.country)} · ${esc(await t.free(o.period))}`;
  if (o.status !== "active") {
    const note = o.status === "processing" ? t("proxy.settingUp") : esc(await t.free(o.status));
    return ctx.out(`${head}\n${note}`, [[{ text: t("proxy.checkAgain"), callback_data: `po:${id}` }], menuRow(t)]);
  }
  const expires = o.expiresAt ? `\n${t("proxy.validUntil", { date: formatDate(new Date(o.expiresAt), t.lang) })}` : "";
  await ctx.out(`${head}\n${t("proxy.ready")}${expires}\n\n${t("proxy.format")}`);
  await sendBlocks((text) => send(ctx.chatId, text), credentialLines(o).join("\n"), esc);
  return send(ctx.chatId, t("proxy.saved", { orders: t("menu.orders") }), [menuRow(t)]);
}

function formatDate(d: Date, lang: string): string {
  const opts = { day: "numeric", month: "short", year: "numeric" } as const;
  try {
    return d.toLocaleDateString(localeOf(lang), opts);
  } catch {
    return d.toLocaleDateString("en-GB", opts);
  }
}
