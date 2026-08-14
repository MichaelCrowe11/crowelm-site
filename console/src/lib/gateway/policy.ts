import { getLane } from "../lanes";
import {
  GatewayError,
  type Lane,
  type OrgPolicy,
  type Provenance,
  type RejectedCandidate,
  type RoutingCandidate,
} from "../types";

export interface RoutingDecision {
  candidate: RoutingCandidate;
  rejected: RejectedCandidate[];
}

/**
 * Resolve a lane to a concrete endpoint under an organization's data policy.
 *
 * Walks the lane's candidates in preference order and takes the first that
 * satisfies policy. Every candidate it steps over is recorded with a reason —
 * that record is what makes a routing decision auditable after the fact rather
 * than merely correct at the time.
 *
 * Throws `no-compliant-endpoint` (409) when nothing qualifies. §8.3 is explicit
 * that this is the correct outcome: "Never silently fall back to a
 * non-compliant endpoint. Failing the request is correct; a silent fallback is
 * a contract breach you would not discover until audit."
 */
export function resolveRoute(laneId: string, policy: OrgPolicy): RoutingDecision {
  const lane = getLane(laneId);
  if (!lane) {
    throw new GatewayError(
      "lane-not-available",
      `Unknown lane "${laneId}". Available lanes: ${LANE_NAMES}.`,
      { laneId },
    );
  }

  const rejected: RejectedCandidate[] = [];

  for (const candidate of lane.candidates) {
    // An empty allowlist means "no provider restriction", not "deny everything".
    // The inverse reading would fail closed so hard that a policy row created
    // with defaults would break every request for that org.
    if (
      policy.allowedProviders.length > 0 &&
      !policy.allowedProviders.includes(candidate.provider)
    ) {
      rejected.push({
        modelId: candidate.modelId,
        provider: candidate.provider,
        reason: "provider-not-allowed",
      });
      continue;
    }

    if (policy.requireZeroRetention && !candidate.zeroRetention) {
      rejected.push({
        modelId: candidate.modelId,
        provider: candidate.provider,
        reason: "zero-retention-required",
      });
      continue;
    }

    return { candidate, rejected };
  }

  throw new GatewayError(
    "no-compliant-endpoint",
    `No endpoint in the ${lane.name} lane satisfies this organization's data policy. ` +
      `${rejected.length} candidate${rejected.length === 1 ? "" : "s"} rejected.`,
    { laneId, rejected },
  );
}

/**
 * Build the provenance record for a resolved route.
 *
 * Written for every request regardless of outcome, and surfaced in the UI — the
 * same object backs both the `routing_log` row and the "how was this answered"
 * disclosure under each message.
 */
export function buildProvenance(
  requestId: string,
  lane: Lane,
  decision: RoutingDecision,
  policy: OrgPolicy,
): Provenance {
  const { candidate, rejected } = decision;
  return {
    requestId,
    laneId: lane.id,
    modelRequested: lane.id,
    modelId: candidate.modelId,
    provider: candidate.provider,
    endpoint: candidate.endpoint,
    zeroRetention: candidate.zeroRetention,
    zeroRetentionBasis: candidate.zeroRetentionBasis,
    policyVersion: policy.policyVersion,
    rejected,
  };
}

const LANE_NAMES = [
  "crowelm-apex",
  "crowelm-core",
  "crowelm-code",
  "crowelm-reason",
  "crowelm-flash",
].join(", ");
