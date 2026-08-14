# CroweLM Platform Specification v1.0

**Owner:** Crowe Logic, Inc.
**Document status:** Draft for engineering handoff
**Date:** August 13, 2026
**Scope:** Migration from white-labeled Open WebUI to a Crowe Logic owned LLM access platform

---

## 0. Executive Summary

CroweLM.com currently runs a white-labeled deployment of Open WebUI serving 57 users. That user count crossed a licensing threshold that makes the current configuration non-compliant. This document covers the compliance position, the four available paths, and a full architecture and migration specification for the recommended path.

**Headline finding:** you do not need an enterprise license to keep operating. You need it only to keep operating *white-labeled* on current Open WebUI releases. There are two zero-cost lawful paths available today, and the rebuild decision should be made on product strategy, not on license pressure.

**Recommendation:** execute Path A immediately to restore compliance this week, then build greenfield (Path D) on a 12 to 16 week timeline. Rationale in Section 2.

---

## 1. Compliance Position

### 1.1 What actually triggered

Open WebUI relicensed at v0.6.6 (April 19, 2025). The license is BSD-3-Clause plus a branding protection clause. The clause prohibits altering, removing, or obscuring Open WebUI branding, with three exemptions:

1. Deployments of 50 or fewer end users in any rolling 30-day window
2. Substantive contributor status plus written permission
3. An executed enterprise license

At 57 users you have exited exemption 1. Because CroweLM.com is white-labeled, the deployment is currently in material breach.

Two aggravating factors specific to your situation:

- **Co-branding is prohibited outright** at every tier except enterprise. Placing the Crowe Logic mark adjacent to or at comparable prominence to the Open WebUI mark is not a partial-compliance option.
- **"Powered by Open WebUI" alone is explicitly insufficient** if native branding is otherwise hidden.
- **Reseller posture matters.** Crowe Logic Gateway resells model access to clients. The vendor's guidance treats white-labeling for business or SaaS resale as requiring a license, and they publish separate partnership guidelines for agencies and resellers deploying on behalf of clients. Your deployment is closer to the case the clause was written for than a typical internal IT rollout.

Note that scale itself is not restricted. Unlimited users are permitted with branding intact. The restriction is on identity, not headcount.

### 1.2 The four paths

| Path | Cost | Time to compliance | What you get | What you give up |
|---|---|---|---|---|
| **A. Restore branding** | $0 | Hours | Full upstream updates, security patches, zero legal exposure | CroweLM brand identity in the product |
| **B. Fork v0.6.5** | $0 | Days | Pure BSD-3 code, permanent white-label rights, your own codebase | All upstream work since April 2025 (~16 months of features and security fixes), and you cannot merge post-0.6.5 upstream without inheriting the clause |
| **C. Enterprise license** | Quote required | Days to weeks | Legal white-label, upstream updates, vendor support | Recurring cost, vendor dependency, no equity in the platform |
| **D. Greenfield CroweLM** | Engineering time | 12 to 16 weeks | Full ownership, features Open WebUI cannot give you | Build and maintenance burden |

### 1.3 Path B caution

The v0.6.5 fork is explicitly blessed by the vendor and is legally clean. The trap is operational, not legal. Forking a chat platform frozen at April 2025 means you own every CVE in that tree from that date forward, in a dependency surface that includes FastAPI, a Svelte frontend, and a vector store. You inherit maintenance immediately and get no product differentiation for it. Treat Path B as a bridge, not a destination, and only if brand identity is urgent enough that Path A is unacceptable for the interim.

### 1.4 Hard constraint carried into the build

Whichever path is chosen, do not copy, port, or adapt any Open WebUI source released at v0.6.6 or later into CroweLM. Code at or before v0.6.5 is BSD-3 and may be reused provided the BSD-3 notice is preserved. Everything after is subject to the branding clause and cannot be laundered into a rebranded product. If any engineer on the handoff has read post-0.6.5 source, keep them off the corresponding CroweLM modules and document the separation. The greenfield build should be specified from behavior, not from their implementation.

---

## 2. Why Build At All

