import { NextResponse } from "next/server";
import { currentContext } from "@/lib/context";
import { revokeKey } from "@/lib/gateway-client";

export const dynamic = "force-dynamic";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const ctx = currentContext();
  // The gateway scopes the revoke to the org itself, so a key id from another
  // tenant cannot be revoked by guessing it here.
  return NextResponse.json(await revokeKey(ctx.orgId, id));
}
