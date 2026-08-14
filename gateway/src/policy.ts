import { getLane } from "./catalog.ts";
import {
  GatewayError,
  type Lane,
  type OrgPolicy,
  type RejectedCandidate,
  type RoutingCandidate,
} from "./domain.ts";

export interface RoutingDecision {
  lane: Lane;
  candidate: RoutingCandidate;
  rejected: RejectedCandidate[];
}

/**
 * Resolve a lane to a concrete endpoint under an organization's data policy.
 *
 * Walks candidates in preference order and takes the first that qualifies,
 * recording every candidate stepped over and why. That record is what makes a
 * routing decision auditable later rather than merely correct now.
 *
 * Throws 409 when nothing qualifies. §8.3 is explicit that this is the right
 * outcome: never silently fall back to a non-compliant endpoint, because a
 * silent fallback is a contract breach you would not discover until audit.
 */
export function resolveRoute(laneId: string, policy: OrgPolicy): RoutingDecision {
  const lane = getLane(laneId);
  if (!lane) {
    throw new GatewayError("lane-not-available", `Unknown lane "${laneId}".`, {
      laneId,
    });
  }

  const rejected: RejectedCandidate[] = [];

  for (const candidate of lane.candidates) {
    // An empty allowlist means "no provider restriction", not "deny all" — the
    // inverse reading would break every request for an org whose policy row was
    // created with defaults.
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
        // A model that mandates retention is refused for a different reason
        // than one that merely lacks a guarantee, and the distinction matters
        // when someone reads the log asking why they never get this model.
        reason: candidate.requiresRetention
          ? "retention-required-by-model"
          : "zero-retention-required",
      });
      continue;
    }

    return { lane, candidate, rejected };
  }

  throw new GatewayError(
    "no-compliant-endpoint",
    `No endpoint in the ${lane.name} lane satisfies this organization's data policy. ` +
      `${rejected.length} candidate${rejected.length === 1 ? "" : "s"} rejected.`,
    { laneId, rejected },
  );
}
