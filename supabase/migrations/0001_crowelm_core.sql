-- CroweLM core schema
--
-- Implements §5.1 of docs/crowelm-platform-spec.md.
--
-- Two deliberate departures from the document, both because this file has to
-- actually run:
--
--   1. Everything lives in a dedicated `crowelm` schema rather than `public`.
--      The spec names tables `users` and `api_keys`, which collide head-on with
--      existing tables in the Crowe Logic Supabase project. A namespaced schema
--      means CroweLM can share a database without either system being able to
--      damage the other, and it keeps `\dt` in the other application readable.
--
--   2. Statement order is corrected. The spec's §5.1 listing has three forward
--      references — org_policies.updated_by → users, conversations.folder_id →
--      folders, spend_limits.api_key_id → api_keys — each naming a table defined
--      later in the block. Postgres rejects the first one. Tables are ordered by
--      dependency below.
--
-- One table is added that the spec does not list: `spend_reservations`. §8.2
-- requires that a reservation survive a gateway crash, which means it cannot
-- live only in process memory. See the comment on that table.

create schema if not exists crowelm;
create extension if not exists "pgcrypto";      -- gen_random_uuid()
create extension if not exists "citext";        -- case-insensitive email
create extension if not exists "vector";        -- pgvector, for chunks.embedding

-- ---------------------------------------------------------------------------
-- Tenancy
-- ---------------------------------------------------------------------------

create table crowelm.organizations (
  id              uuid primary key default gen_random_uuid(),
  slug            text unique not null,
  name            text not null,
  plan            text not null default 'standard',
  status          text not null default 'active'
                    check (status in ('active', 'suspended', 'closed')),
  created_at      timestamptz not null default now()
);

create table crowelm.users (
  id              uuid primary key default gen_random_uuid(),
  email           citext unique not null,
  name            text,
  avatar_url      text,
  auth_provider   text not null default 'email',
  status          text not null default 'active',
  -- Migration provenance. Every row carried over from Open WebUI keeps the id
  -- it had there, which is what makes the §6.3 parity gates checkable after the
  -- fact rather than only during the run.
  legacy_owui_id  text unique,
  created_at      timestamptz not null default now(),
  last_active_at  timestamptz
);

create table crowelm.memberships (
  user_id     uuid not null references crowelm.users(id) on delete cascade,
  org_id      uuid not null references crowelm.organizations(id) on delete cascade,
  role        text not null check (role in ('owner', 'admin', 'member', 'viewer')),
  created_at  timestamptz not null default now(),
  primary key (user_id, org_id)
);

create index on crowelm.memberships (org_id);

create table crowelm.org_policies (
  org_id                  uuid primary key
                            references crowelm.organizations(id) on delete cascade,
  allowed_providers       text[] not null default '{}',
  require_zero_retention  boolean not null default false,
  allow_training_use      boolean not null default false,
  data_residency          text check (data_residency in ('us', 'eu')),
  retention_days          integer,
  -- Bumped on every write. A routing_log row records the version in force when
  -- a request was served, so a policy change is reconstructable after the fact.
  policy_version          integer not null default 1,
  updated_at              timestamptz not null default now(),
  updated_by              uuid references crowelm.users(id)
);

-- ---------------------------------------------------------------------------
-- Conversation
-- ---------------------------------------------------------------------------

create table crowelm.folders (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references crowelm.organizations(id) on delete cascade,
  user_id     uuid not null references crowelm.users(id) on delete cascade,
  name        text not null,
  parent_id   uuid references crowelm.folders(id) on delete cascade,
  created_at  timestamptz not null default now()
);

