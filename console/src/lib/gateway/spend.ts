import {
  GatewayError,
  type RoutingCandidate,
  type SpendLimit,
  type SpendState,
  type Usage,
} from "../types";

/**
 * Spend enforcement.
 *
 * The shape of this module follows §8.2 closely, because every detail there is
 * a correctness requirement rather than a preference:
 *
 *   - Estimate and reserve BEFORE the provider call, not after. Accounting a
 *     response once it has completed means one long generation can blow through
 *     a cap with nothing to stop it. We over-reserve and reconcile down, which
 *     fails closed.
 *   - Reservations survive a crash. A held reservation whose request died would
 *     otherwise strand headroom forever, so anything older than the TTL is
 *     swept.
 *   - Check-and-reserve is serialized per org. Two requests arriving together
 *     near the cap could otherwise both read "under limit" and both proceed.
 *     Postgres advisory locks do this in the real gateway; in-process this is a
 *     promise chain keyed on org, which has the same effect within one node.
 */

const RESERVATION_TTL_MS = 15 * 60 * 1000;

/**
 * Rough token estimate for pre-flight sizing only.
 *
 * This is deliberately not presented as accurate: the correct way to count
 * tokens for a Claude model is the count_tokens endpoint, and tokenizers differ
 * per model family. It is used for one purpose — sizing a reservation that will
 * be reconciled against real usage moments later — and it errs high so the
 * reservation over-covers.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.2);
}

/** Cost of a completed exchange at a candidate's rates. */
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

/**
 * The reservation a request holds while it streams.
 *
 * `estimatedUsd` is what was withheld from the org's headroom up front. On
 * completion it is replaced by actual cost; if the process dies first, the
 * sweeper releases it.
 */
interface Reservation {
  id: string;
  orgId: string;
  estimatedUsd: number;
  createdAt: number;
}

interface LedgerEntry {
  orgId: string;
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

export interface SpendStore {
  getState(orgId: string): Promise<SpendState>;
  /** Serialized check-and-reserve. Throws `spend-cap-reached` (402) if it won't fit. */
  reserve(orgId: string, estimatedUsd: number): Promise<string>;
  finalize(reservationId: string, entry: LedgerEntry): Promise<void>;
  release(reservationId: string): Promise<void>;
  entries(orgId: string): Promise<LedgerEntry[]>;
}

/**
 * In-memory implementation for local development.
 *
 * Interface-shaped so the Postgres implementation — advisory lock around
 * check-and-reserve, `spend_ledger` insert on finalize — drops in without the
 * call sites changing. Process-local, so it resets on restart; that is fine for
 * dev and is exactly why the real one is not.
 */
export class InMemorySpendStore implements SpendStore {
  #limits = new Map<string, SpendLimit>();
  #settled = new Map<string, number>();
  #reservations = new Map<string, Reservation>();
  #ledger: LedgerEntry[] = [];
  /** Per-org serialization: each org's operations chain onto the previous one. */
  #locks = new Map<string, Promise<unknown>>();
  #counter = 0;

  setLimit(limit: SpendLimit): void {
    this.#limits.set(limit.orgId, limit);
  }

  /** Serialize `fn` against other operations on the same org. */
  async #withLock<T>(orgId: string, fn: () => T | Promise<T>): Promise<T> {
    const prior = this.#locks.get(orgId) ?? Promise.resolve();
    // Swallow the predecessor's rejection: a failed reservation must not poison
    // the chain for every later request on the same org.
    const run = prior.then(fn, fn);
    this.#locks.set(
      orgId,
      run.catch(() => undefined),
    );
    return run;
  }

  #sweep(): void {
    const cutoff = Date.now() - RESERVATION_TTL_MS;
    for (const [id, reservation] of this.#reservations) {
      if (reservation.createdAt < cutoff) this.#reservations.delete(id);
    }
  }

  #computeState(orgId: string): SpendState {
    this.#sweep();
    const limit = this.#limits.get(orgId) ?? DEFAULT_LIMIT(orgId);
    const spentUsd = this.#settled.get(orgId) ?? 0;

    let reservedUsd = 0;
    for (const reservation of this.#reservations.values()) {
      if (reservation.orgId === orgId) reservedUsd += reservation.estimatedUsd;
    }

    const availableUsd = Math.max(0, limit.hardLimitUsd - spentUsd - reservedUsd);
    return {
      limit,
      spentUsd,
      reservedUsd,
      availableUsd,
      softLimitReached:
        spentUsd + reservedUsd >= limit.hardLimitUsd * (limit.softLimitPct / 100),
      hardLimitReached: spentUsd + reservedUsd >= limit.hardLimitUsd,
    };
  }

  async getState(orgId: string): Promise<SpendState> {
    return this.#computeState(orgId);
  }

  async reserve(orgId: string, estimatedUsd: number): Promise<string> {
    return this.#withLock(orgId, () => {
      const state = this.#computeState(orgId);

      if (state.hardLimitReached) {
        throw new GatewayError(
          "spend-cap-reached",
          `Spend cap reached: $${state.spentUsd.toFixed(2)} of ` +
            `$${state.limit.hardLimitUsd.toFixed(2)} ${state.limit.period} limit consumed.`,
          { state },
        );
      }

      // Projected-spend check. §8.2: reject before the provider call if the
      // request could cross the cap, rather than discovering it afterward.
      if (estimatedUsd > state.availableUsd) {
        throw new GatewayError(
          "spend-cap-reached",
          `This request could cost up to $${estimatedUsd.toFixed(4)} but only ` +
            `$${state.availableUsd.toFixed(4)} of headroom remains against the ` +
            `$${state.limit.hardLimitUsd.toFixed(2)} ${state.limit.period} cap.`,
          { state, estimatedUsd },
        );
      }

      const id = `rsv_${++this.#counter}`;
      this.#reservations.set(id, {
        id,
        orgId,
        estimatedUsd,
        createdAt: Date.now(),
      });
      return id;
    });
  }

  async finalize(reservationId: string, entry: LedgerEntry): Promise<void> {
    return this.#withLock(entry.orgId, () => {
      this.#reservations.delete(reservationId);
      this.#settled.set(
        entry.orgId,
        (this.#settled.get(entry.orgId) ?? 0) + entry.billedUsd,
      );
      this.#ledger.push(entry);
    });
  }

  async release(reservationId: string): Promise<void> {
    const reservation = this.#reservations.get(reservationId);
    if (!reservation) return;
    return this.#withLock(reservation.orgId, () => {
      this.#reservations.delete(reservationId);
    });
  }

  async entries(orgId: string): Promise<LedgerEntry[]> {
    return this.#ledger.filter((e) => e.orgId === orgId);
  }
}

const DEFAULT_LIMIT = (orgId: string): SpendLimit => ({
  orgId,
  period: "monthly",
  hardLimitUsd: 250,
  softLimitPct: 80,
  actionOnHard: "block",
});

/** Apply an org's markup to arrive at the billed figure. */
export function applyMarkup(costUsd: number, markupPct: number): number {
  return costUsd * (1 + markupPct / 100);
}

export function usageFrom(
  candidate: RoutingCandidate,
  inputTokens: number,
  outputTokens: number,
  markupPct: number,
): Usage {
  const costUsd = costOf(candidate, inputTokens, outputTokens);
  return {
    inputTokens,
    outputTokens,
    costUsd,
    billedUsd: applyMarkup(costUsd, markupPct),
  };
}

export { RESERVATION_TTL_MS };
export type { LedgerEntry };
