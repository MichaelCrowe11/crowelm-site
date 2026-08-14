import { randomUUID } from "node:crypto";
import type {
  ApiKeyRecord,
  LedgerEntry,
  OrgPolicy,
  Organization,
  RoutingRecord,
  SpendLimit,
  SpendState,
} from "./domain.ts";
import { GatewayError } from "./domain.ts";

/**
 * Everything the gateway persists.
 *
 * Two implementations exist: Postgres (authoritative) and in-memory (so the
 * service runs with no database while phase 1 is still landing). The interface
 * is the contract between them, and the routes never learn which one they got.
 */
export interface Store {
  readonly kind: "postgres" | "memory";

  /** Candidate keys sharing a prefix. Callers Argon2-verify the survivors. */
  keysByPrefix(prefix: string): Promise<ApiKeyRecord[]>;
  listKeys(orgId: string): Promise<ApiKeyRecord[]>;
  createKey(record: ApiKeyRecord): Promise<void>;
  revokeKey(id: string, orgId: string): Promise<boolean>;
  touchKey(id: string): Promise<void>;

  getOrg(orgId: string): Promise<Organization | undefined>;
  getPolicy(orgId: string): Promise<OrgPolicy>;
  putPolicy(policy: OrgPolicy): Promise<void>;
  markupFor(orgId: string): Promise<number>;

  spendState(orgId: string): Promise<SpendState>;
  /** Serialized check-and-reserve. Throws `spend-cap-reached` if it will not fit. */
  reserve(orgId: string, estimatedUsd: number): Promise<string>;
  finalize(reservationId: string, entry: LedgerEntry): Promise<void>;
  release(reservationId: string): Promise<void>;
  ledger(orgId: string, from?: string, to?: string): Promise<LedgerEntry[]>;

