import { AdminView } from "@/components/admin-view";
import { currentContext } from "@/lib/context";
import {
  fetchUsage,
  getPolicy,
  listKeys,
  GatewayUnreachable,
} from "@/lib/gateway-client";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const ctx = currentContext();

  try {
    const [keys, policy, usage] = await Promise.all([
      listKeys(ctx.orgId),
      getPolicy(ctx.orgId),
      fetchUsage(ctx.orgId),
    ]);

    return (
      <AdminView
        orgName={ctx.orgName}
        initialKeys={keys.keys}
        initialPolicy={policy.policy}
        spend={usage.spend}
        totals={usage.totals}
      />
    );
  } catch (cause) {
    if (cause instanceof GatewayUnreachable) {
      return (
        <main className="transcript">
          <div className="transcript-inner">
            <div className="welcome">
              <div className="mono-cap">Admin</div>
              <h1>
                The gateway is <i>unreachable.</i>
              </h1>
              <div className="gateway-error" style={{ marginTop: 24 }}>
                <span className="code">gateway unreachable</span>
                <p>{cause.message}</p>
              </div>
            </div>
          </div>
        </main>
      );
    }
    throw cause;
  }
}
