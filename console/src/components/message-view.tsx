"use client";

import { useState } from "react";
import { money } from "./spend-meter";
import type { BranchPoint } from "@/lib/store";
import type { ContentBlock, Message, Provenance, Usage } from "@/lib/types";

interface Props {
  message: Message;
  branch?: BranchPoint;
  streaming?: boolean;
  onSwitchBranch?: (siblingId: string) => void;
  onRegenerate?: (message: Message) => void;
}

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
    <article className="msg" data-role={message.role}>
      <header className="msg-role">
        <span className="who">{isAssistant ? "CroweLM" : "You"}</span>
        {branch && onSwitchBranch && (
          <BranchSwitcher branch={branch} onSwitch={onSwitchBranch} />
        )}
      </header>

      {/*
        Streaming output is announced politely rather than assertively: an
        assertive region would interrupt a screen reader on every token. §9 asks
        for live regions on streaming output; this is the version that is
        actually usable.
      */}
      <div
        className="msg-body"
        aria-live={streaming ? "polite" : "off"}
        aria-busy={streaming || undefined}
      >
        {text}
        {streaming && <span className="caret" aria-hidden="true" />}
      </div>

      {isAssistant && !streaming && (
        <MessageFooter
          usage={message.usage}
          provenance={message.provenance}
          onRegenerate={onRegenerate ? () => onRegenerate(message) : undefined}
        />
      )}
    </article>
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

/**
 * What it cost and who served it, under every answer.
 *
 * These two facts are the product. Cost comes from the reconciled ledger entry,
 * not an estimate; provenance is the same record written to `routing_log`, which
 * is the artifact a client is handed when they ask to be shown their data never
 * touched a training-eligible endpoint.
 */
function MessageFooter({
  usage,
  provenance,
  onRegenerate,
}: {
  usage: Usage | null;
  provenance: Provenance | null;
  onRegenerate?: () => void;
}) {
  const [open, setOpen] = useState(false);

  if (!usage && !provenance) return null;

  return (
    <>
      <footer className="msg-foot">
        {usage && (
          <span className="cost">
            {money(usage.billedUsd)}
            <span style={{ color: "var(--quiet)" }}>
              {" "}
              · {usage.inputTokens.toLocaleString()} in /{" "}
              {usage.outputTokens.toLocaleString()} out
            </span>
          </span>
        )}

        {provenance && (
          <>
            <span className="tag">{provenance.modelId}</span>
            <span
              className="tag"
              data-kind={provenance.zeroRetention ? "zdr" : "retained"}
              title={
                provenance.zeroRetentionBasis ??
                "This endpoint does not carry a zero-retention guarantee."
              }
            >
              {provenance.zeroRetention ? "zero retention" : "standard retention"}
            </span>
            <button
              type="button"
              className="disclose"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
            >
              {open ? "hide routing" : "routing"}
            </button>
          </>
        )}

        {onRegenerate && (
          <button type="button" className="disclose" onClick={onRegenerate}>
            regenerate
          </button>
        )}
      </footer>

      {open && provenance && <RoutingDetail provenance={provenance} usage={usage} />}
    </>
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
    <div className="routing">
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
              {money(usage.billedUsd)} · margin {money(usage.billedUsd - usage.costUsd)}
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
                {r.modelId} — {REASONS[r.reason]}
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
  "model-disabled": "model disabled in the catalog",
};

export function textOf(blocks: ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}
