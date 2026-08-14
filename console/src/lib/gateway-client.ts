import type { StreamEvent } from "./stream-protocol";
import type { Lane, LaneId, Provenance, SpendState, Usage } from "./types";

/**
 * Client for the CroweLM Gateway.
 *
 * The console does not evaluate policy, price a request, or hold a spend
 * ledger — the gateway does all three, and §4.1 makes this app a thin proxy
 * precisely so there is exactly one place where enforcement can happen. What
 * used to be a local stand-in for that service is gone; this talks to the real
 * one.
 *
 * Authentication is the internal service token plus an org header. That is a
 * shared secret between two services we run, not a customer credential, and it
 * never reaches the browser — every call here happens in a route handler.
 */

const BASE_URL = process.env.CROWELM_GATEWAY_URL ?? "http://localhost:8787";
const SERVICE_TOKEN = process.env.CROWELM_SERVICE_TOKEN ?? "dev-service-token";

function headers(orgId: string): HeadersInit {
  return {
    authorization: `Bearer ${SERVICE_TOKEN}`,
    "x-crowelm-org": orgId,
    "content-type": "application/json",
  };
}

export class GatewayUnreachable extends Error {
  constructor(cause: unknown) {
    super(
      `The CroweLM Gateway at ${BASE_URL} is not reachable. ` +
        `Start it with \`npm start\` in gateway/, or set CROWELM_GATEWAY_URL. ` +
        `(${cause instanceof Error ? cause.message : String(cause)})`,
    );
    this.name = "GatewayUnreachable";
  }
}

/**
 * The lane catalog, from the gateway.
 *
 * Fetched rather than duplicated: two catalogs would drift, and the copy in the
 * app layer would be the one nobody remembers to update. `resolves_to` reflects
 * what this org's policy would actually route to, so the console can show the
 * effect of policy without knowing the policy.
 */
export async function fetchLanes(orgId: string): Promise<Lane[]> {
  const response = await fetch(`${BASE_URL}/v1/models`, {
    headers: headers(orgId),
    cache: "no-store",
  }).catch((cause) => {
    throw new GatewayUnreachable(cause);
  });

  if (!response.ok) {
    throw new Error(`Gateway returned ${response.status} listing models.`);
  }

  const body = (await response.json()) as {
    data: {
      id: LaneId;
      name: string;
      badge: string;
      summary: string;
      resolves_to: string | null;
    }[];
  };

  return body.data.map((m) => ({
    id: m.id,
    name: m.name,
    badge: m.badge,
    summary: m.summary,
    resolvesTo: m.resolves_to,
  }));
}