The license pressure is the trigger, but it is a bad reason on its own. Three requirements you already have are the actual justification, and none of them are things Open WebUI does well:

1. **Hard per-client spend caps.** You currently carry uncapped API overage exposure on Gateway client accounts. This is a live financial risk. A metered key with an enforced hard ceiling is a first-class requirement, and it needs to exist at the gateway layer where it cannot be bypassed.
2. **Per-client data handling policy.** At least one client has a contractual training-data prohibition. That requires provider-level routing guarantees, zero-retention endpoints where available, and an auditable record proving which provider handled which request. This is a compliance artifact, not a feature toggle.
3. **Reseller economics.** You need cost-of-goods per client, margin per client, and invoice-grade usage records. Open WebUI is a chat interface, not a billing system.

If those three did not exist, the correct answer would be Path A and move on. They do exist, so the build is justified. Build for those, not to replicate the chat UI.

---

## 3. Requirements

### 3.1 Functional

**Must have (v1 cutover parity)**

- Email and OAuth authentication, session management
- Multi-turn chat with streaming responses
- Multi-provider model access (Anthropic, OpenAI, Google, open-weights via a routing layer)
- Conversation persistence, rename, delete, search
- File upload and document-grounded chat (RAG)
- System prompts and saved prompt library
- Admin console: user CRUD, role assignment, model access grants
- Per-user and per-organization usage visibility

**Must have (net new, the reason for the build)**

- Hard spend caps enforced at the gateway, per key and per organization
- Soft threshold alerts at configurable percentages
- Per-organization data handling policy with provider allowlist and zero-retention enforcement
- Immutable audit log of request routing and policy application
- Usage export suitable for invoicing

**Should have**

- Organizations and workspaces with role-based access
- Shared knowledge bases scoped to an organization
- API key issuance for programmatic client access
- Model presets per organization

**Could have (post-v1)**

- Tool and function calling framework
- MCP server support
- Voice input
- Image generation
- Custom agent definitions

**Explicitly out of scope for v1**

- Mobile native apps
- Local model hosting and inference
- Fine-tuning workflows
- Marketplace or plugin ecosystem

### 3.2 Non-functional

| Dimension | Target | Notes |
|---|---|---|
| Concurrent users | 200 | 57 today, headroom for 3x growth |
| Peak concurrent streams | 40 | Assumes ~20% simultaneous active chat |
| Time to first token | Under 800ms p95 | Excluding provider latency |
| Availability | 99.5% | Business hours critical, no formal SLA to clients in v1 |
| Chat history retention | Indefinite, user-deletable | Per-org retention policy configurable |
| Audit log retention | 7 years, immutable | Compliance requirement |
| RPO | 24 hours | Daily Postgres backup |
| RTO | 4 hours | |
| Cost ceiling | Under $400/mo infrastructure at 200 users | Excluding model inference pass-through |

### 3.3 Constraints

- Small team. Optimize for operational simplicity over theoretical scalability.
- Existing stack familiarity: Supabase, Vercel, Cloudflare, Stripe are already in use and connected. Do not introduce a fifth vendor without strong justification.
- The migration must be reversible for at least 30 days after cutover.
- Zero data loss on user conversations. This is the single highest-risk element of the migration.

---

## 4. High-Level Architecture

```
                            ┌─────────────────────┐
                            │   Cloudflare        │
                            │   WAF, DDoS, DNS    │
                            └──────────┬──────────┘
                                       │
                      ┌────────────────┴────────────────┐
                      │      Vercel (Next.js 15)        │
                      │   App Router, RSC, Edge         │
                      │                                 │
                      │  /app        chat UI            │
                      │  /admin      console            │
                      │  /api/chat   streaming proxy    │
                      │  /api/v1     public API         │
                      └───┬─────────────────────────┬───┘
                          │                         │
          ┌───────────────┴──────────┐    ┌─────────┴──────────────┐
          │  Supabase                │    │  CroweLM Gateway       │
          │                          │    │  (Fly.io / Railway)    │
          │  Postgres  core data     │    │                        │
          │  pgvector  embeddings    │    │  policy engine         │
          │  Auth      sessions      │◄───┤  spend enforcement     │
          │  Storage   file uploads  │    │  provider routing      │
          │  Realtime  live updates  │    │  token accounting      │
          │  RLS       tenant isol.  │    │  audit emission        │
          └──────────────────────────┘    └─────────┬──────────────┘
                          │                         │
          ┌───────────────┴──────────┐    ┌─────────┴──────────────┐
          │  Stripe                  │    │  Model Providers       │
          │  metered billing         │    │  Anthropic, OpenAI,    │
          │  invoicing               │    │  Google, Together      │
          └──────────────────────────┘    └────────────────────────┘
```

