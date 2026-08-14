/**
 * Gateway domain types.
 *
 * The gateway is the authority for lanes, pricing, policy, and spend. The
 * console renders what this service tells it (via GET /v1/models) rather than
 * carrying its own copy — a second catalog would drift, and the one in the app
 * layer would be the one nobody remembers to update.
 */

export type Provider = "anthropic" | "openai" | "google" | "together";

export type LaneId =
  | "crowelm-apex"
  | "crowelm-core"
  | "crowelm-code"
  | "crowelm-reason"
  | "crowelm-flash";

export interface RoutingCandidate {
  modelId: string;
  provider: Provider;
  endpoint: string;
  /**
   * Zero retention is a contractual claim, so it travels with its basis.
   * §8.3: maintain an explicit registry with the basis recorded per entry and
   * do not infer it. A flag with no basis is not a guarantee.
   */
  zeroRetention: boolean;
  zeroRetentionBasis?: string;
  contextWindow: number;
  inputCostPerMTok: number;
  outputCostPerMTok: number;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  /** Some models refuse to run under zero-retention org configuration at all. */
  requiresRetention?: boolean;
}

export interface Lane {
  id: LaneId;
  name: string;
  badge: string;
  summary: string;
  candidates: RoutingCandidate[];
}

export interface Organization {
  id: string;
  slug: string;
  name: string;
  plan: string;
  status: "active" | "suspended" | "closed";
}

export interface OrgPolicy {
  orgId: string;
  allowedProviders: Provider[];
  requireZeroRetention: boolean;
  allowTrainingUse: boolean;
  dataResidency: "us" | "eu" | null;
  retentionDays: number | null;
  policyVersion: number;
}

export interface SpendLimit {
  orgId: string;
  apiKeyId: string | null;
  period: "daily" | "monthly";
  hardLimitUsd: number;
  softLimitPct: number;
  actionOnHard: "block" | "degrade";
}

export interface SpendState {
  limit: SpendLimit;
  spentUsd: number;
  reservedUsd: number;
  availableUsd: number;
  softLimitReached: boolean;
  hardLimitReached: boolean;
}

export interface ApiKeyRecord {
  id: string;
  orgId: string;
  name: string;
  keyHash: string;
  keyPrefix: string;
  scopes: string[];
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface RejectedCandidate {
  modelId: string;
  provider: Provider;
  reason:
    | "provider-not-allowed"
    | "zero-retention-required"
    | "retention-required-by-model"
    | "model-disabled";
}

export interface RoutingRecord {
  requestId: string;
  orgId: string;
  modelRequested: string;
  modelId: string;
  provider: Provider;
  endpoint: string;
  zeroRetention: boolean;
  zeroRetentionBasis?: string;
  policyVersion: number;
  rejected: RejectedCandidate[];
  createdAt: string;
}

export interface LedgerEntry {
  orgId: string;
  apiKeyId: string | null;
  userId: string | null;
  laneId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  billedUsd: number;
  requestId: string;
  createdAt: string;
}

export type GatewayErrorCode =
  | "unauthorized"
  | "spend-cap-reached"
  | "no-compliant-endpoint"
  | "lane-not-available"
  | "upstream-error";

export class GatewayError extends Error {
  // Declared and assigned explicitly rather than as constructor parameter
  // properties: the gateway runs under Node's type-stripping loader, which
  // erases annotations without transforming syntax, and parameter properties
  // need a transform.
  readonly code: GatewayErrorCode;
  readonly detail?: Record<string, unknown>;

  constructor(
    code: GatewayErrorCode,
    message: string,
    detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "GatewayError";
    this.code = code;
    this.detail = detail;
  }

  get status(): number {
    switch (this.code) {
      case "unauthorized":
        return 401;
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

  /** OpenAI-compatible error envelope, so client SDKs surface it sensibly. */
  toBody() {
    return {
      error: {
        message: this.message,
        type: this.code,
        code: this.code,
        ...(this.detail ? { detail: this.detail } : {}),
      },
    };
  }
}
