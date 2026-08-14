import { NextResponse } from "next/server";
import { conversationStore, currentContext, spendStore } from "@/lib/context";
import { dispatch } from "@/lib/gateway/dispatch";
import { isLaneId } from "@/lib/lanes";
import { deriveTitle } from "@/lib/store";
import { encodeEvent, type StreamEvent } from "@/lib/stream-protocol";
import type { ContentBlock, FinishReason, Message, Provenance, Usage } from "@/lib/types";

export const dynamic = "force-dynamic";

interface Body {
  laneId: string;
  /** New turn: the user's text. Required unless `regenerateFrom` is set. */
  text?: string;
  /** Parent to attach the new user message under. */
  parentId?: string | null;
  /**
   * Re-answer an existing user message instead of adding a new one.
   *
   * The new assistant turn attaches under the same parent as the previous one,
   * so the two become siblings rather than one overwriting the other. This is
   * the whole reason `messages.parentId` is normalized — regenerate is a tree
   * operation, and it is free once the tree exists.
   */
  regenerateFrom?: string;
  maxTokens?: number;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const ctx = currentContext();
  const store = conversationStore();

  const conversation = await store.getConversation(id);
  if (!conversation || conversation.orgId !== ctx.orgId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const body = (await request.json()) as Body;
  if (!isLaneId(body.laneId)) {
    return NextResponse.json({ error: `Unknown lane "${body.laneId}"` }, { status: 400 });
  }
  // Bound to a const so the narrowing survives the awaits below.
  const laneId = body.laneId;

  let userMessage: Message;

  if (body.regenerateFrom) {
    const found = (await store.listMessages(id)).find(
      (m) => m.id === body.regenerateFrom,
    );
    if (!found || found.role !== "user") {
      return NextResponse.json(
        { error: "regenerateFrom must name a user message in this conversation" },
        { status: 400 },
      );
    }
    userMessage = found;
  } else {
    const text = (body.text ?? "").trim();
    if (!text) {
      return NextResponse.json({ error: "Message text is required" }, { status: 400 });
    }
    userMessage = {
      id: crypto.randomUUID(),
      conversationId: id,
      parentId: body.parentId ?? null,
      role: "user",
      content: [{ type: "text", text }],
      laneId,
      modelId: null,
      usage: null,
      provenance: null,
      finishReason: null,
      createdAt: new Date().toISOString(),
    };
    await store.appendMessage(userMessage);

    if (!conversation.title) {
      await store.renameConversation(id, deriveTitle(text));
    }
  }

  // History is the active path down to the answering message, not every row in
  // the conversation — sibling branches are alternatives, not context.
  const existing = await store.listMessages(id);
  const history = ancestryOf(existing, userMessage.id).map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const events = dispatch(
    {
      requestId: crypto.randomUUID(),
      orgId: ctx.orgId,
      userId: ctx.userId,
      laneId,
      history,
      maxTokens: body.maxTokens ?? 2048,
      policy: ctx.policy,
      markupPct: ctx.markupPct,
      signal: request.signal,
    },
    { spend: spendStore(), newId: () => crypto.randomUUID() },
  );

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // Accumulated so the assistant turn can be persisted even if the client
      // goes away mid-stream. §9: a closed tab must not lose a long response.
      let assistantId: string | null = null;
      let provenance: Provenance | null = null;
      let usage: Usage | null = null;
      let finishReason: FinishReason = "error";
      let buffer = "";
      let clientGone = false;

      const send = (event: StreamEvent) => {
        if (clientGone) return;
        try {
          controller.enqueue(encoder.encode(encodeEvent(event)));
        } catch {
          // The client hung up. Keep consuming so the generator reaches its
          // finally block, reconciles the reservation, and settles the ledger.
          clientGone = true;
        }
      };

      try {
        for await (const event of events) {
          switch (event.type) {
            case "meta":
              assistantId = event.messageId;
              provenance = event.provenance;
              break;
            case "delta":
              buffer += event.text;
              break;
            case "usage":
              usage = event.usage;
              break;
            case "done":
              finishReason = event.finishReason;
              break;
          }
          send(event);
        }
      } finally {
        if (assistantId) {
          const content: ContentBlock[] = [{ type: "text", text: buffer }];
          await store.appendMessage({
            id: assistantId,
            conversationId: id,
            parentId: userMessage.id,
            role: "assistant",
            content,
            laneId,
            modelId: provenance?.modelId ?? null,
            usage,
            provenance,
            finishReason,
            createdAt: new Date().toISOString(),
          });
        }
        if (!clientGone) controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}

/** Ancestors of `leafId`, root first, including the leaf itself. */
function ancestryOf(messages: Message[], leafId: string): Message[] {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const chain: Message[] = [];
  let cursor = byId.get(leafId);
  while (cursor) {
    chain.unshift(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return chain;
}
