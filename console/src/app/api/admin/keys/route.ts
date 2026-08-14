import { NextResponse } from "next/server";
import { currentContext } from "@/lib/context";
import { createKey, listKeys } from "@/lib/gateway-client";

export const dynamic = "force-dynamic";

export async function GET() {
  const ctx = currentContext();
  return NextResponse.json(await listKeys(ctx.orgId));
}

export async function POST(request: Request) {
  const ctx = currentContext();
  const body = (await request.json().catch(() => ({}))) as { name?: string };
  const issued = await createKey(ctx.orgId, body.name?.trim() || "Untitled key");
  // Passed straight through and never written down here either — the console is
  // as incapable of recovering this key as the gateway is.
  return NextResponse.json(issued, { status: 201 });
}
