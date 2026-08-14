"use client";

import { useState } from "react";
import { money } from "./spend-meter";
import { renderMarkdown } from "@/lib/markdown";
import type { BranchPoint } from "@/lib/store";
import type { ContentBlock, Message, Provenance, Usage } from "@/lib/types";

interface Props {
  message: Message;
  branch?: BranchPoint;
  streaming?: boolean;
  onSwitchBranch?: (siblingId: string) => void;
  onRegenerate?: (message: Message) => void;
}

/**
 * A turn, laid out the way Crowe Logic Desktop lays one out: a small avatar
 * column, then a body bounded on the left by a rail in the lane's colour.
 *
 * The rail is what makes provenance work visually — the routing dot hangs off
 * it, so "which endpoint answered this" reads as a marker on the turn rather
 * than a caption bolted underneath.
 */
export function MessageView({
  message,
  branch,
  streaming,
  onSwitchBranch,
  onRegenerate,
}: Props) {
  const isAssistant = message.role === "assistant";
  const text = textOf(message.content);

  return (
    <article
      className={`msg ${isAssistant ? "assistant" : "user"}`}
      data-lane={message.laneId ?? undefined}
    >
      <div className="who">
        {isAssistant ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="mark" src="/brand/crowe-logic-mark.svg" alt="CroweLM" />
        ) : (
          <div className="u" aria-hidden="true">
            You
          </div>
        )}
      </div>

      <div className="body">
        {/*
          Streaming output is announced politely, not assertively: an assertive
          region would interrupt a screen reader on every token.
        */}
        <div
          className="said"
          aria-live={streaming ? "polite" : "off"}
          aria-busy={streaming || undefined}
        >
          {isAssistant ? (
            <>
              {renderMarkdown(text)}
              {streaming && <span className="caret" aria-hidden="true" />}
            </>
          ) : (
            <p style={{ whiteSpace: "pre-wrap" }}>{text}</p>
          )}
        </div>

        {isAssistant && !streaming && (
          <RouteCard
            usage={message.usage}
            provenance={message.provenance}
            branch={branch}
            text={text}
            onSwitchBranch={onSwitchBranch}
            onRegenerate={onRegenerate ? () => onRegenerate(message) : undefined}
          />
        )}
      </div>
    </article>
  );
}

/**
 * What it cost and who served it, on the rail.
 *
 * Cost comes from the reconciled ledger entry rather than an estimate;
 * provenance is the same record written to `routing_log`, which is the artifact
 * a client is handed when they ask to be shown their data never touched a
 * training-eligible endpoint.
 */
function RouteCard({
  usage,
  provenance,
  branch,
  text,
  onSwitchBranch,
  onRegenerate,
}: {
  usage: Usage | null;
  provenance: Provenance | null;
  branch?: BranchPoint;
  text: string;
  onSwitchBranch?: (id: string) => void;
  onRegenerate?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!usage && !provenance) return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard access can be refused; silently leaving the label alone is a
      // better outcome than an error toast for a copy button.
    }
  }

  return (
    <>
      <div className="routecard">
        {provenance && <span>{provenance.modelId}</span>}

        {provenance && (
          <span
            className="rc-token"
            data-kind={provenance.zeroRetention ? "zdr" : "retained"}
            title={
              provenance.zeroRetentionBasis ??
              "This endpoint does not carry a zero-retention guarantee."
            }
          >
            {provenance.zeroRetention ? "zero retention" : "standard retention"}
          </span>
        )}

        {usage && (
          <span className="cost">
            {money(usage.billedUsd)}
            <span style={{ color: "var(--muted)" }}>
              {" "}
              · {usage.inputTokens.toLocaleString()} in /{" "}
              {usage.outputTokens.toLocaleString()} out
            </span>
          </span>
        )}

        {branch && onSwitchBranch && (
          <BranchSwitcher branch={branch} onSwitch={onSwitchBranch} />
        )}

        {provenance && (
          <button
            type="button"
            className="rc-more"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
          >
            {open ? "hide routing" : "routing"}
          </button>
        )}
        {onRegenerate && (
          <button type="button" className="rc-more" onClick={onRegenerate}>
            regenerate
          </button>
        )}
        <button type="button" className="msg-copy" onClick={copy}>
          {copied ? "copied" : "copy"}
        </button>
      </div>

      {open && provenance && <RoutingDetail provenance={provenance} usage={usage} />}
    </>
  );
}

function BranchSwitcher({
  branch,
  onSwitch,
}: {
  branch: BranchPoint;
  onSwitch: (id: string) => void;
}) {
  const index = branch.position - 1;
  const prev = branch.siblingIds[index - 1];
  const next = branch.siblingIds[index + 1];

  return (
    <span className="branch">
      <button
        type="button"
        onClick={() => prev && onSwitch(prev)}
        disabled={!prev}
        aria-label="Previous version"
      >
        ‹
      </button>
      <span aria-live="polite">
        {branch.position}/{branch.total}
      </span>
      <button
        type="button"
        onClick={() => next && onSwitch(next)}
        disabled={!next}
        aria-label="Next version"
      >
        ›
      </button>
    </span>
  );
}

function RoutingDetail({
  provenance,
  usage,
}: {
  provenance: Provenance;
  usage: Usage | null;
}) {
  return (
    <div className="routing-detail">
      <dl>
        <dt>request</dt>
        <dd>{provenance.requestId}</dd>
        <dt>lane requested</dt>
        <dd>{provenance.modelRequested}</dd>
        <dt>model served</dt>
        <dd>{provenance.modelId}</dd>
        <dt>provider</dt>
        <dd>{provenance.provider}</dd>
        <dt>endpoint</dt>
        <dd>{provenance.endpoint}</dd>
        <dt>zero retention</dt>
        <dd>{provenance.zeroRetention ? "yes" : "no"}</dd>
        {provenance.zeroRetentionBasis && (
          <>
            <dt>basis</dt>
            <dd>{provenance.zeroRetentionBasis}</dd>
          </>
        )}
        <dt>policy version</dt>
        <dd>{provenance.policyVersion}</dd>
        {usage && (
          <>
            <dt>cost of goods</dt>
            <dd>{money(usage.costUsd)}</dd>
            <dt>billed</dt>
            <dd>
              {money(usage.billedUsd)} · margin{" "}
              {money(usage.billedUsd - usage.costUsd)}
            </dd>
          </>
        )}
      </dl>

      {provenance.rejected.length > 0 && (
        <div className="skipped">
          <b>Skipped by policy</b>
          <ul>
            {provenance.rejected.map((r) => (
              <li key={r.modelId}>
                {r.modelId} — {REASONS[r.reason] ?? r.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const REASONS: Record<string, string> = {
  "provider-not-allowed": "provider not on this organization's allowlist",
  "zero-retention-required":
    "no zero-retention guarantee, and this organization requires one",
  "retention-required-by-model":
    "this model mandates data retention and cannot serve a zero-retention organization",
  "model-disabled": "model disabled in the catalog",
};

export function textOf(blocks: ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}
