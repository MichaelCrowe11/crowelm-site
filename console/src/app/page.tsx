import { Console } from "@/components/console";
import { conversationStore, currentContext } from "@/lib/context";
import { fetchLanes, fetchUsage, GatewayUnreachable } from "@/lib/gateway-client";

export const dynamic = "force-dynamic";

/**
 * The console shell is a server component: it reads the caller's org, their
 * conversations, and the lane catalog and spend state from the gateway, then
 * hands them to the chat surface as initial state. Only the chat surface is a
 * client component, because only it needs a stream buffer and a composer draft.
 */
export default async function Page() {
  const ctx = currentContext();

  const conversations = await conversationStore().listConversations(
    ctx.orgId,
    ctx.userId,
  );

  try {
    const [lanes, usage] = await Promise.all([
      fetchLanes(ctx.orgId),
      fetchUsage(ctx.orgId),
    ]);

    return (
      <Console
        orgName={ctx.orgName}
        lanes={lanes}
        initialConversations={conversations}
        initialSpend={usage.spend}
      />
    );
  } catch (cause) {
    // The console cannot invent a lane catalog or a spend cap — both belong to
    // the gateway. Without it there is nothing honest to render, so say so
    // plainly rather than showing an interface that would silently lie about
    // what it costs.
    if (cause instanceof GatewayUnreachable) {
      return <GatewayDown message={cause.message} />;
    }
    throw cause;
  }
}

function GatewayDown({ message }: { message: string }) {
  return (
    <main className="transcript">
      <div className="transcript-inner">
        <div className="welcome">
          <div className="mono-cap">CroweLM</div>
          <h1>
            The gateway is <i>unreachable.</i>
          </h1>
          <p>
            Every request goes through the CroweLM Gateway so that spend caps and
            data-handling policy have one place to be enforced. The console holds
            neither, so it cannot answer anything on its own.
          </p>
          <div className="gateway-error" style={{ marginTop: 28 }}>
            <span className="code">gateway unreachable</span>
            <p>{message}</p>
          </div>
        </div>
      </div>
    </main>
  );
}
