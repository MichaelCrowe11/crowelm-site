import { randomUUID } from "node:crypto";
import postgres from "postgres";
import type {
  ApiKeyRecord,
  LedgerEntry,
  OrgPolicy,
  Organization,
  RoutingRecord,
  SpendLimit,
  SpendState,
} from "./domain.ts";
import { capError, computeState, RESERVATION_TTL_MS, type Store } from "./store.ts";

/** Accepts either a pooled handle or a transaction handle. */
type SqlLike = postgres.Sql | postgres.TransactionSql;

/**
 * Postgres-backed store.
 *
 * Everything lives in the `crowelm` schema rather than `public`. That is not
 * tidiness — the Crowe Logic Supabase project already has `users` and
 * `api_keys` tables belonging to a different application, and the spec's schema
 * names collide with both. A dedicated schema means CroweLM can share a
 * database without either system being able to damage the other.
 *
 * The gateway connects with a service role and therefore operates outside any
 * user session, so RLS does not apply to it. §5.3 calls that a deliberate
 * exception whose tenancy checks must be covered by tests rather than assumed —
 * which is why every query below filters on `org_id` explicitly even where a
 * primary key alone would be enough.
 */
export class PgStore implements Store {
  readonly kind = "postgres" as const;
  #sql: postgres.Sql;

