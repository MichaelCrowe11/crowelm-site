import { getLane } from "../lanes";
import type { StreamEvent } from "../stream-protocol";
import {
  GatewayError,
  type ContentBlock,
  type LaneId,
  type Message,
  type OrgPolicy,
} from "../types";
import { buildProvenance, resolveRoute } from "./policy";
import { resolveProvider, type Provider } from "./provider";
import {
  costOf,
  estimateTokens,
  usageFrom,
  type SpendStore,
} from "./spend";

export interface DispatchRequest {
  requestId: string;
  orgId: string;
  userId: string | null;
  laneId: LaneId;
  /** Full thread history along the active branch, oldest first. */
  history: Pick<Message, "role" | "content">[];
  maxTokens: number;
  policy: OrgPolicy;
  markupPct: number;
  signal?: AbortSignal;
}

export interface DispatchDeps {
  spend: SpendStore;
  provider?: Provider;
  /** Injected so message ids are stable in tests. */
  newId: () => string;
}

/**
 * The single path every inference request takes.
 *
 * There is exactly one of these functions on purpose. §4.1 makes the app a thin
 * proxy specifically so that spend caps and data policy have one place to live
 * and no way around them — a second dispatch path would quietly undo that, so
 * any new surface (the public API, a future agent runner) should call this
 * rather than reimplement the sequence.
 *
 * The order below is §8.1, and it is load-bearing rather than stylistic:
 * resolve → check → estimate → reserve → stream → reconcile. Reservation
 * happens before the provider call so a long generation cannot outrun the cap,
 * and reconciliation happens in a finally block so a thrown error or an aborted
 * stream still releases the hold.
 */
export async function* dispatch(
  request: DispatchRequest,
  deps: DispatchDeps,
): AsyncGenerator<StreamEvent> {
  const provider = deps.provider ?? resolveProvider();
  const lane = getLane(request.laneId);

  let reservationId: string | null = null;
  let settled = false;

  try {
    if (!lane) {
      throw new GatewayError(
        "lane-not-available",
        `Unknown lane "${request.laneId}".`,
      );
    }

    // 1. Select an endpoint honouring the org's data policy. Throws 409 rather
    //    than falling back to a non-compliant endpoint.
    const decision = resolveRoute(request.laneId, request.policy);
    const candidate = decision.candidate;
    const provenance = buildProvenance(
      request.requestId,
      lane,
      decision,
      request.policy,
    );

    // 2. Size the request and reserve against the cap before calling out.
    //    Output is reserved at max_tokens — the worst case — so the reservation
    //    over-covers and reconciles down. Under-reserving would let a single
    //    long generation cross the cap.
    const promptTokens = request.history.reduce(
      (n, m) => n + estimateTokens(textOf(m.content)),
      0,
    );
    const estimatedUsd = costOf(candidate, promptTokens, request.maxTokens);

    reservationId = await deps.spend.reserve(request.orgId, estimatedUsd);

    const messageId = deps.newId();
    const spendAfterReserve = await deps.spend.getState(request.orgId);

    // 3. Provenance goes out before the first token, so the surface can show
    //    what is answering while it is still answering.
    yield {
      type: "meta",
      messageId,
      provenance,
      spend: spendAfterReserve,
    };

    // 4. Stream.
    let inputTokens = promptTokens;
    let outputTokens = 0;
    let finishReason: "stop" | "length" | "aborted" = "stop";

    const stream = provider.stream({
      candidate,
      messages: request.history.map((m) => ({
        role: m.role,
        content: m.content,
      })),
      maxTokens: request.maxTokens,
      signal: request.signal,
    });

    for await (const event of stream) {
      if (request.signal?.aborted) {
        finishReason = "aborted";
        break;
      }
      if (event.type === "delta") {
        yield { type: "delta", text: event.text };
      } else {
        inputTokens = event.inputTokens || inputTokens;
        outputTokens = event.outputTokens;
      }
    }

    // 5. Reconcile the reservation down to actual usage and settle the ledger.
    //    This runs for an aborted stream too — partial output is real cost and
    //    the org is charged for what was produced.
    const usage = usageFrom(candidate, inputTokens, outputTokens, request.markupPct);

    await deps.spend.finalize(reservationId, {
      orgId: request.orgId,
      userId: request.userId,
      laneId: request.laneId,
      modelId: candidate.modelId,
      inputTokens,
      outputTokens,
      costUsd: usage.costUsd,
      billedUsd: usage.billedUsd,
      requestId: request.requestId,
      createdAt: new Date().toISOString(),
    });
    settled = true;

    const spendAfter = await deps.spend.getState(request.orgId);
    yield { type: "usage", usage, spend: spendAfter };
    yield { type: "done", finishReason };
  } catch (error) {
    if (error instanceof GatewayError) {
      yield { type: "error", code: error.code, message: error.message };
    } else {
      // Message content must not reach logs or error surfaces (§13), so only
      // the error's own text is passed through.
      yield {
        type: "error",
        code: "internal",
        message: error instanceof Error ? error.message : "Unexpected gateway error.",
      };
    }
    yield { type: "done", finishReason: "error" };
  } finally {
    // A reservation that was taken but never settled would strand headroom
    // until the sweeper caught it. Release it now.
    if (reservationId && !settled) {
      await deps.spend.release(reservationId);
    }
  }
}

function textOf(blocks: ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}