  writeRouting(record: RoutingRecord): Promise<void>;
  routingLog(orgId: string, limit: number): Promise<RoutingRecord[]>;
  writeAudit(entry: {
    orgId: string | null;
    actorId: string | null;
    action: string;
    resourceType?: string;
    resourceId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
}

/** Reservations older than this are assumed dead and released (§8.2). */
export const RESERVATION_TTL_MS = 15 * 60 * 1000;

const DEFAULT_LIMIT = (orgId: string): SpendLimit => ({
  orgId,
  apiKeyId: null,
  period: "monthly",
  hardLimitUsd: Number(process.env.CROWELM_DEFAULT_CAP_USD ?? 250),
  softLimitPct: 80,
  actionOnHard: "block",
});

export function computeState(
  limit: SpendLimit,
  spentUsd: number,
  reservedUsd: number,
): SpendState {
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

export function capError(state: SpendState, estimatedUsd?: number): GatewayError {
  if (estimatedUsd !== undefined && !state.hardLimitReached) {
    return new GatewayError(
      "spend-cap-reached",
      `This request could cost up to $${estimatedUsd.toFixed(4)} but only ` +
        `$${state.availableUsd.toFixed(4)} of headroom remains against the ` +
        `$${state.limit.hardLimitUsd} ${state.limit.period} cap.`,
      { available: state.availableUsd, estimated: estimatedUsd },
    );
  }
  return new GatewayError(
    "spend-cap-reached",
    `Spend cap reached: $${state.spentUsd.toFixed(2)} of $${state.limit.hardLimitUsd} ` +
      `${state.limit.period} limit consumed.`,
    { spent: state.spentUsd, limit: state.limit.hardLimitUsd },
  );
}

// ---------------------------------------------------------------------------
// In-memory
// ---------------------------------------------------------------------------

interface Reservation {
  id: string;
  orgId: string;
  estimatedUsd: number;
  createdAt: number;
}

export class MemoryStore implements Store {
  readonly kind = "memory" as const;

  #keys = new Map<string, ApiKeyRecord>();
  #policies = new Map<string, OrgPolicy>();
  #limits = new Map<string, SpendLimit>();
  #orgs = new Map<string, Organization>();
  #settled = new Map<string, number>();
  #reservations = new Map<string, Reservation>();
  #ledger: LedgerEntry[] = [];
  #routing: RoutingRecord[] = [];
  #audit: unknown[] = [];
  /** Per-org serialization — the in-process stand-in for an advisory lock. */
  #locks = new Map<string, Promise<unknown>>();

  seedOrg(org: Organization, policy?: Partial<OrgPolicy>, limit?: Partial<SpendLimit>) {
    this.#orgs.set(org.id, org);
    this.#policies.set(org.id, {
      orgId: org.id,
      allowedProviders: [],
      requireZeroRetention: false,
      allowTrainingUse: false,
      dataResidency: null,
      retentionDays: null,
      policyVersion: 1,
      ...policy,
    });
    this.#limits.set(org.id, { ...DEFAULT_LIMIT(org.id), ...limit });
  }

  async #withLock<T>(orgId: string, fn: () => T | Promise<T>): Promise<T> {
    const prior = this.#locks.get(orgId) ?? Promise.resolve();
    // Swallow the predecessor's rejection so one refused request does not
    // poison the chain for every later request on the same org.
    const run = prior.then(fn, fn);
    this.#locks.set(
      orgId,
      run.catch(() => undefined),
    );
    return run;
  }

  #sweep() {
    const cutoff = Date.now() - RESERVATION_TTL_MS;
    for (const [id, r] of this.#reservations) {
      if (r.createdAt < cutoff) this.#reservations.delete(id);
    }
  }

  #state(orgId: string): SpendState {
    this.#sweep();
    const limit = this.#limits.get(orgId) ?? DEFAULT_LIMIT(orgId);
    let reserved = 0;
    for (const r of this.#reservations.values()) {
      if (r.orgId === orgId) reserved += r.estimatedUsd;
    }
    return computeState(limit, this.#settled.get(orgId) ?? 0, reserved);
  }

  async keysByPrefix(prefix: string) {
    return [...this.#keys.values()].filter(
      (k) => k.keyPrefix === prefix && !k.revokedAt,
    );
  }
  async listKeys(orgId: string) {
    return [...this.#keys.values()].filter((k) => k.orgId === orgId);
  }
  async createKey(record: ApiKeyRecord) {
    this.#keys.set(record.id, record);
  }
  async revokeKey(id: string, orgId: string) {
    const key = this.#keys.get(id);
    if (!key || key.orgId !== orgId) return false;
    key.revokedAt = new Date().toISOString();
    return true;
  }
  async touchKey(id: string) {
    const key = this.#keys.get(id);
    if (key) key.lastUsedAt = new Date().toISOString();
  }

  async getOrg(orgId: string) {
    return this.#orgs.get(orgId);
  }
  async getPolicy(orgId: string): Promise<OrgPolicy> {
    return (
      this.#policies.get(orgId) ?? {
        orgId,
        allowedProviders: [],
        requireZeroRetention: false,
        allowTrainingUse: false,
        dataResidency: null,
        retentionDays: null,
        policyVersion: 1,
      }
    );
  }
  async putPolicy(policy: OrgPolicy) {
    this.#policies.set(policy.orgId, policy);
  }
  async markupFor(orgId: string) {
    return Number(process.env.CROWELM_DEFAULT_MARKUP_PCT ?? 20);
  }

  async spendState(orgId: string) {
    return this.#state(orgId);
  }

  async reserve(orgId: string, estimatedUsd: number) {
    return this.#withLock(orgId, () => {
      const state = this.#state(orgId);
      if (state.hardLimitReached) throw capError(state);
      if (estimatedUsd > state.availableUsd) throw capError(state, estimatedUsd);
      const id = randomUUID();
      this.#reservations.set(id, {
        id,
        orgId,
        estimatedUsd,
        createdAt: Date.now(),
      });
      return id;
    });
  }

  async finalize(reservationId: string, entry: LedgerEntry) {
    await this.#withLock(entry.orgId, () => {
      this.#reservations.delete(reservationId);
      this.#settled.set(
        entry.orgId,
        (this.#settled.get(entry.orgId) ?? 0) + entry.billedUsd,
      );
      this.#ledger.push(entry);
    });
  }

  async release(reservationId: string) {
    const r = this.#reservations.get(reservationId);
    if (!r) return;
    await this.#withLock(r.orgId, () => {
      this.#reservations.delete(reservationId);
    });
  }

  async ledger(orgId: string, from?: string, to?: string) {
    return this.#ledger.filter(
      (e) =>
        e.orgId === orgId &&
        (!from || e.createdAt >= from) &&
        (!to || e.createdAt <= to),
    );
  }

  async writeRouting(record: RoutingRecord) {
    this.#routing.push(record);
  }
  async routingLog(orgId: string, limit: number) {
    return this.#routing
      .filter((r) => r.orgId === orgId)
      .slice(-limit)
      .reverse();
  }
  async writeAudit(entry: unknown) {
    this.#audit.push(entry);
  }
}
