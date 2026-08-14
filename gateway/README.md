# CroweLM Gateway

Phase 2 of [the platform spec](../docs/crowelm-platform-spec.md). The service
every inference request goes through.

```bash
npm install
CROWELM_SERVICE_TOKEN=dev-service-token npm start   # http://localhost:8787
```

Runs with no database and no provider credential: it seeds an org in memory and
generates responses locally, so the whole surface is exercisable immediately.
Nothing about enforcement changes in that mode — policy, caps, and the ledger
are all real.

## Why it is a separate service

It is long-running by necessity, not preference. It holds provider connections
and streams, and a spend reservation is taken before a request starts and
reconciled after it ends — a lifecycle that does not fit inside a serverless
invocation.

More importantly it is the **only** thing that talks to a model provider. The
console is a thin proxy (§4.1) so that spend caps and data-handling policy have
exactly one place to be enforced and no way to be bypassed. The public API and
our own console land in the same `dispatch()`.

## Surface

Public, authenticated with `clm_live_*` keys:

| | |
|---|---|
| `POST /v1/chat/completions` | OpenAI-compatible, streaming or not |
| `GET /v1/models` | The lane catalog, with what each resolves to under your policy |
| `GET /v1/usage` | Ledger totals, margin, and invoice-grade line items |
| `GET /v1/routing-log` | Per-request routing decisions |

Admin, requiring the `admin` scope:

| | |
|---|---|
| `POST /v1/admin/keys` | Issue a key. The plaintext is in the response and nowhere else. |
| `GET /v1/admin/keys` | List. Hashes never leave the service. |
| `DELETE /v1/admin/keys/:id` | Revoke. |
| `GET` / `PUT /v1/admin/policy` | Read and update org data-handling policy. |

The surface is OpenAI-compatible so client SDKs work unchanged and provider
swaps stay invisible. Two additions ride under a `crowelm` key on stream
chunks — routing provenance on the first, cost and spend on the last. Both are
additive; a generic client that ignores unknown keys is unaffected.

## The enforcement path

`dispatch()` runs §8.1 in order, and every step is load-bearing:

```
resolve lane under org policy   409 if nothing qualifies — never a silent fallback
check spend against the cap     402 before the provider is called at all
estimate and reserve            output reserved at max_tokens, so it fails closed
stream
reconcile down, settle ledger   runs on error and on abort, not only on success
```

Reserving the worst case and reconciling down is the point. Accounting after a
response completes means one long generation can cross a cap with nothing able
to stop it.

**Concurrency.** Check-and-reserve runs inside a transaction-scoped Postgres
advisory lock keyed on the org, so two requests arriving together near the cap
cannot both read "under limit". The lock releases when the transaction ends, so
it cannot outlive a crashed request. The in-memory store uses a per-org promise
chain, which has the same effect within one process.

**Crash safety.** Reservations are rows, not memory. A restart does not silently
release in-flight holds, more than one instance can share a cap, and anything
older than 15 minutes is swept.

## API keys

`clm_live_` plus 32 bytes of entropy, hashed with Argon2id, shown once.

Argon2 is deliberately slow, which is right for passwords and awkward for a
credential checked on every request. The stored `key_prefix` resolves that: it
is indexed and not secret, so a lookup narrows to one candidate row and exactly
one Argon2 verification runs per request rather than one per key in the table.

A wrong secret and an unknown prefix return the same 401 with the same message —
a distinguishable response would confirm prefixes.

## Configuration

| Variable | Effect |
|---|---|
| `ANTHROPIC_API_KEY` | Route to the real provider. Without it, responses are generated locally. |
| `DATABASE_URL` | Postgres. Without it, an in-memory store is seeded. |
| `CROWELM_SERVICE_TOKEN` | Shared secret for the console's internal calls. |
| `PORT` | Default 8787. |
| `CROWELM_DEFAULT_CAP_USD` | Fallback monthly cap when no `spend_limits` row exists. |
| `CROWELM_DEFAULT_MARKUP_PCT` | Fallback markup when no `org_model_access` row exists. |
| `CROWELM_DEV_REQUIRE_ZDR=1` | Seed the in-memory org with zero retention required. |
| `CROWELM_DEV_SPEND_CAP` | Seed the in-memory org's cap, in dollars. |

## Model capabilities

Request shape is not uniform across the catalog, so `providers/anthropic.ts`
looks capabilities up per model rather than assuming them. `output_config.effort`
and adaptive thinking exist on the Claude 5 family; Haiku 4.5 predates both and
rejects them. `temperature`/`top_p`/`top_k` are removed on the Claude 5 family
and return 400, so nothing here sends them. Getting this wrong fails as a 400 on
every request to one lane, which looks like an outage rather than a config
error — hence the explicit table.

Refusals (`stop_reason: "refusal"`) are surfaced as a distinct outcome rather
than an empty answer. Server-side refusal fallbacks are the documented next step
and are **not** wired: they need a beta endpoint and a decision about which model
an org is willing to fall back to, which is a policy question rather than a code
one.

## Rate card

Rates in `src/catalog.ts` are Anthropic first-party list prices as of
2026-08-14. Sonnet 5 carries introductory pricing through 2026-08-31; the
standard rate is used deliberately so the ledger over-estimates cost rather than
over-stating margin. §11 requires monthly reconciliation against Stripe with an
alert on >1% drift — this table is the thing that drifts.
