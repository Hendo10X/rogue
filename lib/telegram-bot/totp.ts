import { extractSecret, secondsLeft, totp } from "@/lib/totp";
import { esc } from "./api";
import { setPending } from "./accounts";
import { fits, menuRow, type Ctx, type Out } from "./ui";

/**
 * 2FA codes, like Tools → 2FA codes on the website: send the 2FA secret from a
 * log (or an otpauth:// link) and get the current 6-digit login code. The
 * secret is only used to work out the code; nothing is saved.
 */

export async function askTotp(ctx: Ctx) {
  await setPending(ctx.account.telegramId, { kind: "totp" });
  const { t } = ctx.out;
  return ctx.out(t("totp.ask"), [menuRow(t)]);
}

export async function gotTotpSecret(ctx: Ctx, text: string) {
  const secret = extractSecret(text);
  if (!secret) {
    const { t } = ctx.out;
    return ctx.out(t("totp.bad"), [menuRow(t)]);
  }
  await setPending(ctx.account.telegramId, null);
  return showTotpCode(ctx.out, secret);
}

/** The current code (and the next one when it's about to change). */
export async function showTotpCode(out: Out, secret: string) {
  const { t } = out;
  const left = secondsLeft();
  const code = await totp(secret);
  const next = left <= 8 ? await totp(secret, Date.now() + 30_000) : null;
  const spaced = (c: string) => `${c.slice(0, 3)} ${c.slice(3)}`;
  const refresh = `tf:${secret}`;
  return out(
    [
      t("totp.code", { code: esc(spaced(code)) }),
      next ? t("totp.leftNext", { seconds: left, next: esc(spaced(next)) }) : t("totp.left", { seconds: left }),
      "",
      t("totp.tip"),
    ].join("\n"),
    [
      // The secret rides in the button so "New code" works without saving it anywhere.
      ...(fits(refresh) ? [[{ text: t("totp.new"), callback_data: refresh, style: "primary" as const }]] : []),
      [{ text: t("totp.another"), callback_data: "tk" }],
      menuRow(t),
    ],
  );
}
