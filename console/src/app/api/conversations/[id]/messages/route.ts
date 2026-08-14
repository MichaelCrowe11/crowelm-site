import { NextResponse } from "next/server";
import { conversationStore, currentContext } from "@/lib/context";
import { chat } from "@/lib/gateway-client";
import { deriveTitle } from "@/lib/store";
import { encodeEvent, type StreamEvent } from "@/lib/stream-protocol";
import type {
  ContentBlock,
  FinishReason,
  LaneId,
  Message,
  Provenance,
  Usage,
} from "@/lib/types";

export const dynamic = "force-dynamic";

const LANE_IDS: LaneId[] = [
  "crowelm-apex",
  "crowelm-core",
  "crowelm-code",
  "crowelm-reason",
  "crowelm-flash",
];

interface Body {
  laneId: string;
  /** New turn: the user's text. Required unless `regenerateFrom` is set. */
  text?: string;
  parentId?: string | null;
  /**
   * Re-answer an existing user message instead of adding a new one. The new
   * assistant turn attaches under the same parent, so the two become siblings
   * rather than one overwriting the other.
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
  if (!LANE_IDS.includes(body.laneId as LaneId)) {
    return NextResponse.json({ error: `Unknown lane "${body.laneId}"` }, { status: 400 });
  }
  const laneId = body.laneId as LaneId;

  let userMessage: Message;

  if (body.regenerateFrom) {
    const found = (await store.listMessages(id)).find((m) => m.id === body.regenerateFrom);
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
    role: m.role === "assistant" ? ("assistant" as const) : ("user" as const),
    content: textOf(m.content),
  }));

  const assistantId = crypto.randomUUID();
  const events = chat({
    orgId: ctx.orgId,
    laneId,
    messages: history,
    maxTokens: body.maxTokens ?? 2048,
    signal: request.signal,
    messageId: assistantId,
  });

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // Accumulated so the assistant turn is persisted even if the client goes
      // away mid-stream. §9: a closed tab must not lose a long response.
      let provenance: Provenance | null = null;
      let usage: Usage | null = null;
      let finishReason: FinishReason = "error";
      let buffer = "";
      let sawMeta = false;
      let clientGone = false;

      const send = (event: StreamEvent) => {
        if (clientGone) return;
        try {
          controller.enqueue(encoder.encode(encodeEvent(event)));
        } catch {
          // The client hung up. Keep consuming so the gateway stream drains and
          // its reservation reconciles rather than waiting for the sweeper.
          clientGone = true;
        }
      };

      try {
        for await (const event of events) {
          switch (event.type) {
            case "meta":
              sawMeta = true;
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
        // A refused request never reached a model, so there is no assistant
        // turn to record — persisting an empty one would leave a blank bubble
        // in the thread and a dead parent for any later branch.
        if (sawMeta) {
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

function textOf(blocks: ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}
