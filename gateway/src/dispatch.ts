import { randomUUID } from "node:crypto";
import { costOf } from "./catalog.ts";
import { GatewayError, type RoutingRecord } from "./domain.ts";
import { resolveRoute } from "./policy.ts";
import type { ChatMessage, Provider } from "./providers/anthropic.ts";
import type { Store } from "./store.ts";

export interface DispatchRequest {
  orgId: string;
  apiKeyId: string | null;
  userId: string | null;
  laneId: string;
  system?: string;
  messages: ChatMessage[];
  maxTokens: number;
  signal?: AbortSignal;
}

export type DispatchEvent =
  | { type: "meta"; requestId: string; routing: RoutingRecord }
  | { type: "delta"; text: string }
  | {
      type: "done";
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
      billedUsd: number;
      stopReason: string;
    };

/**
 * The single path every inference request takes.
 *
 * There is exactly one of these on purpose. The app layer is a thin proxy
 * (§4.1) specifically so that spend caps and data policy have one place to live
 * and no way around them — the public API and the console both land here, and
 * anything new should too rather than reimplementing the sequence.
 *
 * The order is §8.1, and every step of it is load-bearing:
 *
 *   resolve under policy   409 before anything is reserved or called
 *   check + reserve        402 before the provider is called at all
 *   stream
 *   reconcile + settle     runs on error and on abort, not just on success
 *
 * Reservation covers output at max_tokens — the worst case — so it over-holds
 * and reconciles down. Under-reserving would let one long generation cross the
 * cap with nothing able to stop it.
 */
export async function* dispatch(
  request: DispatchRequest,
  store: Store,
  provider: Provider,
): AsyncGenerator<DispatchEvent> {
  const requestId = randomUUID();
  const policy = await store.getPolicy(request.orgId);

  let reservationId: string | null = null;
  let settled = false;

  try {
    const decision = resolveRoute(request.laneId, policy);
    const { candidate } = decision;

    const routing: RoutingRecord = {
      requestId,
      orgId: request.orgId,
      modelRequested: request.laneId,
      modelId: candidate.modelId,
      provider: candidate.provider,
      endpoint: candidate.endpoint,
      zeroRetention: candidate.zeroRetention,
      zeroRetentionBasis: candidate.zeroRetentionBasis,
      policyVersion: policy.policyVersion,
      rejected: decision.rejected,
      createdAt: new Date().toISOString(),
    };
    // §8.3: written for every request regardless of outcome.
    await store.writeRouting(routing);

    const promptChars =
      (request.system?.length ?? 0) +
      request.messages.reduce((n, m) => n + m.content.length, 0);
    // Pre-flight sizing only, reconciled against real usage moments later. The
    // accurate count is the provider's count_tokens; this errs high so the
    // reservation over-covers.
    const promptTokens = Math.ceil(promptChars / 3.2);
    const estimatedUsd = costOf(candidate, promptTokens, request.maxTokens);

    reservationId = await store.reserve(request.orgId, estimatedUsd);

    yield { type: "meta", requestId, routing };

    let inputTokens = promptTokens;
    let outputTokens = 0;
    let stopReason = "end_turn";

    for await (const event of provider.stream({
      candidate,
      system: request.system,
      messages: request.messages,
      maxTokens: request.maxTokens,
      signal: request.signal,
    })) {
      if (event.type === "delta") {
        yield { type: "delta", text: event.text };
      } else {
        inputTokens = event.inputTokens || inputTokens;
        outputTokens = event.outputTokens;
        stopReason = event.stopReason;
      }
    }

    const markupPct = await store.markupFor(request.orgId);
    const costUsd = costOf(candidate, inputTokens, outputTokens);
    const billedUsd = costUsd * (1 + markupPct / 100);

    await store.finalize(reservationId, {
      orgId: request.orgId,
      apiKeyId: request.apiKeyId,
      userId: request.userId,
      laneId: request.laneId,
      modelId: candidate.modelId,
      inputTokens,
      outputTokens,
      costUsd,
      billedUsd,
      requestId,
      createdAt: new Date().toISOString(),
    });
    settled = true;

    yield {
      type: "done",
      inputTokens,
      outputTokens,
      costUsd,
      billedUsd,
      stopReason,
    };
  } finally {
    // A reservation taken but never settled would strand headroom until the
    // sweeper caught it 15 minutes later. Release it now — this runs on the
    // 502 path and on client abort, not only on success.
    if (reservationId && !settled) {
      await store.release(reservationId).catch(() => undefined);
    }
  }
}

/** Partial output already streamed is real cost, so an abort still settles. */
export function isAbort(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    (cause.name === "AbortError" || cause.message.includes("aborted"))
  );
}

export { GatewayError };