export async function fetchUsage(orgId: string): Promise<{
  spend: SpendState;
  totals: {
    requests: number;
    cost_usd: number;
    billed_usd: number;
    margin_usd: number;
  };
}> {
  const response = await fetch(`${BASE_URL}/v1/usage`, {
    headers: headers(orgId),
    cache: "no-store",
  }).catch((cause) => {
    throw new GatewayUnreachable(cause);
  });
  if (!response.ok) throw new Error(`Gateway returned ${response.status} for usage.`);
  return response.json();
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export interface ApiKeySummary {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

async function admin<T>(
  orgId: string,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(`${BASE_URL}/v1/admin${path}`, {
    ...init,
    headers: headers(orgId),
    cache: "no-store",
  }).catch((cause) => {
    throw new GatewayUnreachable(cause);
  });

  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new Error(detail?.error?.message ?? `Gateway returned ${response.status}.`);
  }
  return response.json() as Promise<T>;
}

export function listKeys(orgId: string) {
  return admin<{ keys: ApiKeySummary[] }>(orgId, "/keys");
}

/**
 * Issue a key.
 *
 * The plaintext in this response exists nowhere else — not in the gateway's
 * database, not in its logs. It is shown once and then it is gone, which is why
 * the caller has to surface it immediately rather than storing it to display
 * later.
 */
export function createKey(orgId: string, name: string) {
  return admin<{ id: string; name: string; key_prefix: string; key: string }>(
    orgId,
    "/keys",
    { method: "POST", body: JSON.stringify({ name }) },
  );
}

export function revokeKey(orgId: string, id: string) {
  return admin<{ ok: true }>(orgId, `/keys/${id}`, { method: "DELETE" });
}

export function getPolicy(orgId: string) {
  return admin<{ policy: OrgPolicyShape }>(orgId, "/policy");
}

export function putPolicy(orgId: string, patch: Partial<OrgPolicyShape>) {
  return admin<{ policy: OrgPolicyShape }>(orgId, "/policy", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export interface OrgPolicyShape {
  orgId: string;
  allowedProviders: string[];
  requireZeroRetention: boolean;
  allowTrainingUse: boolean;
  dataResidency: "us" | "eu" | null;
  retentionDays: number | null;
  policyVersion: number;
}

export interface ChatRequest {
  orgId: string;
  laneId: LaneId;
  messages: { role: "user" | "assistant"; content: string }[];
  maxTokens?: number;
  signal?: AbortSignal;
  /** Assigned by the console so the persisted row and the stream agree. */
  messageId: string;
}

/**
 * Run one turn and translate the gateway's stream into the console's protocol.
 *
 * The gateway speaks an OpenAI-compatible envelope so client SDKs work
 * unchanged (§7.1). Ours carries two extra things under a `crowelm` key —
 * routing provenance on the first chunk, cost and spend on the last — which are
 * additive, so a generic client that ignores unknown keys is unaffected.
 */
export async function* chat(request: ChatRequest): AsyncGenerator<StreamEvent> {
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}/v1/chat/completions`, {
      method: "POST",
      headers: headers(request.orgId),
      body: JSON.stringify({
        model: request.laneId,
        messages: request.messages,
        max_tokens: request.maxTokens ?? 2048,
        stream: true,
      }),
      signal: request.signal,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") return;
    const unreachable = new GatewayUnreachable(cause);
    yield { type: "error", code: "internal", message: unreachable.message };
    yield { type: "done", finishReason: "error" };
    return;
  }

  if (!response.ok || !response.body) {
    const detail = (await response.json().catch(() => null)) as {
      error?: { message?: string; code?: string };
    } | null;
    yield {
      type: "error",
      code: (detail?.error?.code as StreamEvent extends { code: infer C } ? C : never) ??
        "internal",
      message: detail?.error?.message ?? `Gateway returned ${response.status}.`,
    };
    yield { type: "done", finishReason: "error" };
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawError = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      const line = frame.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;

      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }

      // An error frame arrives on an already-open stream, so it cannot be an
      // HTTP status. Surface it rather than letting it read as a short answer.
      const error = chunk.error as { message?: string; code?: string } | undefined;
      if (error) {
        sawError = true;
        yield {
          type: "error",
          code: (error.code as never) ?? "internal",
          message: error.message ?? "Gateway error.",
        };
        continue;
      }

      const extra = chunk.crowelm as
        | { routing?: GatewayRouting; spend?: SpendState; cost_usd?: number; billed_usd?: number }
        | undefined;

      if (extra?.routing && extra.spend) {
        yield {
          type: "meta",
          messageId: request.messageId,
          provenance: toProvenance(extra.routing, request.laneId),
          spend: extra.spend,
        };
        continue;
      }

      const choice = (chunk.choices as { delta?: { content?: string } }[] | undefined)?.[0];
      const text = choice?.delta?.content;
      if (typeof text === "string" && text.length > 0) {
        yield { type: "delta", text };
      }

      const usage = chunk.usage as
        | { prompt_tokens: number; completion_tokens: number }
        | undefined;
      if (usage && extra) {
        const settled: Usage = {
          inputTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          costUsd: extra.cost_usd ?? 0,
          billedUsd: extra.billed_usd ?? 0,
        };
        yield { type: "usage", usage: settled, spend: extra.spend! };
      }
    }
  }

  yield { type: "done", finishReason: sawError ? "error" : "stop" };
}

interface GatewayRouting {
  requestId: string;
  modelId: string;
  provider: string;
  endpoint: string;
  zeroRetention: boolean;
  zeroRetentionBasis?: string;
  policyVersion: number;
  rejected: { modelId: string; provider: string; reason: string }[];
}

function toProvenance(routing: GatewayRouting, laneId: LaneId): Provenance {
  return {
    requestId: routing.requestId,
    laneId,
    modelRequested: laneId,
    modelId: routing.modelId,
    provider: routing.provider as Provenance["provider"],
    endpoint: routing.endpoint,
    zeroRetention: routing.zeroRetention,
    zeroRetentionBasis: routing.zeroRetentionBasis,
    policyVersion: routing.policyVersion,
    rejected: routing.rejected as Provenance["rejected"],
  };
}
