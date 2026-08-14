import { InMemoryConversationStore } from "./store";

/**
 * Request context.
 *
 * Phase 1 owns real auth, orgs, and memberships (§14). Until then the console
 * runs against a single seeded organization, and this file is the only place
 * that knows where the caller's identity comes from — `currentContext()`
 * becomes a session lookup and nothing else changes.
 *
 * Policy and spend used to live here too. They don't any more: the gateway owns
 * both, and the console asks. That is the point of §4.1 — one place where
 * enforcement can happen, and the app layer is not it.
 */

export const DEV_ORG_ID = "00000000-0000-4000-8000-000000000001";
export const DEV_USER_ID = "00000000-0000-4000-8000-000000000002";

export interface RequestContext {
  orgId: string;
  userId: string;
  orgName: string;
}

export function currentContext(): RequestContext {
  return {
    orgId: DEV_ORG_ID,
    userId: DEV_USER_ID,
    orgName: process.env.CROWELM_ORG_NAME ?? "Crowe Logic",
  };
}

/**
 * Conversation storage.
 *
 * Stashed on globalThis so Next's dev server does not hand out a fresh store on
 * every hot reload — without this, conversations reset whenever a file is saved.
 * Process-local and therefore not durable; the Supabase implementation lands in
 * phase 1.
 */
const globalStores = globalThis as unknown as {
  __crowelmConversations?: InMemoryConversationStore;
};

export function conversationStore(): InMemoryConversationStore {
  globalStores.__crowelmConversations ??= new InMemoryConversationStore();
  return globalStores.__crowelmConversations;
}