### 4.1 Component responsibilities

**Next.js on Vercel.** UI, session handling, and a thin streaming proxy. It never talks to a model provider directly. Every inference request goes through the Gateway. This is a deliberate constraint: it means there is exactly one code path where spend caps and data policy can be enforced, and no way to accidentally bypass it.

**CroweLM Gateway.** A separate long-running service. This is the heart of the product and the reason it is not just a Next.js app. It must be long-running because it holds provider connections, streams, and an in-memory spend ledger with periodic reconciliation. Vercel functions are the wrong shape for this.

Why a custom gateway rather than LiteLLM: LiteLLM gets you provider abstraction quickly and is worth evaluating as a v0 shortcut, but the spend cap and data policy logic is the differentiated part and you will end up wrapping it anyway. Recommend building the policy layer yourself and optionally using LiteLLM as the provider adapter underneath. Revisit at Section 15.

**Supabase.** Postgres for everything relational, pgvector for embeddings, Auth for identity, Storage for uploads. Row Level Security is the tenant isolation mechanism, which is non-negotiable given you host multiple client organizations in one database.

**Stripe.** Metered billing on usage records emitted by the Gateway.

---

## 5. Data Model

### 5.1 Core schema

```sql
-- Tenancy
create table organizations (
  id              uuid primary key default gen_random_uuid(),
  slug            text unique not null,
  name            text not null,
  plan            text not null default 'standard',
  status          text not null default 'active',   -- active | suspended | closed
  created_at      timestamptz not null default now()
);

create table org_policies (
  org_id                  uuid primary key references organizations(id) on delete cascade,
  allowed_providers       text[] not null default '{}',
  require_zero_retention  boolean not null default false,
  allow_training_use      boolean not null default false,
  data_residency          text,                      -- null | 'us' | 'eu'
  retention_days          integer,                   -- null = indefinite
  updated_at              timestamptz not null default now(),
  updated_by              uuid references users(id)
);

create table users (
  id              uuid primary key default gen_random_uuid(),
  email           citext unique not null,
  name            text,
  avatar_url      text,
  auth_provider   text not null default 'email',
  status          text not null default 'active',
  legacy_owui_id  text unique,                       -- migration provenance
  created_at      timestamptz not null default now(),
  last_active_at  timestamptz
);

create table memberships (
  user_id     uuid references users(id) on delete cascade,
  org_id      uuid references organizations(id) on delete cascade,
  role        text not null,                         -- owner | admin | member | viewer
  created_at  timestamptz not null default now(),
  primary key (user_id, org_id)
);

-- Conversation
create table conversations (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references organizations(id) on delete cascade,
  user_id       uuid not null references users(id) on delete cascade,
  title         text,
  folder_id     uuid references folders(id) on delete set null,
  archived      boolean not null default false,
  legacy_owui_id text unique,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table messages (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null references conversations(id) on delete cascade,
  parent_id        uuid references messages(id) on delete cascade,  -- branching
  role             text not null,                    -- user | assistant | system | tool
  content          jsonb not null,                   -- content blocks, not flat text
  model_id         text,
  usage            jsonb,                            -- {input_tokens, output_tokens, cache_read, cache_write}
  finish_reason    text,
  created_at       timestamptz not null default now()
);
create index on messages (conversation_id, created_at);

create table folders (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references organizations(id) on delete cascade,
  user_id     uuid not null references users(id) on delete cascade,
  name        text not null,
  parent_id   uuid references folders(id) on delete cascade
);

-- Models and access
create table models (
  id              text primary key,                  -- 'anthropic/claude-opus-5'
  provider        text not null,
  display_name    text not null,
  context_window  integer not null,
  input_cost_per_mtok   numeric(10,4) not null,
  output_cost_per_mtok  numeric(10,4) not null,
  supports_vision boolean not null default false,
  supports_tools  boolean not null default false,
  zero_retention_available boolean not null default false,
  enabled         boolean not null default true
);

create table org_model_access (
  org_id      uuid references organizations(id) on delete cascade,
  model_id    text references models(id) on delete cascade,
  markup_pct  numeric(5,2) not null default 0,
  primary key (org_id, model_id)
);

-- Spend control
create table spend_limits (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references organizations(id) on delete cascade,
  api_key_id      uuid references api_keys(id) on delete cascade,  -- null = org-wide
  period          text not null,                     -- daily | monthly
  hard_limit_usd  numeric(12,2) not null,
  soft_limit_pct  integer not null default 80,
  action_on_hard  text not null default 'block',     -- block | degrade
  created_at      timestamptz not null default now()
);

create table spend_ledger (
  id              bigserial primary key,
  org_id          uuid not null references organizations(id),
  user_id         uuid references users(id),
  api_key_id      uuid references api_keys(id),
  model_id        text not null references models(id),
  input_tokens    integer not null,
  output_tokens   integer not null,
  cost_usd        numeric(12,6) not null,            -- our cost
  billed_usd      numeric(12,6) not null,            -- client cost after markup
  request_id      uuid not null,
  created_at      timestamptz not null default now()
);
create index on spend_ledger (org_id, created_at desc);
create index on spend_ledger (api_key_id, created_at desc);

create table api_keys (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references organizations(id) on delete cascade,
  name          text not null,
  key_hash      text not null unique,                -- argon2, never store plaintext
  key_prefix    text not null,                       -- 'clm_live_a1b2' for display
  scopes        text[] not null default '{chat}',
  revoked_at    timestamptz,
  last_used_at  timestamptz,
  created_at    timestamptz not null default now()
);

-- Knowledge / RAG
create table knowledge_bases (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references organizations(id) on delete cascade,
  name        text not null,
  description text,
  created_by  uuid references users(id)
);

create table documents (
  id            uuid primary key default gen_random_uuid(),
  kb_id         uuid not null references knowledge_bases(id) on delete cascade,
  filename      text not null,
  storage_path  text not null,
  mime_type     text,
  byte_size     bigint,
  status        text not null default 'pending',     -- pending | processing | ready | failed
  error         text,
  created_at    timestamptz not null default now()
);

create table chunks (
  id            uuid primary key default gen_random_uuid(),
  document_id   uuid not null references documents(id) on delete cascade,
  org_id        uuid not null references organizations(id) on delete cascade,
  content       text not null,
  ordinal       integer not null,
  token_count   integer,
  embedding     vector(1536)
);
create index on chunks using hnsw (embedding vector_cosine_ops);
create index on chunks (org_id);

-- Audit
create table audit_log (
  id            bigserial primary key,
  org_id        uuid references organizations(id),
  actor_id      uuid references users(id),
  action        text not null,
  resource_type text,
  resource_id   text,
  metadata      jsonb,
  ip_address    inet,
  created_at    timestamptz not null default now()
);

create table routing_log (
  request_id        uuid primary key,
  org_id            uuid not null references organizations(id),
  model_requested   text not null,
  provider_used     text not null,
  endpoint_used     text not null,
  zero_retention    boolean not null,
  policy_version    integer not null,
  created_at        timestamptz not null default now()
);
```

