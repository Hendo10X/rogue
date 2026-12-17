import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { auth } from "@/utils/auth";
import { otpOnSale } from "@/lib/otp/settings";
import { pricedOptions } from "@/lib/otp/options";

export const dynamic = "force-dynamic";

// GET ?country=us&app=whatsapp — the different prices this app's numbers are on sale at.
export async function GET(req: NextRequest) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await otpOnSale())) return NextResponse.json({ error: "OTP numbers aren't available right now." }, { status: 503 });
  const country = req.nextUrl.searchParams.get("country")?.trim();
  const app = req.nextUrl.searchParams.get("app")?.trim();
  if (!country || !app) return NextResponse.json({ error: "Pick a country and an app." }, { status: 400 });
  try {
    return NextResponse.json({ options: (await pricedOptions(country, app)).map((o) => o.option) });
  } catch (err) {
    console.error("[OTP] options failed", country, app, err);
    return NextResponse.json({ error: "We couldn't load the prices for this app. Please try again." }, { status: 502 });
  }
}