create table crowelm.conversations (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references crowelm.organizations(id) on delete cascade,
  user_id         uuid not null references crowelm.users(id) on delete cascade,
  title           text,
  folder_id       uuid references crowelm.folders(id) on delete set null,
  archived        boolean not null default false,
  legacy_owui_id  text unique,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index on crowelm.conversations (org_id, updated_at desc);
create index on crowelm.conversations (user_id, updated_at desc);

create table crowelm.messages (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null
                     references crowelm.conversations(id) on delete cascade,
  -- Branching. Regenerate and edit-and-resend create siblings under a shared
  -- parent rather than mutating history. §5.2 flags reconstructing these links
  -- from Open WebUI's nested JSON blob as the riskiest transform in the
  -- migration; normalizing here is what makes it a one-time cost.
  parent_id        uuid references crowelm.messages(id) on delete cascade,
  role             text not null check (role in ('user', 'assistant', 'system', 'tool')),
  -- Content blocks, never flat text. Multimodal content, tool calls, and
  -- citations are all blocks; storing text would guarantee a second migration.
  content          jsonb not null,
  lane_id          text,
  model_id         text,
  usage            jsonb,
  provenance       jsonb,
  finish_reason    text,
  created_at       timestamptz not null default now()
);

create index on crowelm.messages (conversation_id, created_at);
create index on crowelm.messages (parent_id);

-- ---------------------------------------------------------------------------
-- Models and access
-- ---------------------------------------------------------------------------

create table crowelm.models (
  id                        text primary key,   -- 'anthropic/claude-opus-5'
  provider                  text not null,
  display_name              text not null,
  context_window            integer not null,
  input_cost_per_mtok       numeric(10,4) not null,
  output_cost_per_mtok      numeric(10,4) not null,
  supports_vision           boolean not null default false,
  supports_tools            boolean not null default false,
  zero_retention_available  boolean not null default false,
  -- Some models mandate retention and cannot run under a zero-retention org at
  -- all — a different condition from merely lacking a guarantee, and the
  -- routing log distinguishes them.
  requires_retention        boolean not null default false,
  enabled                   boolean not null default true
);

create table crowelm.org_model_access (
  org_id      uuid not null references crowelm.organizations(id) on delete cascade,
  model_id    text not null references crowelm.models(id) on delete cascade,
  markup_pct  numeric(5,2) not null default 0,
  primary key (org_id, model_id)
);

-- ---------------------------------------------------------------------------
-- Spend control
-- ---------------------------------------------------------------------------

create table crowelm.api_keys (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references crowelm.organizations(id) on delete cascade,
  name          text not null,
  -- Argon2id encoded hash. Plaintext is never stored, never logged, and shown
  -- once at creation (§13).
  key_hash      text not null unique,
  -- Non-secret display fragment, e.g. 'clm_live_a1b2'. Indexed so verification
  -- narrows to one candidate row and runs exactly one Argon2 check per request
  -- rather than one per key in the table.
  key_prefix    text not null,
  scopes        text[] not null default '{chat}',
  revoked_at    timestamptz,
  last_used_at  timestamptz,
  created_at    timestamptz not null default now()
);

create index on crowelm.api_keys (key_prefix) where revoked_at is null;
create index on crowelm.api_keys (org_id);

create table crowelm.spend_limits (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references crowelm.organizations(id) on delete cascade,
  api_key_id      uuid references crowelm.api_keys(id) on delete cascade, -- null = org-wide
  period          text not null check (period in ('daily', 'monthly')),
  hard_limit_usd  numeric(12,2) not null,
  soft_limit_pct  integer not null default 80,
  action_on_hard  text not null default 'block' check (action_on_hard in ('block', 'degrade')),
  created_at      timestamptz not null default now()
);

create unique index on crowelm.spend_limits (org_id) where api_key_id is null;
create index on crowelm.spend_limits (api_key_id);

create table crowelm.spend_ledger (
  id              bigserial primary key,
  org_id          uuid not null references crowelm.organizations(id),
  user_id         uuid references crowelm.users(id),
  api_key_id      uuid references crowelm.api_keys(id),
  model_id        text not null,
  input_tokens    integer not null,
  output_tokens   integer not null,
  cost_usd        numeric(12,6) not null,   -- our cost at provider rates
  billed_usd      numeric(12,6) not null,   -- client cost after markup
  request_id      uuid not null,
  created_at      timestamptz not null default now()
);

create index on crowelm.spend_ledger (org_id, created_at desc);
create index on crowelm.spend_ledger (api_key_id, created_at desc);

-- Not in §5.1, and required by §8.2.
--
-- A cap is enforced by reserving the worst-case cost before the provider is
-- called and reconciling down afterward. If those holds lived only in gateway
-- memory, a restart would silently release every in-flight reservation and let
-- concurrent requests overshoot the cap. Persisting them also lets more than
-- one gateway instance share a cap, which memory never could.
--
-- Rows are swept after the TTL, so a crashed request cannot strand headroom.
create table crowelm.spend_reservations (
  id             uuid primary key,
  org_id         uuid not null references crowelm.organizations(id) on delete cascade,
  estimated_usd  numeric(12,6) not null,
  created_at     timestamptz not null default now()
);

create index on crowelm.spend_reservations (org_id, created_at);

-- ---------------------------------------------------------------------------
-- Knowledge / RAG
-- ---------------------------------------------------------------------------

create table crowelm.knowledge_bases (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references crowelm.organizations(id) on delete cascade,
  name        text not null,
  description text,
  created_by  uuid references crowelm.users(id),
  created_at  timestamptz not null default now()
);

create table crowelm.documents (
  id            uuid primary key default gen_random_uuid(),
  kb_id         uuid not null references crowelm.knowledge_bases(id) on delete cascade,
  filename      text not null,
  storage_path  text not null,
  mime_type     text,
  byte_size     bigint,
  status        text not null default 'pending'
                  check (status in ('pending', 'processing', 'ready', 'failed')),
  error         text,
  created_at    timestamptz not null default now()
);

create table crowelm.chunks (
  id            uuid primary key default gen_random_uuid(),
  document_id   uuid not null references crowelm.documents(id) on delete cascade,
  -- Denormalized from the document so the org filter applies inside the vector
  -- query rather than as a post-filter (§10). Post-filtering an ANN search
  -- returns fewer than k rows and silently degrades retrieval.
  org_id        uuid not null references crowelm.organizations(id) on delete cascade,
  content       text not null,
  ordinal       integer not null,
  token_count   integer,
  embedding     vector(1536)
);

create index on crowelm.chunks using hnsw (embedding vector_cosine_ops);
create index on crowelm.chunks (org_id);
create index on crowelm.chunks (document_id);

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------

create table crowelm.audit_log (
  id            bigserial primary key,
  org_id        uuid references crowelm.organizations(id),
  actor_id      uuid references crowelm.users(id),
  action        text not null,
  resource_type text,
  resource_id   text,
  metadata      jsonb,
  ip_address    inet,
  created_at    timestamptz not null default now()
);

create index on crowelm.audit_log (org_id, created_at desc);

-- The artifact handed to a client who asks to be shown their data never
-- touched a training-eligible endpoint. Separate from audit_log, written for
-- every request regardless of outcome, and immutable at the grant level rather
-- than by convention (§5.2).
create table crowelm.routing_log (
  request_id        uuid primary key,
  org_id            uuid not null references crowelm.organizations(id),
  model_requested   text not null,
  provider_used     text not null,
  endpoint_used     text not null,
  zero_retention    boolean not null,
  policy_version    integer not null,
  -- Candidates skipped by policy, and why. Without this a log row shows what
  -- was chosen but not that anything was refused.
  rejected          jsonb not null default '[]'::jsonb,
  created_at        timestamptz not null default now()
);

create index on crowelm.routing_log (org_id, created_at desc);