### 5.2 Design notes

**`messages.content` is jsonb, not text.** Multimodal content, tool calls, and citations are all content blocks. Storing flat text now guarantees a painful migration in six months.

**`messages.parent_id` enables branching** (regenerate, edit-and-resend). Open WebUI stores this as a nested JSON blob on the chat record. Normalizing it is one of the harder parts of the migration but it is the right call.

**`routing_log` is separate from `audit_log`** and is append-only with no delete grant. This is the artifact you hand a client who asks to prove their data never touched a training-eligible endpoint. Make it immutable at the database grant level, not by convention.

**`spend_ledger.cost_usd` versus `billed_usd`** gives you margin per client directly from a single query. This is the reporting Open WebUI cannot give you.

### 5.3 Row Level Security

Every tenant-scoped table gets RLS enabled. Pattern:

```sql
alter table conversations enable row level security;

create policy conversations_org_isolation on conversations
  for all
  using (org_id in (
    select org_id from memberships where user_id = auth.uid()
  ));
```

The Gateway connects with a service role and enforces tenancy in application code, because it operates outside a user session. That is a deliberate exception and the Gateway's tenancy checks must therefore be covered by tests, not assumed.

---

## 6. Migration Plan

### 6.1 Source schema discovery

Do not trust this document's assumptions about Open WebUI's schema. It changes between releases. Step one of the handoff is to dump the actual schema:

