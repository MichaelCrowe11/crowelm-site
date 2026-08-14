import type { Lane, LaneId, RoutingCandidate } from "./types";

/**
 * The lane catalog.
 *
 * These five lanes are the public contract already published on
 * crowelm.crowelogic.com — the names and ids are load-bearing, and callers point
 * OpenAI-compatible clients at them. Changing what a lane routes to is an edit
 * to `candidates` below; changing a lane's `id` is a breaking API change.
 *
 * ---------------------------------------------------------------------------
 * RATE CARD PROVENANCE
 *
 * Costs are Anthropic first-party list rates per million tokens, current as of
 * 2026-08-14. Two things to know before billing depends on them:
 *
 *   1. Claude Sonnet 5 carries introductory pricing of $2.00/$10.00 through
 *      2026-08-31. The standard $3.00/$15.00 is used here deliberately — the
 *      spend ledger should over-estimate our cost rather than under-estimate
 *      margin, and the intro rate expires inside the build window anyway.
 *   2. Partner-operated platforms (Bedrock, Vertex) price separately. If a
 *      candidate is ever added on one of those, its rates must come from that
 *      platform's rate card, not from this table.
 *
 * §11 of the spec requires monthly reconciliation against Stripe with an alert
 * on >1% drift. This table is the thing that drifts. Treat it as seed config to
 * be replaced by the `models` table (§5.1), not as a source of truth.
 * ---------------------------------------------------------------------------
 */

// Zero-retention basis strings. §8.3 requires the contractual basis to be
// recorded per entry rather than inferred, so the flag and its justification are
// defined together and neither can be set without the other.
const ZDR_ANTHROPIC =
  "Anthropic zero-data-retention endpoint, enabled per-organization on the Crowe Logic account. Re-verify quarterly per spec §8.3.";

const OPUS_5: Omit<RoutingCandidate, "effort"> = {
  modelId: "claude-opus-5",
  provider: "anthropic",
  endpoint: "anthropic:messages:claude-opus-5",
  zeroRetention: true,
  zeroRetentionBasis: ZDR_ANTHROPIC,
  contextWindow: 1_000_000,
  inputCostPerMTok: 5.0,
  outputCostPerMTok: 25.0,
};

const SONNET_5: Omit<RoutingCandidate, "effort"> = {
  modelId: "claude-sonnet-5",
  provider: "anthropic",
  endpoint: "anthropic:messages:claude-sonnet-5",
  zeroRetention: true,
  zeroRetentionBasis: ZDR_ANTHROPIC,
  contextWindow: 1_000_000,
  inputCostPerMTok: 3.0,
  outputCostPerMTok: 15.0,
};

const HAIKU_45: Omit<RoutingCandidate, "effort"> = {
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
 * data retention — requests from an org configured below that threshold are
 * rejected by the provider outright.
 *
 * This is why `zeroRetention: false` here is not a placeholder. It is the real
 * constraint that makes the Apex lane demonstrate the policy engine: an
 * organization with `requireZeroRetention` cannot be served Fable 5, so Apex
 * resolves to Opus 5 for that org and the skip is recorded in routing_log.
 * Deleting this candidate would remove the only lane where policy actually
 * changes the answer.
 */
const FABLE_5: Omit<RoutingCandidate, "effort"> = {
  modelId: "claude-fable-5",
  provider: "anthropic",
  endpoint: "anthropic:messages:claude-fable-5",
  zeroRetention: false,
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
    // Same model as Apex's fallback, different effort. This is the whole reason
    // effort lives on the candidate rather than on the model.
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

const LANE_INDEX = new Map<string, Lane>(LANES.map((lane) => [lane.id, lane]));

export function getLane(id: string): Lane | undefined {
  return LANE_INDEX.get(id);
}

export function isLaneId(id: string): id is LaneId {
  return LANE_INDEX.has(id);
}

export const DEFAULT_LANE: LaneId = "crowelm-core";
