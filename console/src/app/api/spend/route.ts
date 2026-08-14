import { NextResponse } from "next/server";
import { currentContext, spendStore } from "@/lib/context";

/** Current period spend for the caller's org — the figure behind the meter. */
export async function GET() {
  const ctx = currentContext();
  const store = spendStore();
  const [state, entries] = await Promise.all([
    store.getState(ctx.orgId),
    store.entries(ctx.orgId),
  ]);

  const costUsd = entries.reduce((n, e) => n + e.costUsd, 0);
  const billedUsd = entries.reduce((n, e) => n + e.billedUsd, 0);

  return NextResponse.json({
    state,
    // cost vs billed side by side is margin per client, straight out of the
    // ledger — the reporting §5.2 calls out as the thing Open WebUI cannot give.
    totals: {
      requests: entries.length,
      costUsd,
      billedUsd,
      marginUsd: billedUsd - costUsd,
    },
  });
}
