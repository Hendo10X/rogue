import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-route";
import { languageByCode } from "@/lib/i18n/languages";
import { translateLanguage, translationEnabled, translationStatus } from "@/lib/telegram-bot/i18n";

export const dynamic = "force-dynamic";
// One language per request: a few Groq calls, waiting out its rate limit.
export const maxDuration = 60;

// GET — how far each language of the bot is translated.
export async function GET() {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await translationStatus());
}

// POST { lang } — translates whatever that language is still missing. The admin page calls it once per language.
export async function POST(req: NextRequest) {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!translationEnabled()) return NextResponse.json({ error: "Add GROQ_API_KEY in Vercel first." }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { lang?: unknown } | null;
  const lang = typeof body?.lang === "string" ? languageByCode(body.lang)?.code : undefined;
  if (!lang || lang === "en") return NextResponse.json({ error: "Unknown language" }, { status: 400 });
  const { missing } = await translateLanguage(lang, 50_000);
  return NextResponse.json({ lang, missing });
}