```bash
# If Postgres backed
pg_dump --schema-only $OWUI_DATABASE_URL > owui_schema.sql

# If SQLite backed (default single-node install)
sqlite3 /app/backend/data/webui.db .schema > owui_schema.sql
sqlite3 /app/backend/data/webui.db "select name from sqlite_master where type='table';"
```

Confirm the deployment's version (`docker exec <container> cat /app/package.json | grep version`) before anything else, since the mapping below is version-sensitive.

### 6.2 Expected table mapping

| Open WebUI | CroweLM | Transform complexity |
|---|---|---|
| `user` | `users` + `memberships` | Low. Split identity from tenancy. Map `role` to membership role. |
| `auth` | Supabase Auth | Medium. Password hashes are unlikely to be portable. Plan a forced reset with magic-link onboarding. |
| `chat` | `conversations` + `messages` | **High.** Open WebUI stores the full message tree as a JSON blob in `chat.chat`. This must be parsed and exploded into normalized rows with parent links reconstructed. This is the riskiest transform. |
| `folder` | `folders` | Low. |
| `tag` | Not carried in v1 | Confirm with users before dropping. |
| `model` | `models` + `org_model_access` | Medium. Custom model definitions with baked system prompts need to become presets. |
| `prompt` | `prompts` | Low. |
| `knowledge` / `document` | `knowledge_bases` + `documents` | Medium. Re-embed from source files rather than migrating vectors; the embedding model likely differs. |
| `file` | Supabase Storage + `documents` | Medium. Bulk object copy plus path rewrite. |
| `memory` | Deferred | Not in v1 scope. Export and hold. |
| `function` / `tool` | Not carried | v1 scope excludes tool framework. Inventory what is in use before dropping. |
| `group` | `organizations` or org-scoped groups | Depends on current usage. Inspect first. |
| `feedback` | `feedback` | Low, or drop. |
| `config` | Application config | Manual review, not migrated. |

### 6.3 The chat blob transform

This deserves its own attention because it is where data loss happens. Pseudocode:

```python
for row in owui_chats:
    blob = json.loads(row["chat"])
    conv = insert_conversation(
        legacy_owui_id=row["id"],
        user_id=map_user(row["user_id"]),
        title=blob.get("title") or row.get("title"),
        created_at=epoch_to_ts(row["created_at"]),
    )

    # v0.5+ stores a message map plus a currentId pointer
    msg_map = blob.get("history", {}).get("messages", {})
    if not msg_map:
        # older format: flat list under blob["messages"]
        msg_map = {m["id"]: m for m in blob.get("messages", [])}

    # insert in topological order so parent_id resolves
    for msg in topo_sort(msg_map):
        insert_message(
            conversation_id=conv.id,
            parent_id=id_map.get(msg.get("parentId")),
            role=msg["role"],
            content=to_content_blocks(msg),
            model_id=normalize_model(msg.get("model")),
            usage=msg.get("usage"),
            created_at=epoch_to_ts(msg.get("timestamp")),
        )
```

Validation gates before cutover:

