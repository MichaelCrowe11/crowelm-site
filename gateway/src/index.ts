import { randomUUID } from "node:crypto";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { authenticate, requireScope, type Caller } from "./auth.ts";
import { LANES, isLaneId } from "./catalog.ts";
import { dispatch } from "./dispatch.ts";
import { GatewayError, type OrgPolicy } from "./domain.ts";
import { issueKey } from "./keys.ts";
import { PgStore } from "./pg-store.ts";
import { resolveProvider } from "./providers/anthropic.ts";
import { MemoryStore, type Store } from "./store.ts";

/**
 * The CroweLM Gateway.
 *
 * A long-running service, deliberately not a serverless function: it holds
 * provider connections and streams, and the spend ledger reconciles across the
 * life of a request rather than within a single invocation (§4.1).
 *
 * The surface is OpenAI-compatible so client SDKs work unchanged and provider
 * swaps stay invisible to callers. §7.2: the public API and our own console use
 * the same code path, so there is one place to get enforcement right.
 */

const DEV_ORG_ID = "00000000-0000-4000-8000-000000000001";

async function buildStore(): Promise<Store> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    // Seeded so the service is usable the moment it boots, with no database and
    // no credentials. Everything below this line behaves identically either way.
    const store = new MemoryStore();
    store.seedOrg(
      {
        id: DEV_ORG_ID,
        slug: "crowe-logic",
        name: "Crowe Logic",
        plan: "standard",
        status: "active",
      },
      { requireZeroRetention: process.env.CROWELM_DEV_REQUIRE_ZDR === "1" },
      { hardLimitUsd: Number(process.env.CROWELM_DEV_SPEND_CAP ?? 25) },
    );
    return store;
  }

  const store = new PgStore(url);
  await store.check();
  return store;
}

const store = await buildStore();
const provider = resolveProvider();
const app = new Hono();

console.log(
  `[gateway] store=${store.kind} provider=${provider.name}` +
    (provider.name === "stub"
      ? " (no ANTHROPIC_API_KEY — responses are generated locally)"
      : ""),
);

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

app.onError((error, c) => {
  if (error instanceof GatewayError) {
    return c.json(error.toBody(), error.status as 400);
  }
  // §13: no message content in logs. Only the error's own text is recorded.
  console.error("[gateway] unhandled:", error.message);
  return c.json(
    { error: { message: "Internal gateway error.", type: "internal" } },
    500,
  );
});

async function caller(c: {
  req: { header: (name: string) => string | undefined };
}): Promise<Caller> {
  return authenticate(
    c.req.header("authorization"),
    c.req.header("x-crowelm-org"),
    store,
  );
}

// ---------------------------------------------------------------------------
// Public surface (§7.1 / §7.2)
// ---------------------------------------------------------------------------

app.get("/health", (c) =>
  c.json({ ok: true, store: store.kind, provider: provider.name }),
);

/**
 * The lane catalog. The console renders this rather than carrying its own copy,
 * so there is one catalog and it cannot drift.
 */
app.get("/v1/models", async (c) => {
  const who = await caller(c);
  const policy = await store.getPolicy(who.orgId);

  return c.json({
    object: "list",
    data: LANES.map((lane) => ({
      id: lane.id,
      object: "model",
      owned_by: "crowe-logic",
      name: lane.name,
      badge: lane.badge,
      summary: lane.summary,
      context_window: lane.candidates[0]?.contextWindow ?? null,
      // Which candidate this org would actually get, given its policy. Model ids
      // are exposed here for transparency, not as something to select by.
      resolves_to:
        lane.candidates.find(
          (x) =>
            (policy.allowedProviders.length === 0 ||
              policy.allowedProviders.includes(x.provider)) &&
            (!policy.requireZeroRetention || x.zeroRetention),
        )?.modelId ?? null,
    })),
  });
});

interface ChatBody {
  model?: string;
  messages?: { role: string; content: string }[];
  max_tokens?: number;
  stream?: boolean;
}

