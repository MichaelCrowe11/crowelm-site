import { NextResponse } from "next/server";
import { currentContext } from "@/lib/context";
import { fetchUsage, GatewayUnreachable } from "@/lib/gateway-client";

/**
 * Current-period spend for the caller's org.
 *
 * A proxy, not a calculation — the gateway holds the ledger and is the only
 * thing that may answer this. Cost and billed come back side by side, which is
 * margin per client from a single query (§5.2).
 */
export async function GET() {
  const ctx = currentContext();
  try {
    return NextResponse.json(await fetchUsage(ctx.orgId));
  } catch (cause) {
    if (cause instanceof GatewayUnreachable) {
      return NextResponse.json({ error: cause.message }, { status: 503 });
    }
    throw cause;
  }
}
