import { NextResponse } from "next/server";
import { currentContext } from "@/lib/context";
import { getPolicy, putPolicy, type OrgPolicyShape } from "@/lib/gateway-client";

export const dynamic = "force-dynamic";

export async function GET() {
  const ctx = currentContext();
  return NextResponse.json(await getPolicy(ctx.orgId));
}

export async function PUT(request: Request) {
  const ctx = currentContext();
  const body = (await request.json()) as Partial<OrgPolicyShape>;

  // Only the fields the admin surface actually edits are forwarded. Passing the
  // body through wholesale would let a crafted request set orgId or
  // policyVersion, and the version is the thing routing_log rows are keyed to.
  const patch: Partial<OrgPolicyShape> = {};
  if (typeof body.requireZeroRetention === "boolean") {
    patch.requireZeroRetention = body.requireZeroRetention;
  }
  if (typeof body.allowTrainingUse === "boolean") {
    patch.allowTrainingUse = body.allowTrainingUse;
  }
  if (Array.isArray(body.allowedProviders)) {
    patch.allowedProviders = body.allowedProviders.filter(
      (p): p is string => typeof p === "string",
    );
  }
  if (body.dataResidency === "us" || body.dataResidency === "eu" || body.dataResidency === null) {
    patch.dataResidency = body.dataResidency;
  }

  return NextResponse.json(await putPolicy(ctx.orgId, patch));
}