app.post("/v1/chat/completions", async (c) => {
  const who = await caller(c);
  requireScope(who, "chat");

  const body = (await c.req.json()) as ChatBody;
  const laneId = body.model ?? "";
  if (!isLaneId(laneId)) {
    throw new GatewayError(
      "lane-not-available",
      `Unknown model "${laneId}". Valid lanes: ${LANES.map((l) => l.id).join(", ")}.`,
    );
  }

  const all = body.messages ?? [];
  const system = all
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const messages = all
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

  if (messages.length === 0) {
    throw new GatewayError("lane-not-available", "At least one message is required.");
  }

  const request = {
    orgId: who.orgId,
    apiKeyId: who.apiKeyId,
    userId: who.userId,
    laneId,
    system: system || undefined,
    messages,
    maxTokens: body.max_tokens ?? 2048,
    signal: c.req.raw.signal,
  };

  const completionId = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);

  if (body.stream === false) {
    let text = "";
    let usage = { inputTokens: 0, outputTokens: 0 };
    let model: string = laneId;

    for await (const event of dispatch(request, store, provider)) {
      if (event.type === "delta") text += event.text;
      else if (event.type === "meta") model = event.routing.modelId;
      else usage = { inputTokens: event.inputTokens, outputTokens: event.outputTokens };
    }

    return c.json({
      id: completionId,
      object: "chat.completion",
      created,
      model,
      choices: [
        { index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" },
      ],
      usage: {
        prompt_tokens: usage.inputTokens,
        completion_tokens: usage.outputTokens,
        total_tokens: usage.inputTokens + usage.outputTokens,
      },
    });
  }

  return streamSSE(c, async (sse) => {
    try {
      for await (const event of dispatch(request, store, provider)) {
        switch (event.type) {
          case "meta":
            // Provenance ahead of the first token. Not part of the OpenAI
            // schema, but additive — a client that ignores unknown keys is
            // unaffected, and ours uses it to show what is answering while the
            // answer arrives.
            await sse.writeSSE({
              data: JSON.stringify({
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model: event.routing.modelId,
                crowelm: {
                  routing: event.routing,
                  // Headroom after the reservation is taken, so a client can
                  // show the dip while the answer streams rather than fetching
                  // usage separately once it lands.
                  spend: await store.spendState(who.orgId),
                },
                choices: [{ index: 0, delta: {}, finish_reason: null }],
              }),
            });
            break;
          case "delta":
            await sse.writeSSE({
              data: JSON.stringify({
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model: laneId,
                choices: [
                  { index: 0, delta: { content: event.text }, finish_reason: null },
                ],
              }),
            });
            break;
          case "done":
            await sse.writeSSE({
              data: JSON.stringify({
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model: laneId,
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                usage: {
                  prompt_tokens: event.inputTokens,
                  completion_tokens: event.outputTokens,
                  total_tokens: event.inputTokens + event.outputTokens,
                },
                crowelm: {
                  cost_usd: event.costUsd,
                  billed_usd: event.billedUsd,
                  spend: await store.spendState(who.orgId),
                },
              }),
            });
            break;
        }
      }
    } catch (error) {
      // The stream is already open, so an error cannot become an HTTP status.
      // Send it as a terminal frame instead of dropping the connection, which a
      // client would otherwise read as a truncated answer.
      const gwError =
        error instanceof GatewayError
          ? error
          : new GatewayError("upstream-error", "Gateway error during stream.");
      await sse.writeSSE({ data: JSON.stringify(gwError.toBody()) });
    }
    await sse.writeSSE({ data: "[DONE]" });
  });
});

app.get("/v1/usage", async (c) => {
  const who = await caller(c);
  const from = c.req.query("from");
  const to = c.req.query("to");

  const [entries, spend] = await Promise.all([
    store.ledger(who.orgId, from, to),
    store.spendState(who.orgId),
  ]);

  const costUsd = entries.reduce((n, e) => n + e.costUsd, 0);
  const billedUsd = entries.reduce((n, e) => n + e.billedUsd, 0);

  return c.json({
    org_id: who.orgId,
    spend,
    totals: {
      requests: entries.length,
      input_tokens: entries.reduce((n, e) => n + e.inputTokens, 0),
      output_tokens: entries.reduce((n, e) => n + e.outputTokens, 0),
      // cost vs billed side by side is margin per client from one query — the
      // reporting §5.2 calls out as what Open WebUI cannot give you.
      cost_usd: costUsd,
      billed_usd: billedUsd,
      margin_usd: billedUsd - costUsd,
    },
    // Invoice-grade line items (§3.1).
    entries,
  });
});

