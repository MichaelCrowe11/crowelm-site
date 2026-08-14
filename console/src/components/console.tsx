"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Composer } from "./composer";
import { MessageView } from "./message-view";
import { SpendMeter } from "./spend-meter";
import type { BranchPoint } from "@/lib/store";
import { parseStream } from "@/lib/stream-protocol";
import type {
  Conversation,
  GatewayErrorCode,
  Lane,
  LaneId,
  Message,
  Provenance,
  SpendState,
} from "@/lib/types";

interface Props {
  orgName: string;
  lanes: Lane[];
  initialConversations: Conversation[];
  initialSpend: SpendState;
}

interface StreamingState {
  messageId: string;
  text: string;
  provenance: Provenance | null;
}

export function Console({ orgName, lanes, initialConversations, initialSpend }: Props) {
  const [conversations, setConversations] = useState(initialConversations);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [branches, setBranches] = useState<Record<string, BranchPoint>>({});
  const [spend, setSpend] = useState(initialSpend);
  const [lane, setLane] = useState<LaneId>("crowelm-core");
  const [streaming, setStreaming] = useState<StreamingState | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);

  const abort = useRef<AbortController | null>(null);
  const threadEnd = useRef<HTMLDivElement>(null);

  useEffect(() => {
    threadEnd.current?.scrollIntoView({ block: "end" });
  }, [messages, streaming?.text]);

  const loadConversation = useCallback(async (id: string, leaf?: string) => {
    const url = leaf
      ? `/api/conversations/${id}?leaf=${encodeURIComponent(leaf)}`
      : `/api/conversations/${id}`;
    const response = await fetch(url);
    if (!response.ok) return;
    const data = await response.json();
    setMessages(data.messages);
    setBranches(data.branches ?? {});
  }, []);

  const refreshConversations = useCallback(async () => {
    const response = await fetch("/api/conversations");
    if (response.ok) setConversations((await response.json()).conversations);
  }, []);

  function startNew() {
    abort.current?.abort();
    setActiveId(null);
    setMessages([]);
    setBranches({});
    setStreaming(null);
    setError(null);
  }

  async function selectConversation(id: string) {
    abort.current?.abort();
    setStreaming(null);
    setError(null);
    setActiveId(id);
    await loadConversation(id);
  }

  async function deleteConversation(id: string) {
    await fetch(`/api/conversations/${id}`, { method: "DELETE" });
    if (activeId === id) startNew();
    await refreshConversations();
  }

  /**
   * Run one turn and consume the event stream.
   *
   * `meta` arrives before the first token, so provenance is on screen while the
   * answer is still streaming rather than appearing after it lands. On
   * completion the conversation is refetched, because the persisted message
   * carries the reconciled usage and the server is the authority on it.
   */
  async function runTurn(conversationId: string, body: Record<string, unknown>) {
    const controller = new AbortController();
    abort.current = controller;
    setError(null);

    try {
      const response = await fetch(`/api/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ laneId: lane, ...body }),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        const detail = await response.json().catch(() => ({}));
        setError({ code: "request", message: detail.error ?? "Request failed." });
        return;
      }

      for await (const event of parseStream(response.body)) {
        switch (event.type) {
          case "meta":
            setStreaming({
              messageId: event.messageId,
              text: "",
              provenance: event.provenance,
            });
            setSpend(event.spend);
            break;
          case "delta":
            setStreaming((prev) =>
              prev ? { ...prev, text: prev.text + event.text } : prev,
            );
            break;
          case "usage":
            setSpend(event.spend);
            break;
          case "error":
            setError({ code: event.code, message: event.message });
            break;
        }
      }
    } catch (cause) {
      // An abort is a user action, not a failure.
      if (!(cause instanceof DOMException && cause.name === "AbortError")) {
        setError({
          code: "network",
          message: cause instanceof Error ? cause.message : "Stream interrupted.",
        });
      }
    } finally {
      abort.current = null;
      setStreaming(null);
      await loadConversation(conversationId);
      await refreshConversations();
    }
  }

  async function send(text: string) {
    let conversationId = activeId;

    if (!conversationId) {
      const created = await fetch("/api/conversations", { method: "POST" });
      if (!created.ok) {
        setError({ code: "request", message: "Could not start a conversation." });
        return;
      }
      conversationId = ((await created.json()).conversation as Conversation).id;
      setActiveId(conversationId);
    }

    const parentId = messages.length ? messages[messages.length - 1]!.id : null;

    // Show the user's turn immediately; the server's copy replaces it on reload.
    setMessages((prev) => [
      ...prev,
      {
        id: `pending-${Date.now()}`,
        conversationId: conversationId!,
        parentId,
        role: "user",
        content: [{ type: "text", text }],
        laneId: lane,
        modelId: null,
        usage: null,
        provenance: null,
        finishReason: null,
        createdAt: new Date().toISOString(),
      },
    ]);

    await runTurn(conversationId, { text, parentId });
  }

  async function regenerate(assistant: Message) {
    if (!activeId || !assistant.parentId) return;
    await runTurn(activeId, { regenerateFrom: assistant.parentId });
  }

  async function switchBranch(siblingId: string) {
    if (activeId) await loadConversation(activeId, siblingId);
  }

  const empty = messages.length === 0 && !streaming;

  return (
    <div className="shell">
      <nav className="rail" aria-label="Conversations">
        <div className="rail-head">
          <span className="wordmark">
            Crowe<i>LM</i>
          </span>
          <div className="rail-org">{orgName}</div>
        </div>

        <button type="button" className="new-chat" onClick={startNew}>
          <span aria-hidden="true">+</span> New conversation
        </button>

        <div className="rail-list">
          {conversations.length > 0 && <div className="rail-section">Recent</div>}
          {conversations.map((conversation) => (
            <div key={conversation.id} className="conv" aria-current={conversation.id === activeId}>
              <button
                type="button"
                onClick={() => selectConversation(conversation.id)}
                style={{
                  flex: 1,
                  textAlign: "left",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {conversation.title ?? "Untitled"}
              </button>
              <button
                type="button"
                className="conv-delete"
                onClick={() => deleteConversation(conversation.id)}
                aria-label={`Delete ${conversation.title ?? "conversation"}`}
              >
                ×
              </button>
            </div>
          ))}
        </div>

        <div className="rail-foot">
          <SpendMeter spend={spend} />
          <a className="disclose" href="/admin" style={{ display: "inline-block", marginTop: 12 }}>
            keys, policy &amp; usage
          </a>
        </div>
      </nav>

      <main className="main">
        <div className="thread">
          <div className="thread-inner">
            {empty ? (
              <EmptyState lanes={lanes} onPick={(id) => setLane(id)} active={lane} />
            ) : (
              <>
                {messages.map((message) => (
                  <MessageView
                    key={message.id}
                    message={message}
                    branch={branches[message.id]}
                    onSwitchBranch={switchBranch}
                    onRegenerate={
                      message.role === "assistant" ? regenerate : undefined
                    }
                  />
                ))}

                {streaming && (
                  <MessageView
                    streaming
                    message={{
                      id: streaming.messageId,
                      conversationId: activeId ?? "",
                      parentId: null,
                      role: "assistant",
                      content: [{ type: "text", text: streaming.text }],
                      laneId: lane,
                      modelId: streaming.provenance?.modelId ?? null,
                      usage: null,
                      provenance: streaming.provenance,
                      finishReason: null,
                      createdAt: new Date().toISOString(),
                    }}
                  />
                )}
              </>
            )}

            {error && <GatewayErrorPanel error={error} />}
            <div ref={threadEnd} />
          </div>
        </div>

        <Composer
          lanes={lanes}
          lane={lane}
          onLaneChange={setLane}
          onSend={send}
          onStop={() => abort.current?.abort()}
          streaming={streaming !== null}
          spend={spend}
        />
      </main>
    </div>
  );
}

function EmptyState({
  lanes,
  active,
  onPick,
}: {
  lanes: Lane[];
  active: LaneId;
  onPick: (id: LaneId) => void;
}) {
  return (
    <div className="empty">
      <div className="overline">CroweLM Console</div>
      <h1>
        Five lanes, one <i>interface.</i>
      </h1>
      <p>
        Each lane is tuned to a job rather than a vendor. Every turn shows what it
        cost and which endpoint served it, and every request is checked against
        this organization&rsquo;s spend cap and data-handling policy before it
        leaves the gateway.
      </p>

      <div className="lane-table">
        {lanes.map((l) => (
          <button
            key={l.id}
            type="button"
            className="lane-row"
            onClick={() => onPick(l.id)}
            aria-pressed={l.id === active}
          >
            <div>
              <h3>{l.name}</h3>
              <code>{l.id}</code>
            </div>
            <p>{l.summary}</p>
            <small>{l.badge}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * A refused request is not a crash, and the two refusals that matter are not the
 * same conversation with the user: one is about money, the other is a
 * contractual guarantee doing its job.
 */
function GatewayErrorPanel({ error }: { error: { code: string; message: string } }) {
  const title = TITLES[error.code as GatewayErrorCode] ?? "Request failed";
  return (
    <div className="gateway-error" role="alert">
      <span className="code">{error.code}</span>
      <h4>{title}</h4>
      <p>{error.message}</p>
    </div>
  );
}

const TITLES: Record<GatewayErrorCode, string> = {
  unauthorized: "The gateway rejected this credential",
  "spend-cap-reached": "Spend cap reached",
  "no-compliant-endpoint": "No endpoint satisfies this organization's data policy",
  "lane-not-available": "Lane not available",
  "upstream-error": "The provider returned an error",
};