- Row count parity: conversations in equals conversations out
- Message count parity per conversation, with a report of any conversation where counts differ
- Spot-check 20 conversations rendered side by side, chosen to include the longest, the ones with branches, and the ones with attachments
- Zero orphaned `parent_id` references
- Every `legacy_owui_id` unique and populated

### 6.4 Cutover sequence

**T-30 days.** Restore Open WebUI branding on the live deployment. This ends the license breach immediately and removes all time pressure from the rest of the migration. Post a brief in-product notice explaining the interim state. Do not skip this step in order to save face; an unremediated breach while you build a competing product for months is the worst posture available.

**T-21 days.** Stand up CroweLM staging. Run the full migration against a production snapshot. Fix, re-run, repeat until validation gates pass clean twice consecutively.

**T-14 days.** Internal cohort (you plus 2 to 3 staff) uses CroweLM as daily driver against staging data. Log every gap against the parity checklist.

**T-7 days.** Announce to users. Include: date, what carries over, what does not, that passwords will require a reset, and a support contact.

**T-2 days.** Freeze writes on Open WebUI (read-only banner). Run final migration. Run validation gates. Keep Open WebUI running read-only.

**T-0.** DNS cutover for CroweLM.com. Open WebUI remains available read-only at a subdomain such as legacy.crowelm.com for 30 days.

**T+30 days.** Decommission. Take a final cold backup of the Open WebUI database and object store, store it off-platform, and only then tear down.

### 6.5 Rollback

Rollback is DNS reversal plus lifting the read-only freeze, viable at any point up to T+30 as long as CroweLM writes have not been merged back. Accept that conversations created in CroweLM after T-0 would be lost on rollback. Communicate that window to users. After T+30, rollback is no longer available and the migration is final.

---

## 7. API Surface

### 7.1 Internal (Next.js to Gateway)

```
POST /v1/chat/completions        streaming, OpenAI-compatible envelope
POST /v1/embeddings
GET  /v1/models                  filtered by caller's org access
GET  /v1/usage?org_id&from&to
```

The Gateway speaks an OpenAI-compatible surface deliberately. It makes client SDK support trivial and keeps provider swaps invisible to the app layer.

### 7.2 Public (Gateway clients)

Same surface, authenticated with `clm_live_*` keys, subject to identical policy and spend enforcement. This is what you sell to Gateway clients and it is the same code path your own UI uses. One path, one place to get it right.

### 7.3 Application (Next.js route handlers)

```
GET    /api/conversations
POST   /api/conversations
GET    /api/conversations/:id
PATCH  /api/conversations/:id
DELETE /api/conversations/:id
POST   /api/conversations/:id/messages     SSE stream
POST   /api/knowledge/:kb/documents
GET    /api/admin/orgs/:id/usage
PUT    /api/admin/orgs/:id/policy
POST   /api/admin/orgs/:id/keys
DELETE /api/admin/keys/:id
```

---

## 8. Gateway: Spend Enforcement

This is the module that justifies the build. Specify it carefully.

### 8.1 Enforcement flow

```
request arrives
  ↓
resolve api_key → org_id, scopes            [reject if revoked]
  ↓
load org policy + spend limits              [cached 60s, invalidated on write]
  ↓
check current period spend vs hard_limit
  ├─ over limit + action=block    → 402 Payment Required, no provider call
  ├─ over limit + action=degrade  → downgrade to cheapest allowed model
  └─ under limit                  → continue
  ↓
estimate request cost (input tokens × rate)
  ↓
if projected spend > hard_limit → 402, no provider call
  ↓
select provider endpoint honoring org policy
  ├─ require_zero_retention → ZDR endpoint only, or 409 if unavailable
  └─ allowed_providers filter
  ↓
reserve estimated cost in ledger (pending)
  ↓
stream from provider
  ↓
on completion: reconcile actual usage, finalize ledger row, write routing_log
  ↓
if crossed soft_limit_pct → emit alert (webhook + email to org owner)
```

### 8.2 Critical details

**Pre-flight estimation, not post-hoc accounting.** Checking spend only after a response completes means a single long generation can blow through a cap. Estimate before the call using input token count plus `max_tokens` at the output rate, reserve that amount, and reconcile down afterward. This over-reserves and is correct: it fails closed.