/** Per-request routing decisions — the evidence artifact from §5.2. */
app.get("/v1/routing-log", async (c) => {
  const who = await caller(c);
  const limit = Math.min(Number(c.req.query("limit") ?? 50), 500);
  return c.json({ records: await store.routingLog(who.orgId, limit) });
});

// ---------------------------------------------------------------------------
// Admin surface
// ---------------------------------------------------------------------------

const admin = new Hono();

admin.use("*", async (c, next) => {
  const who = await caller(c);
  requireScope(who, "admin");
  c.set("caller" as never, who as never);
  await next();
});

/**
 * Issue an API key.
 *
 * The plaintext is in this response and nowhere else — it is not stored, not
 * logged, and not recoverable. A caller who loses it issues a new key.
 */
admin.post("/keys", async (c) => {
  const who = (c.get("caller" as never) as Caller);
  const body = (await c.req.json().catch(() => ({}))) as { name?: string };

  const issued = await issueKey();
  const record = {
    id: randomUUID(),
    orgId: who.orgId,
    name: body.name ?? "Untitled key",
    keyHash: issued.keyHash,
    keyPrefix: issued.keyPrefix,
    scopes: ["chat"],
    revokedAt: null,
    lastUsedAt: null,
    createdAt: new Date().toISOString(),
  };

  await store.createKey(record);
  await store.writeAudit({
    orgId: who.orgId,
    actorId: who.userId,
    action: "api_key.created",
    resourceType: "api_key",
    resourceId: record.id,
    metadata: { name: record.name, prefix: record.keyPrefix },
  });

  return c.json(
    {
      id: record.id,
      name: record.name,
      key_prefix: record.keyPrefix,
      scopes: record.scopes,
      created_at: record.createdAt,
      key: issued.plaintext,
      warning: "Store this now. It is not recoverable.",
    },
    201,
  );
});

admin.get("/keys", async (c) => {
  const who = (c.get("caller" as never) as Caller);
  const keys = await store.listKeys(who.orgId);
  // keyHash never leaves the service.
  return c.json({
    keys: keys.map(({ keyHash: _keyHash, ...rest }) => rest),
  });
});

admin.delete("/keys/:id", async (c) => {
  const who = (c.get("caller" as never) as Caller);
  const id = c.req.param("id");
  const revoked = await store.revokeKey(id, who.orgId);
  if (!revoked) return c.json({ error: { message: "Not found." } }, 404);

  await store.writeAudit({
    orgId: who.orgId,
    actorId: who.userId,
    action: "api_key.revoked",
    resourceType: "api_key",
    resourceId: id,
  });
  return c.json({ ok: true });
});

admin.get("/policy", async (c) => {
  const who = (c.get("caller" as never) as Caller);
  return c.json({ policy: await store.getPolicy(who.orgId) });
});

admin.put("/policy", async (c) => {
  const who = (c.get("caller" as never) as Caller);
  const body = (await c.req.json()) as Partial<OrgPolicy>;
  const current = await store.getPolicy(who.orgId);

  const next: OrgPolicy = {
    ...current,
    ...body,
    orgId: who.orgId,
    policyVersion: current.policyVersion + 1,
  };
  await store.putPolicy(next);

  await store.writeAudit({
    orgId: who.orgId,
    actorId: who.userId,
    action: "org_policy.updated",
    resourceType: "org_policy",
    resourceId: who.orgId,
    metadata: { from: current, to: next },
  });

  return c.json({ policy: next });
});

app.route("/v1/admin", admin);

// ---------------------------------------------------------------------------

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`[gateway] listening on http://localhost:${info.port}`);
});

export { app };
