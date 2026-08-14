import type { Conversation, Message } from "./types";

/**
 * Conversation persistence.
 *
 * Interface-shaped so the Supabase implementation replaces this one without the
 * routes changing. The in-memory version below is process-local and resets on
 * restart — adequate for development, and deliberately not adequate for
 * anything else.
 *
 * The important property is the message shape, not the storage: messages are
 * normalized rows with a `parentId`, from the first commit. §5.2 flags this as
 * the highest-risk part of the eventual migration precisely because retrofitting
 * it onto a stored JSON blob is painful — so it is never a blob here.
 */
export interface ConversationStore {
  createConversation(input: {
    orgId: string;
    userId: string;
    title?: string | null;
  }): Promise<Conversation>;
  listConversations(orgId: string, userId: string): Promise<Conversation[]>;
  getConversation(id: string): Promise<Conversation | undefined>;
  renameConversation(id: string, title: string): Promise<void>;
  deleteConversation(id: string): Promise<void>;
  listMessages(conversationId: string): Promise<Message[]>;
  appendMessage(message: Message): Promise<void>;
  updateMessage(id: string, patch: Partial<Message>): Promise<void>;
}

export class InMemoryConversationStore implements ConversationStore {
  #conversations = new Map<string, Conversation>();
  #messages = new Map<string, Message[]>();

  async createConversation(input: {
    orgId: string;
    userId: string;
    title?: string | null;
  }): Promise<Conversation> {
    const now = new Date().toISOString();
    const conversation: Conversation = {
      id: crypto.randomUUID(),
      orgId: input.orgId,
      userId: input.userId,
      title: input.title ?? null,
      archived: false,
      createdAt: now,
      updatedAt: now,
    };
    this.#conversations.set(conversation.id, conversation);
    this.#messages.set(conversation.id, []);
    return conversation;
  }

  async listConversations(orgId: string, userId: string): Promise<Conversation[]> {
    // The org filter is the application-code stand-in for the RLS policy in
    // §5.3. The gateway connects with a service role and so sits outside the
    // user session — §5.3 calls that a deliberate exception whose tenancy
    // checks must be tested rather than assumed. This is that check.
    return [...this.#conversations.values()]
      .filter((c) => c.orgId === orgId && c.userId === userId && !c.archived)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getConversation(id: string): Promise<Conversation | undefined> {
    return this.#conversations.get(id);
  }

  async renameConversation(id: string, title: string): Promise<void> {
    const conversation = this.#conversations.get(id);
    if (!conversation) return;
    conversation.title = title;
    conversation.updatedAt = new Date().toISOString();
  }

  async deleteConversation(id: string): Promise<void> {
    this.#conversations.delete(id);
    this.#messages.delete(id);
  }

  async listMessages(conversationId: string): Promise<Message[]> {
    return this.#messages.get(conversationId) ?? [];
  }

  async appendMessage(message: Message): Promise<void> {
    const list = this.#messages.get(message.conversationId);
    if (!list) throw new Error(`Unknown conversation ${message.conversationId}`);
    list.push(message);
    const conversation = this.#conversations.get(message.conversationId);
    if (conversation) conversation.updatedAt = message.createdAt;
  }

  async updateMessage(id: string, patch: Partial<Message>): Promise<void> {
    for (const list of this.#messages.values()) {
      const index = list.findIndex((m) => m.id === id);
      if (index !== -1) {
        list[index] = { ...list[index]!, ...patch };
        return;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Branch resolution
// ---------------------------------------------------------------------------

export interface BranchPoint {
  /** Index of the displayed message among its siblings, 1-based for display. */
  position: number;
  total: number;
  siblingIds: string[];
}

export interface ResolvedThread {
  /** The messages along the active path, root to leaf. */
  path: Message[];
  /** Branch metadata keyed by message id, present only where siblings exist. */
  branches: Map<string, BranchPoint>;
}

/**
 * Walk the message tree into a linear thread.
 *
 * Regenerating an answer or editing a question creates a sibling under the same
 * parent rather than overwriting history, so the stored shape is a tree and the
 * displayed shape is one path through it. `leafId` picks which path; without it
 * the newest sibling wins at each step, which is what a user expects after a
 * regenerate.
 */
export function resolveThread(messages: Message[], leafId?: string): ResolvedThread {
  const byParent = new Map<string | null, Message[]>();
  for (const message of messages) {
    const siblings = byParent.get(message.parentId) ?? [];
    siblings.push(message);
    byParent.set(message.parentId, siblings);
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  // When a specific leaf is requested, collect its ancestors so the walk below
  // follows that path instead of defaulting to the newest sibling.
  const preferred = new Set<string>();
  if (leafId) {
    const byId = new Map(messages.map((m) => [m.id, m]));
    let cursor = byId.get(leafId);
    while (cursor) {
      preferred.add(cursor.id);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
  }

  const path: Message[] = [];
  const branches = new Map<string, BranchPoint>();
  let parentId: string | null = null;

  while (true) {
    const siblings = byParent.get(parentId);
    if (!siblings || siblings.length === 0) break;

    const chosen =
      siblings.find((m) => preferred.has(m.id)) ?? siblings[siblings.length - 1]!;

    if (siblings.length > 1) {
      branches.set(chosen.id, {
        position: siblings.indexOf(chosen) + 1,
        total: siblings.length,
        siblingIds: siblings.map((m) => m.id),
      });
    }

    path.push(chosen);
    parentId = chosen.id;
  }

  return { path, branches };
}

/** Derive a conversation title from its first user message. */
export function deriveTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return "New conversation";
  return cleaned.length > 60 ? `${cleaned.slice(0, 57)}…` : cleaned;
}
