/**
 * Domain types for the CroweLM console.
 *
 * These mirror the tables in docs/crowelm-platform-spec.md §5.1. Where the spec
 * names a column, the field name here matches it, so the Supabase-backed store
 * can be a direct mapping rather than a translation layer.
 */

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

/**
 * Message content is a list of blocks, never a flat string — §5.2 is explicit
 * that storing flat text guarantees a painful migration once images, tool calls,
 * and citations arrive. The union starts small and grows; the shape does not.
 */
export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; url: string; alt?: string }
  | { type: "citation"; text: string; source: string; documentId?: string };

export type Role = "user" | "assistant" | "system" | "tool";

// ---------------------------------------------------------------------------
// Lanes
// ---------------------------------------------------------------------------

/**
 * A lane is the unit a caller selects. It is deliberately not a model.
 *
 * The public promise on crowelm.crowelogic.com is that lane names stay fixed
 * while the models behind them improve — "you upgrade by doing nothing." That
 * promise only holds if the model id never leaks into a user-facing control, so
 * it appears in exactly one place in this app: the provenance detail of a
 * message that has already been answered.
 */
export interface Lane {
  id: LaneId;
  name: string;
  badge: string;
  summary: string;
  /**
   * Ordered routing candidates. The gateway walks this list and takes the first
   * entry that satisfies the caller's org policy. Order encodes preference, so
   * changing what sits behind a lane is a change to this array and nothing else.
   */
  candidates: RoutingCandidate[];
}

export type LaneId =
  | "crowelm-apex"
  | "crowelm-core"
  | "crowelm-code"
  | "crowelm-reason"
  | "crowelm-flash";

export interface RoutingCandidate {
  modelId: string;
  provider: Provider;
  /** Endpoint identity recorded in routing_log. */
  endpoint: string;
  /**
   * Whether this endpoint carries a zero-retention guarantee.
   *
   * §8.3: maintain an explicit registry with the contractual basis recorded per
   * entry, and do not infer it. `zeroRetentionBasis` is that record — a claim
   * with no basis is not a guarantee, so both fields move together.
   */
  zeroRetention: boolean;
  zeroRetentionBasis?: string;
  contextWindow: number;
  inputCostPerMTok: number;
  outputCostPerMTok: number;
  /** Reasoning depth this lane asks for. Distinguishes Reason from Apex on the same model. */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

export type Provider = "anthropic" | "openai" | "google" | "together";

// ---------------------------------------------------------------------------
// Policy and spend
// ---------------------------------------------------------------------------

/** Mirrors org_policies. */
export interface OrgPolicy {
  orgId: string;
  allowedProviders: Provider[];
  requireZeroRetention: boolean;
  allowTrainingUse: boolean;
  dataResidency: "us" | "eu" | null;
  retentionDays: number | null;
  /** Bumped on every write; recorded per request in routing_log. */
  policyVersion: number;
}

/** Mirrors spend_limits. */
export interface SpendLimit {
  orgId: string;
  period: "daily" | "monthly";
  hardLimitUsd: number;
  softLimitPct: number;
  actionOnHard: "block" | "degrade";
}

export interface SpendState {
  limit: SpendLimit;
  /** Settled spend for the current period. */
  spentUsd: number;
  /** Held against in-flight requests, not yet reconciled. */
  reservedUsd: number;
  /** hardLimit - spent - reserved, floored at zero. */
  availableUsd: number;
  softLimitReached: boolean;
  hardLimitReached: boolean;
}

// ---------------------------------------------------------------------------
// Conversation
// ---------------------------------------------------------------------------

export interface Conversation {
  id: string;
  orgId: string;
  userId: string;
  title: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Message {
  id: string;
  conversationId: string;
  /**
   * Normalized from day one. Regenerate and edit-and-resend create siblings
   * under a shared parent rather than mutating history, which is what makes
   * branch navigation possible without a second storage format.
   */
  parentId: string | null;
  role: Role;
  content: ContentBlock[];
  laneId: LaneId | null;
  /** Resolved at dispatch time; shown only in provenance detail. */
  modelId: string | null;
  usage: Usage | null;
  provenance: Provenance | null;
  finishReason: FinishReason | null;
  createdAt: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** Our cost at provider rates. */
  costUsd: number;
  /** What the org is billed, after markup. */
  billedUsd: number;
}

export type FinishReason = "stop" | "length" | "error" | "aborted";

/**
 * The per-message answer to "who handled this, and under what policy". Written
 * for every request regardless of outcome (§8.3) and surfaced in the UI, which
 * is the part Open WebUI has no equivalent of.
 */
export interface Provenance {
  requestId: string;
  laneId: LaneId;
  modelRequested: LaneId;
  modelId: string;
  provider: Provider;
  endpoint: string;
  zeroRetention: boolean;
  zeroRetentionBasis?: string;
  policyVersion: number;
  /** Candidates skipped by policy, and why. Makes routing auditable in the UI. */
  rejected: RejectedCandidate[];
}

export interface RejectedCandidate {
  modelId: string;
  provider: Provider;
  reason: "provider-not-allowed" | "zero-retention-required" | "model-disabled";
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * The failure modes the gateway is specified to have. Each maps to an HTTP
 * status the client renders distinctly — a spend block and a policy block are
 * different conversations with the user, so they are different types here.
 */
export type GatewayErrorCode =
  | "spend-cap-reached"      // 402, §8.1
  | "no-compliant-endpoint"  // 409, §8.3
  | "lane-not-available"     // 403
  | "upstream-error";        // 502

export class GatewayError extends Error {
  constructor(
    readonly code: GatewayErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "GatewayError";
  }

  get status(): number {
    switch (this.code) {
      case "spend-cap-reached":
        return 402;
      case "no-compliant-endpoint":
        return 409;
      case "lane-not-available":
        return 403;
      case "upstream-error":
        return 502;
    }
  }
}
