# CroweLM Console

The CroweLM chat interface — Path D, phases 1–3 of
[the platform spec](../docs/crowelm-platform-spec.md).

Built from the spec's described behaviour rather than from any Open WebUI
source, per the §1.4 constraint. No code at or after Open WebUI v0.6.6 was read
or adapted while writing it.

```bash
npm install
npm run dev      # http://localhost:3000
```

No credentials are required. With no gateway configured the console runs against
a local stand-in that streams generated text, so every surface below is
exercisable immediately.

## What it does that a chat wrapper does not

**Lanes, not a model picker.** The public promise is that lane names stay fixed
while the models behind them improve. That only holds if a model id is never a
user-facing control, so it appears in exactly one place: the provenance detail
of an answer that has already been given. Changing what a lane routes to is an
edit to `candidates` in `src/lib/lanes.ts` and nothing else.

**Cost on every turn.** Each answer carries what it cost, taken from the
reconciled ledger entry rather than an estimate, alongside cost-of-goods, billed
amount, and margin. The sidebar meter shows headroom against the organization's
cap, including money reserved against requests still in flight.

**Provenance on every turn.** Which endpoint served the request, whether it
carried a zero-retention guarantee and on what contractual basis, which policy
version was in force, and which candidates were skipped and why. This is the
`routing_log` record from §5.2 — the artifact handed to a client who asks to be
shown their data never touched a training-eligible endpoint — surfaced in the
product instead of retrievable only from a database.

**Branching as a first-class shape.** Messages are normalized rows with a
`parentId` from the first commit. Regenerate creates a sibling under the same
user message rather than overwriting, so alternatives are navigable.

## Architecture

```
Next.js (this app) ──▶ CroweLM Gateway ──▶ providers
   RSC shell              policy engine
   chat surface           spend enforcement
   SSE proxy              provenance
```

The app never talks to a model provider directly (§4.1). Every inference request
goes through one function — `dispatch()` in `src/lib/gateway/dispatch.ts` — which
runs the §8.1 sequence in order:

```
resolve lane under org policy   → 409 if nothing qualifies, never a silent fallback
check spend vs hard limit       → 402 before any provider call
estimate and reserve            → output reserved at max_tokens, so it fails closed
stream
reconcile down, settle ledger   → runs on abort and on error too
```

A second dispatch path would quietly undo the property that makes this
enforceable, so new surfaces should call `dispatch()` rather than reimplement it.

### Streaming protocol

`src/lib/stream-protocol.ts` defines typed SSE frames rather than raw text
deltas. `meta` carries the routing decision and is emitted *before* the first
token, so the UI shows which endpoint is answering while the answer is still
arriving. This is why the console hand-rolls SSE instead of using the Vercel AI
SDK as §9 suggests — `useChat` models a text/tool-delta stream, and these frames
would have to travel out of band.

### Seams

Two interfaces stand where the real services will go. Both in-memory
implementations are process-local and reset on restart.

| Interface | Now | Phase |
|---|---|---|
| `ConversationStore` | in-memory | Supabase + RLS (§5.3) |
| `SpendStore` | in-memory, per-org promise chain | Postgres, advisory lock on `org_id` (§8.2) |
| `Provider` | local stand-in | the gateway service over §7.1 |

## Configuration

| Variable | Effect |
|---|---|
| `CROWELM_GATEWAY_URL` | Route to the real gateway. Falls back to the local stand-in when unset. |
| `CROWELM_GATEWAY_KEY` | Bearer key for the above. |
| `CROWELM_DEV_REQUIRE_ZDR=1` | Require zero retention for the seeded org. |
| `CROWELM_DEV_SPEND_CAP=0.01` | Monthly cap in dollars. |
| `CROWELM_DEV_ALLOWED_PROVIDERS=openai` | Provider allowlist. |

The last three exist so the behaviours that justify the build can be exercised
without editing code or spending real money. They drive the real code paths:

```bash
# Apex can no longer serve Fable 5 (no zero-retention option),
# so it resolves to Opus 5 and records the skip.
CROWELM_DEV_REQUIRE_ZDR=1 npm run dev

# Requests refused with 402 before any provider call.
CROWELM_DEV_SPEND_CAP=0.001 npm run dev

# No seeded candidate qualifies — 409, and nothing is billed.
CROWELM_DEV_ALLOWED_PROVIDERS=openai npm run dev
```

## Not built yet

Auth and real orgs (phase 1), the gateway service itself (phase 2), RAG
(phase 4), the admin console and Stripe (phase 5), and the Open WebUI migration
(phase 6). The seeded org in `src/lib/context.ts` stands in for auth and is the
only file that knows where the caller's identity comes from.

## Rate card

Model ids and per-MTok rates in `src/lib/lanes.ts` are Anthropic first-party list
rates as of 2026-08-14. Sonnet 5 carries introductory pricing through
2026-08-31; the standard rate is used deliberately so the ledger over-estimates
cost rather than over-stating margin. Treat the table as seed config for the
`models` table (§5.1), not a source of truth — §11 requires monthly
reconciliation against Stripe with an alert on >1% drift, and this table is the
thing that drifts.