**Reservation must survive a crash.** If the Gateway dies mid-stream, the reservation must either finalize from partial usage or expire. Implement a sweeper that finalizes or releases reservations older than 15 minutes.

**Concurrency.** Two simultaneous requests near the cap can both pass the check. Use a Postgres advisory lock keyed on `org_id` around the check-and-reserve, or accept a small overshoot bounded by max concurrent requests times max request cost. For your scale the advisory lock is fine and simpler to reason about.

**Cache invalidation on limit changes.** When you raise or lower a client's cap, it must take effect immediately, not in 60 seconds. Publish an invalidation on write.

### 8.3 Data policy enforcement

For an org with `require_zero_retention = true`:

- Maintain an explicit registry of which provider endpoints carry zero-retention guarantees, with the contractual basis recorded per entry. Do not infer this.
- If no allowed model satisfies the policy, return 409 with a clear error. Never silently fall back to a non-compliant endpoint. Failing the request is correct; a silent fallback is a contract breach you would not discover until audit.
- Write a `routing_log` row for every request regardless of outcome.
- Re-verify provider terms quarterly. Provider data policies change and your contractual position depends on them. Put a recurring calendar item on this.

---

## 9. Frontend

**Framework.** Next.js 15 App Router, React Server Components for the shell, client components for the chat surface. Vercel AI SDK for stream handling since it removes a meaningful amount of SSE plumbing.

**State.** Server state via RSC and route handlers. Client state minimal: current stream buffer, composer draft, UI toggles. Avoid a global store; the data model is naturally request-scoped.

**Streaming.** SSE from `/api/conversations/:id/messages`, proxied from the Gateway. Persist the assistant message on stream completion, and also on client disconnect so a closed tab does not lose a long response.

**Design system.** Apply the existing Crowe Logic palette (navy, gold, cream). Reuse the established design tokens rather than defining new ones so CroweLM sits visually alongside the other properties.

**Accessibility.** Keyboard navigation for the full chat loop, ARIA live regions for streaming output, visible focus states. Do this during the build; retrofitting is materially harder.

---

## 10. RAG Pipeline

```
upload → Supabase Storage
  ↓
enqueue processing job
  ↓
extract text (unstructured / pypdf / python-docx by mime type)
  ↓
chunk (recursive, ~512 tokens, 64 overlap, respect headings)
  ↓
embed (batch, provider-agnostic behind an interface)
  ↓
insert chunks with org_id
  ↓
mark document ready
```

Retrieval: HNSW cosine similarity, top-k 8, org-scoped filter applied in the query rather than post-filtered. Add a reranking pass only if retrieval quality proves insufficient in testing; do not build it speculatively.

**Do not migrate existing vectors.** Re-embed from source files. Embedding models differ between systems and mixed-model vector spaces produce silently degraded retrieval, which is worse than an obvious failure.

---

## 11. Billing

Gateway emits usage to Stripe as metered events, aggregated hourly rather than per request to stay well inside rate limits. Per-org subscription with a base seat component plus metered inference. `billed_usd` in the ledger is the source of truth; Stripe is the invoicing surface, not the accounting system. Reconcile monthly and alert on drift over 1%.

---

## 12. Observability

| Concern | Tool | Alert threshold |
|---|---|---|
| Application errors | Sentry | Any unhandled exception in Gateway |
| Structured logs | Axiom or Betterstack | Retain 30 days |
| Uptime | Betterstack | 2 consecutive failed checks |
| Spend anomaly | Custom | Org spend rate 3x its 7-day average |
| Provider errors | Custom | 5xx rate above 2% over 5 minutes |
| Migration integrity | One-off | Any parity gate failure |

The spend anomaly alert is the one that matters most. It is the detection layer behind the cap, and it is what tells you a client integration has gone into a retry loop before the invoice does.

---

## 13. Security

- API keys hashed with Argon2id, never stored or logged in plaintext, displayed once at creation
- Provider credentials in Vercel and Gateway environment secrets, rotated quarterly
- RLS on every tenant-scoped table, with a test asserting cross-org reads return zero rows
- Rate limiting at Cloudflare plus per-key limits at the Gateway
- Audit log append-only enforced by database grant
- No PII in application logs; scrub message content from error reports
- Dependency scanning in CI

