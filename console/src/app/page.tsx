import { Console } from "@/components/console";
import { conversationStore, currentContext, spendStore } from "@/lib/context";
import { LANES } from "@/lib/lanes";

export const dynamic = "force-dynamic";

/**
 * The console shell is a server component: it reads the caller's org, their
 * conversations, and current spend on the server and hands them to the chat
 * surface as initial state. Only the chat surface itself is a client component,
 * because only it needs a stream buffer and a composer draft.
 */
export default async function Page() {
  const ctx = currentContext();
  const [conversations, spend] = await Promise.all([
    conversationStore().listConversations(ctx.orgId, ctx.userId),
    spendStore().getState(ctx.orgId),
  ]);

  return (
    <Console
      orgName={ctx.orgName}
      lanes={LANES}
      initialConversations={conversations}
      initialSpend={spend}
    />
  );
}
