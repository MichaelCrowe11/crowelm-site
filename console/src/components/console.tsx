"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Composer } from "./composer";
import { Lockup } from "./lockup";
import { MessageView } from "./message-view";
import { SpendMeter } from "./spend-meter";
import { ThemeToggle } from "./theme-toggle";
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
   * answer streams rather than appearing after it. On completion the
   * conversation is refetched — the persisted message carries the reconciled
   * usage, and the server is the authority on it.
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
      <nav className="sidebar" aria-label="Conversations">
        <div className="side-head">
          <Lockup className="lockup" />
          <div className="side-org mono-cap">{orgName}</div>
        </div>

        <button type="button" className="side-new" onClick={startNew}>
          <span aria-hidden="true">+</span> New conversation
        </button>

        <div className="drawer">
          {conversations.length > 0 && (
            <div className="drawer-head mono-cap">Sessions</div>
          )}
          <div className="sess-list">
            {conversations.map((conversation) => (
              <div
                key={conversation.id}
                className={`sess-row${conversation.id === activeId ? " current" : ""}`}
              >
                <button
                  type="button"
                  className="sess-main"
                  onClick={() => selectConversation(conversation.id)}
                  aria-current={conversation.id === activeId}
                >
                  <div className="sess-title">{conversation.title ?? "Untitled"}</div>
                  <div className="sess-when">{relative(conversation.updatedAt)}</div>
                </button>
                <button
                  type="button"
                  className="sess-del"
                  onClick={() => deleteConversation(conversation.id)}
                  aria-label={`Delete ${conversation.title ?? "conversation"}`}
                >
                  del
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="side-foot">
          <SpendMeter spend={spend} />
          <div className="side-links">
            <a className="side-link" href="/admin">
              keys · policy · usage
            </a>
            <ThemeToggle />
          </div>
        </div>
      </nav>

      <main className="main">
        <div className="transcript">
          <div className="transcript-inner">
            {empty ? (
              <Welcome lanes={lanes} active={lane} onPick={setLane} />
            ) : (
              <>
                {messages.map((message) => (
                  <MessageView
                    key={message.id}
                    message={message}
                    branch={branches[message.id]}
                    onSwitchBranch={switchBranch}
                    onRegenerate={message.role === "assistant" ? regenerate : undefined}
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

function Welcome({
  lanes,
  active,
  onPick,
}: {
  lanes: Lane[];
  active: LaneId;
  onPick: (id: LaneId) => void;
}) {
  return (
    <div className="welcome">
      <Lockup className="welcome-lockup" />
      <h1>Five lanes, one interface.</h1>
      <p>
        Each lane is tuned to a job rather than a vendor. Every turn shows what it
        cost and which endpoint served it, and every request is checked against
        this organization&rsquo;s spend cap and data-handling policy before it
        leaves the gateway.
      </p>

      <div className="lane-chips">
        {lanes.map((l) => (
          <button
            key={l.id}
            type="button"
            className="lane-chip"
            data-lane={l.id}
            aria-pressed={l.id === active}
            onClick={() => onPick(l.id)}
          >
            <span className="lane-dot" aria-hidden="true" />
            <b>{l.name}</b>
            <small>{l.summary}</small>
            <span className="resolves">{l.resolvesTo ?? "—"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * A refused request is not a crash, and the refusals that matter are not the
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

function relative(iso: string): string {
  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
