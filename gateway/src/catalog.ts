import type { Lane, LaneId, RoutingCandidate } from "./domain.ts";

/**
 * The lane catalog — the gateway's authoritative copy.
 *
 * Rates are Anthropic first-party list prices per million tokens, current as of
 * 2026-08-14. Claude Sonnet 5 carries introductory pricing of $2.00/$10.00
 * through 2026-08-31; the standard $3.00/$15.00 is used deliberately so the
 * ledger over-estimates our cost rather than over-stating margin, and the intro
 * rate expires inside the build window regardless.
 *
 * §11 requires monthly reconciliation against Stripe with an alert on >1%
 * drift. This table is the thing that drifts — it is seed configuration for the
 * `models` table, not a permanent source of truth.
 */

const ZDR_ANTHROPIC =
  "Anthropic zero-data-retention endpoint, enabled per-organization on the Crowe Logic account. Re-verify quarterly (§8.3).";

const OPUS_5: RoutingCandidate = {
  modelId: "claude-opus-5",
  provider: "anthropic",
  endpoint: "anthropic:messages:claude-opus-5",
  zeroRetention: true,
  zeroRetentionBasis: ZDR_ANTHROPIC,
  contextWindow: 1_000_000,
  inputCostPerMTok: 5.0,
  outputCostPerMTok: 25.0,
};

const SONNET_5: RoutingCandidate = {
  modelId: "claude-sonnet-5",
  provider: "anthropic",
  endpoint: "anthropic:messages:claude-sonnet-5",
  zeroRetention: true,
  zeroRetentionBasis: ZDR_ANTHROPIC,
  contextWindow: 1_000_000,
  inputCostPerMTok: 3.0,
  outputCostPerMTok: 15.0,
};

const HAIKU_45: RoutingCandidate = {
  modelId: "claude-haiku-4-5",
  provider: "anthropic",
  endpoint: "anthropic:messages:claude-haiku-4-5",
  zeroRetention: true,
  zeroRetentionBasis: ZDR_ANTHROPIC,
  contextWindow: 200_000,
  inputCostPerMTok: 1.0,
  outputCostPerMTok: 5.0,
};

/**
 * Claude Fable 5 requires 30-day data retention and is not available under zero
 * data retention — an org configured below that threshold gets a 400 from the
 * provider on every request.
 *
 * `requiresRetention` encodes that as a routing constraint so the gateway
 * refuses locally instead of discovering it upstream, and so the refusal is
 * recorded as a policy decision rather than an upstream error. It is also the
 * one place where policy visibly changes which model answers.
 */
const FABLE_5: RoutingCandidate = {
  modelId: "claude-fable-5",
  provider: "anthropic",
  endpoint: "anthropic:messages:claude-fable-5",
  zeroRetention: false,
  requiresRetention: true,
  contextWindow: 1_000_000,
  inputCostPerMTok: 10.0,
  outputCostPerMTok: 50.0,
};

export const LANES: Lane[] = [
  {
    id: "crowelm-apex",
    name: "Apex",
    badge: "Frontier",
    summary:
      "The top lane. Hard reasoning, architecture decisions, and the problems worth spending real compute on.",
    candidates: [
      { ...FABLE_5, effort: "high" },
      { ...OPUS_5, effort: "xhigh" },
    ],
  },
  {
    id: "crowelm-core",
    name: "Core",
    badge: "Balanced",
    summary:
      "The everyday workhorse. Fast enough for agent loops, strong enough for production code.",
    candidates: [{ ...SONNET_5, effort: "high" }],
  },
  {
    id: "crowelm-code",
    name: "Code",
    badge: "Throughput",
    summary:
      "Purpose-built for writing and editing code. The most economical lane for high-volume agentic work.",
    candidates: [
      { ...SONNET_5, effort: "xhigh" },
      { ...HAIKU_45, effort: "medium" },
    ],
  },
  {
    id: "crowelm-reason",
    name: "Reason",
    badge: "Deliberate",
    summary:
      "Extended deliberation for analysis, review, and problems where the first answer is usually wrong.",
    candidates: [{ ...OPUS_5, effort: "max" }],
  },
  {
    id: "crowelm-flash",
    name: "Flash",
    badge: "Fast",
    summary:
      "Low latency for classification, extraction, and the high-frequency calls inside a pipeline.",
    candidates: [{ ...HAIKU_45, effort: "low" }],
  },
];

const INDEX = new Map(LANES.map((l) => [l.id, l]));

export function getLane(id: string): Lane | undefined {
  return INDEX.get(id as LaneId);
}

export function isLaneId(id: string): id is LaneId {
  return INDEX.has(id as LaneId);
}

export function costOf(
  candidate: RoutingCandidate,
  inputTokens: number,
  outputTokens: number,
): number {
  return (
    (inputTokens / 1_000_000) * candidate.inputCostPerMTok +
    (outputTokens / 1_000_000) * candidate.outputCostPerMTok
  );
}