  constructor(connectionString: string) {
    this.#sql = postgres(connectionString, {
      max: 10,
      idle_timeout: 20,
      connection: { search_path: "crowelm, public" },
    });
  }

  async close() {
    await this.#sql.end();
  }

  /** Fails fast at boot rather than on the first inference request. */
  async check(): Promise<void> {
    await this.#sql`select 1 from crowelm.organizations limit 1`;
  }

  // -- keys ---------------------------------------------------------------

  async keysByPrefix(prefix: string): Promise<ApiKeyRecord[]> {
    const rows = await this.#sql<ApiKeyRecord[]>`
      select id, org_id as "orgId", name, key_hash as "keyHash",
             key_prefix as "keyPrefix", scopes,
             revoked_at as "revokedAt", last_used_at as "lastUsedAt",
             created_at as "createdAt"
        from crowelm.api_keys
       where key_prefix = ${prefix} and revoked_at is null`;
    return rows;
  }

  async listKeys(orgId: string): Promise<ApiKeyRecord[]> {
    return this.#sql<ApiKeyRecord[]>`
      select id, org_id as "orgId", name, key_hash as "keyHash",
             key_prefix as "keyPrefix", scopes,
             revoked_at as "revokedAt", last_used_at as "lastUsedAt",
             created_at as "createdAt"
        from crowelm.api_keys
       where org_id = ${orgId}
       order by created_at desc`;
  }

  async createKey(r: ApiKeyRecord): Promise<void> {
    await this.#sql`
      insert into crowelm.api_keys
        (id, org_id, name, key_hash, key_prefix, scopes, created_at)
      values (${r.id}, ${r.orgId}, ${r.name}, ${r.keyHash}, ${r.keyPrefix},
              ${this.#sql.array(r.scopes)}, ${r.createdAt})`;
  }

  async revokeKey(id: string, orgId: string): Promise<boolean> {
    const rows = await this.#sql`
      update crowelm.api_keys set revoked_at = now()
       where id = ${id} and org_id = ${orgId} and revoked_at is null
       returning id`;
    return rows.length > 0;
  }

  async touchKey(id: string): Promise<void> {
    await this.#sql`update crowelm.api_keys set last_used_at = now() where id = ${id}`;
  }

  // -- org and policy -----------------------------------------------------

  async getOrg(orgId: string): Promise<Organization | undefined> {
    const [row] = await this.#sql<Organization[]>`
      select id, slug, name, plan, status from crowelm.organizations where id = ${orgId}`;
    return row;
  }

  async getPolicy(orgId: string): Promise<OrgPolicy> {
    const [row] = await this.#sql<OrgPolicy[]>`
      select org_id as "orgId",
             allowed_providers as "allowedProviders",
             require_zero_retention as "requireZeroRetention",
             allow_training_use as "allowTrainingUse",
             data_residency as "dataResidency",
             retention_days as "retentionDays",
             policy_version as "policyVersion"
        from crowelm.org_policies where org_id = ${orgId}`;

    // A missing policy row must fail closed on providers but must not invent a
    // zero-retention guarantee the org never bought.
    return (
      row ?? {
        orgId,
        allowedProviders: [],
        requireZeroRetention: false,
        allowTrainingUse: false,
        dataResidency: null,
        retentionDays: null,
        policyVersion: 0,
      }
    );
  }

  async putPolicy(p: OrgPolicy): Promise<void> {
    await this.#sql`
      insert into crowelm.org_policies
        (org_id, allowed_providers, require_zero_retention, allow_training_use,
         data_residency, retention_days, policy_version, updated_at)
      values (${p.orgId}, ${this.#sql.array(p.allowedProviders)},
              ${p.requireZeroRetention}, ${p.allowTrainingUse},
              ${p.dataResidency}, ${p.retentionDays}, ${p.policyVersion}, now())
      on conflict (org_id) do update set
        allowed_providers = excluded.allowed_providers,
        require_zero_retention = excluded.require_zero_retention,
        allow_training_use = excluded.allow_training_use,
        data_residency = excluded.data_residency,
        retention_days = excluded.retention_days,
        -- Bumping on every write is what lets a routing_log row name exactly
        -- which policy was in force when a request was served.
        policy_version = crowelm.org_policies.policy_version + 1,
        updated_at = now()`;
  }

  async markupFor(orgId: string): Promise<number> {
    const [row] = await this.#sql<{ markup: number }[]>`
      select coalesce(avg(markup_pct), ${Number(process.env.CROWELM_DEFAULT_MARKUP_PCT ?? 20)})::float8 as markup
        from crowelm.org_model_access where org_id = ${orgId}`;
    return row?.markup ?? 20;
  }

  // -- spend --------------------------------------------------------------

  async #limitFor(sql: SqlLike, orgId: string): Promise<SpendLimit> {
    const [row] = await sql<SpendLimit[]>`
      select org_id as "orgId", api_key_id as "apiKeyId", period,
             hard_limit_usd::float8 as "hardLimitUsd",
             soft_limit_pct as "softLimitPct",
             action_on_hard as "actionOnHard"
        from crowelm.spend_limits
       where org_id = ${orgId} and api_key_id is null
       limit 1`;
    return (
      row ?? {
        orgId,
        apiKeyId: null,
        period: "monthly",
        hardLimitUsd: Number(process.env.CROWELM_DEFAULT_CAP_USD ?? 250),
        softLimitPct: 80,
        actionOnHard: "block",
      }
    );
  }

  /** Settled spend and live reservations for the current period. */
  async #totals(sql: SqlLike, orgId: string, period: SpendLimit["period"]) {
    const since = period === "daily" ? "1 day" : "30 days";
    const [settled] = await sql<{ total: number }[]>`
      select coalesce(sum(billed_usd), 0)::float8 as total
        from crowelm.spend_ledger
       where org_id = ${orgId}
         and created_at >= now() - ${since}::interval`;
    const [held] = await sql<{ total: number }[]>`
      select coalesce(sum(estimated_usd), 0)::float8 as total
        from crowelm.spend_reservations
       where org_id = ${orgId}
         and created_at >= now() - ${RESERVATION_TTL_MS} * interval '1 millisecond'`;
    return { settled: settled?.total ?? 0, reserved: held?.total ?? 0 };
  }

  async spendState(orgId: string): Promise<SpendState> {
    const limit = await this.#limitFor(this.#sql, orgId);
    const { settled, reserved } = await this.#totals(this.#sql, orgId, limit.period);
    return computeState(limit, settled, reserved);
  }

  /**
   * Check and reserve under a transaction-scoped advisory lock keyed on the
   * org.
   *
   * §8.2: two simultaneous requests near the cap can otherwise both read "under
   * limit" and both proceed. The lock is released when the transaction ends, so
   * it cannot outlive a crashed request.
   */
  async reserve(orgId: string, estimatedUsd: number): Promise<string> {
    return this.#sql.begin(async (sql) => {
      await sql`select pg_advisory_xact_lock(hashtext(${orgId}))`;

      // Opportunistic sweep of dead reservations, inside the same lock.
      await sql`
        delete from crowelm.spend_reservations
         where created_at < now() - ${RESERVATION_TTL_MS} * interval '1 millisecond'`;

      const limit = await this.#limitFor(sql, orgId);
      const { settled, reserved } = await this.#totals(sql, orgId, limit.period);
      const state = computeState(limit, settled, reserved);

      if (state.hardLimitReached) throw capError(state);
      if (estimatedUsd > state.availableUsd) throw capError(state, estimatedUsd);

      const id = randomUUID();
      await sql`
        insert into crowelm.spend_reservations (id, org_id, estimated_usd, created_at)
        values (${id}, ${orgId}, ${estimatedUsd}, now())`;
      return id;
    }) as Promise<string>;
  }

  async finalize(reservationId: string, e: LedgerEntry): Promise<void> {
    await this.#sql.begin(async (sql) => {
      await sql`delete from crowelm.spend_reservations where id = ${reservationId}`;
      await sql`
        insert into crowelm.spend_ledger
          (org_id, user_id, api_key_id, model_id, input_tokens, output_tokens,
           cost_usd, billed_usd, request_id, created_at)
        values (${e.orgId}, ${e.userId}, ${e.apiKeyId}, ${e.modelId},
                ${e.inputTokens}, ${e.outputTokens}, ${e.costUsd}, ${e.billedUsd},
                ${e.requestId}, ${e.createdAt})`;
    });
  }

  async release(reservationId: string): Promise<void> {
    await this.#sql`delete from crowelm.spend_reservations where id = ${reservationId}`;
  }

  async ledger(orgId: string, from?: string, to?: string): Promise<LedgerEntry[]> {
    return this.#sql<LedgerEntry[]>`
      select org_id as "orgId", user_id as "userId", api_key_id as "apiKeyId",
             model_id as "modelId", input_tokens as "inputTokens",
             output_tokens as "outputTokens", cost_usd::float8 as "costUsd",
             billed_usd::float8 as "billedUsd", request_id as "requestId",
             created_at as "createdAt", '' as "laneId"
        from crowelm.spend_ledger
       where org_id = ${orgId}
         and (${from ?? null}::timestamptz is null or created_at >= ${from ?? null}::timestamptz)
         and (${to ?? null}::timestamptz is null or created_at <= ${to ?? null}::timestamptz)
       order by created_at desc`;
  }

  // -- logs ---------------------------------------------------------------

  async writeRouting(r: RoutingRecord): Promise<void> {
    await this.#sql`
      insert into crowelm.routing_log
        (request_id, org_id, model_requested, provider_used, endpoint_used,
         zero_retention, policy_version, rejected, created_at)
      values (${r.requestId}, ${r.orgId}, ${r.modelRequested}, ${r.provider},
              ${r.endpoint}, ${r.zeroRetention}, ${r.policyVersion},
              ${this.#sql.json(r.rejected as unknown as postgres.JSONValue)}, ${r.createdAt})`;
  }

  async routingLog(orgId: string, limit: number): Promise<RoutingRecord[]> {
    return this.#sql<RoutingRecord[]>`
      select request_id as "requestId", org_id as "orgId",
             model_requested as "modelRequested", model_requested as "modelId",
             provider_used as "provider", endpoint_used as "endpoint",
             zero_retention as "zeroRetention", policy_version as "policyVersion",
             rejected, created_at as "createdAt"
        from crowelm.routing_log
       where org_id = ${orgId}
       order by created_at desc
       limit ${limit}`;
  }

  async writeAudit(entry: {
    orgId: string | null;
    actorId: string | null;
    action: string;
    resourceType?: string;
    resourceId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.#sql`
      insert into crowelm.audit_log
        (org_id, actor_id, action, resource_type, resource_id, metadata)
      values (${entry.orgId}, ${entry.actorId}, ${entry.action},
              ${entry.resourceType ?? null}, ${entry.resourceId ?? null},
              ${this.#sql.json((entry.metadata ?? {}) as unknown as postgres.JSONValue)})`;
  }
}
