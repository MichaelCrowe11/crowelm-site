import { InMemorySpendStore } from "./gateway/spend";
import { InMemoryConversationStore } from "./store";
import type { OrgPolicy } from "./types";

/**
 * Development context.
 *
 * Phase 1 of the build owns real auth, orgs, and memberships (§14). Until then
 * the console runs against a single seeded organization so the surfaces that
 * depend on policy and spend — which are the reason for the build — can be
 * developed and demonstrated now.
 *
 * Everything here is replaced, not extended: `currentContext()` becomes a
 * session lookup, and the two stores become their Supabase implementations.
 * Nothing outside this file knows where the org came from.
 */

export const DEV_ORG_ID = "00000000-0000-4000-8000-000000000001";
export const DEV_USER_ID = "00000000-0000-4000-8000-000000000002";

export interface RequestContext {
  orgId: string;
  userId: string;
  orgName: string;
  policy: OrgPolicy;
  markupPct: number;
}

/**
 * Two env knobs exist so the behaviours that justify this build can be
 * exercised without editing code or waiting to spend real money:
 *
 *   CROWELM_DEV_REQUIRE_ZDR=1        require zero retention for this org
 *   CROWELM_DEV_SPEND_CAP=0.01       set the monthly cap, in dollars
 *   CROWELM_DEV_ALLOWED_PROVIDERS=…  comma-separated provider allowlist
 *
 * With ZDR required, the Apex lane can no longer serve Fable 5 — which does not
 * offer zero retention — so it resolves to Opus 5 and records the skip. With a
 * cap of a cent, the next request is refused with a 402 before any provider is
 * called. With an allowlist that excludes every seeded candidate, requests are
 * refused with a 409 rather than quietly served by a non-compliant endpoint.
 *
 * These are the real code paths, not simulations of them — which is the point.
 * The 409 in particular is the one §8.3 warns about: a silent fallback there is
 * a contract breach you would not discover until audit, so it should be easy to
 * confirm it fails loudly.
 */
const REQUIRE_ZDR = process.env.CROWELM_DEV_REQUIRE_ZDR === "1";

const ALLOWED_PROVIDERS = (process.env.CROWELM_DEV_ALLOWED_PROVIDERS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean) as OrgPolicy["allowedProviders"];

const DEV_POLICY: OrgPolicy = {
  orgId: DEV_ORG_ID,
  allowedProviders: ALLOWED_PROVIDERS,
  requireZeroRetention: REQUIRE_ZDR,
  allowTrainingUse: false,
  dataResidency: null,
  retentionDays: null,
  // Bumped alongside the setting so a routing_log row records which policy was
  // in force, the way a real policy write would.
  policyVersion: REQUIRE_ZDR ? 2 : 1,
};

export function currentContext(): RequestContext {
  return {
    orgId: DEV_ORG_ID,
    userId: DEV_USER_ID,
    orgName: "Crowe Logic",
    policy: DEV_POLICY,
    markupPct: 20,
  };
}

/**
 * Process-wide singletons.
 *
 * Stashed on globalThis so Next's dev server does not hand out a fresh store on
 * every hot reload — without this, conversations and the spend ledger reset
 * whenever a file is saved.
 */
const globalStores = globalThis as unknown as {
  __crowelmConversations?: InMemoryConversationStore;
  __crowelmSpend?: InMemorySpendStore;
};

export function conversationStore(): InMemoryConversationStore {
  globalStores.__crowelmConversations ??= new InMemoryConversationStore();
  return globalStores.__crowelmConversations;
}

export function spendStore(): InMemorySpendStore {
  if (!globalStores.__crowelmSpend) {
    const store = new InMemorySpendStore();
    store.setLimit({
      orgId: DEV_ORG_ID,
      period: "monthly",
      hardLimitUsd: Number(process.env.CROWELM_DEV_SPEND_CAP ?? 25),
      softLimitPct: 80,
      actionOnHard: "block",
    });
    globalStores.__crowelmSpend = store;
  }
  return globalStores.__crowelmSpend;
}