---

## 14. Build Phases

| Phase | Duration | Deliverable | Exit criteria |
|---|---|---|---|
| 0. Compliance | 2 days | Branding restored on Open WebUI | Screenshot review, breach ended |
| 1. Foundation | 2 weeks | Schema, RLS, auth, org and user CRUD | Two orgs cannot see each other's data |
| 2. Gateway core | 3 weeks | Routing, streaming, token accounting, spend caps | Cap blocks at limit under concurrent load |
| 3. Chat UI | 3 weeks | Full chat loop, history, folders, search | Internal team uses it daily |
| 4. Knowledge | 2 weeks | Upload, process, retrieve | Retrieval quality matches current system on a fixed eval set |
| 5. Admin and billing | 2 weeks | Console, keys, policy UI, Stripe | Invoice generated matching ledger to the cent |
| 6. Migration | 2 weeks | Scripts, dry runs, validation | Gates pass twice consecutively |
| 7. Cutover | 1 week | Live | Rollback available for 30 days |

Twelve to sixteen weeks with focused effort. If phases 1 through 3 take materially longer than planned, that is the signal to stop and reconsider Path A or C as the permanent answer rather than pushing through.

---

## 15. Trade-offs and Revisit Points

**Custom gateway versus LiteLLM.** Building costs three weeks that LiteLLM would give you in three days. The policy and spend layer is genuinely yours either way. If phase 2 slips, wrap LiteLLM for provider adapters and keep only the policy engine custom. Revisit at the phase 2 midpoint.

**Supabase versus self-managed Postgres.** Supabase couples auth, storage, and vectors conveniently and you already run it. The lock-in is real but the data is plain Postgres and portable. Acceptable at this scale. Revisit above roughly 1,000 users or if RLS performance degrades.

**Normalized messages versus JSON blob.** Normalizing costs migration complexity now and buys queryability, branching, and per-message analytics. Correct call, but it is the highest-risk part of the migration and it is where to spend the validation effort.

**Monolith versus services.** One Next.js app plus one Gateway service is the right split for a small team. Anything more granular is premature. Revisit only if the Gateway's scaling profile diverges sharply from the app's.

**Building at all.** The honest framing: if the spend cap and data policy requirements evaporated, Path A plus a negotiated enterprise license would be cheaper and better. Keep checking that those requirements are still real as you build. If they stop being real, stopping is a legitimate outcome, not a sunk cost problem.

---

## 16. Open Questions for Handoff

These block or reshape parts of the spec and need answers before phase 1:

1. What is the current Open WebUI version and is it SQLite or Postgres backed?
2. Of the 57 users, what is the split between Crowe Logic staff and external Gateway clients? This determines whether organizations are a v1 requirement or can be deferred.
3. Are tools, functions, or pipelines in active use? Dropping them silently would be a regression.
4. What did the enterprise license quote come back at? Path C cannot be evaluated without it.
5. Is CroweLM intended to become a product sold to third parties, or is it internal plus direct Gateway clients only? Multi-tenancy assumptions differ significantly.
6. What are the contractual data handling terms currently committed to clients, in writing? The policy engine must implement exactly those, and this is the one item where guessing creates legal exposure rather than technical debt.
7. Who owns operations after cutover? The build has an end date; the maintenance does not.

---

## 17. Immediate Next Actions

1. Restore Open WebUI branding on the production deployment today. Compliance first, everything else after.
2. Request an enterprise quote in parallel. It costs nothing and you cannot evaluate build versus buy without the number.
3. Dump the production schema and answer question 1 above.
4. Answer questions 2, 5, and 6 before any code is written, since they change the data model.
5. Snapshot the production database and object store, stored off-platform, before any migration tooling touches anything.

---

*Prepared for Crowe Logic, Inc. Contains a summary of third-party license terms for planning purposes only. It is not legal advice, and the licensing position should be confirmed with counsel before the enterprise licensing decision is finalized.*
