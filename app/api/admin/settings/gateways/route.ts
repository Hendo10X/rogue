import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifyAdminSession } from "@/lib/admin-auth";
import { GATEWAYS, gatewayConfigured, getGatewaysOff, isGatewayId, setGatewaysOff } from "@/lib/payment-gateways";

export const dynamic = "force-dynamic";

async function requireAdmin() {
  const token = (await cookies()).get("admin_session")?.value;
  return token ? verifyAdminSession(token) : null;
}

async function listing() {
  const off = new Set(await getGatewaysOff());
  return GATEWAYS.map((g) => ({ ...g, on: !off.has(g.id), configured: gatewayConfigured(g.id) }));
}

export async function GET() {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ gateways: await listing() });
}

/** { id, on }: switch one gateway on or off. */
export async function PUT(req: NextRequest) {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { id?: unknown; on?: unknown } | null;
  if (!body || !isGatewayId(body.id) || typeof body.on !== "boolean") {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const off = new Set(await getGatewaysOff());
  if (body.on) off.delete(body.id);
  else off.add(body.id);
  await setGatewaysOff([...off]);
  return NextResponse.json({ gateways: await listing() });
}
