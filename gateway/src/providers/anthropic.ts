import Anthropic from "@anthropic-ai/sdk";
import { GatewayError, type RoutingCandidate } from "../domain.ts";

/**
 * The Anthropic adapter.
 *
 * Request shape is not uniform across the catalog, so capabilities are looked
 * up per model rather than assumed:
 *
 *   - `output_config.effort` and adaptive thinking are available on the Claude 5
 *     family. Haiku 4.5 predates both and rejects them, so its requests carry
 *     neither.
 *   - `temperature` / `top_p` / `top_k` are removed on the Claude 5 family and
 *     return 400. Nothing here sends them; behaviour is steered by prompt.
 *   - Claude Fable 5 always thinks and never returns its raw chain of thought.
 *
 * Getting this wrong fails as a 400 on every request to one lane, which is the
 * kind of thing that looks like an outage rather than a config error — hence
 * the explicit table.
 */

interface Capabilities {
  effort: boolean;
  adaptiveThinking: boolean;
  /** Safety classifiers may decline with stop_reason "refusal" on these. */
  canRefuse: boolean;
}

const CAPABILITIES: Record<string, Capabilities> = {
  "claude-fable-5": { effort: true, adaptiveThinking: true, canRefuse: true },
  "claude-opus-5": { effort: true, adaptiveThinking: true, canRefuse: true },
  "claude-sonnet-5": { effort: true, adaptiveThinking: true, canRefuse: false },
  "claude-haiku-4-5": { effort: false, adaptiveThinking: false, canRefuse: false },
};

const DEFAULT_CAPABILITIES: Capabilities = {
  effort: false,
  adaptiveThinking: false,
  canRefuse: false,
};

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface StreamRequest {
  candidate: RoutingCandidate;
  system?: string;
  messages: ChatMessage[];
  maxTokens: number;
  signal?: AbortSignal;
}

export type ProviderEvent =
  | { type: "delta"; text: string }
  | { type: "done"; inputTokens: number; outputTokens: number; stopReason: string };

export class AnthropicProvider {
  readonly name = "anthropic";
  #client: Anthropic;

  constructor(apiKey: string, baseURL?: string) {
    this.#client = new Anthropic({ apiKey, ...(baseURL ? { baseURL } : {}) });
  }

  async *stream(request: StreamRequest): AsyncIterable<ProviderEvent> {
    const { candidate } = request;
    const caps = CAPABILITIES[candidate.modelId] ?? DEFAULT_CAPABILITIES;

    const params: Record<string, unknown> = {
      model: candidate.modelId,
      max_tokens: request.maxTokens,
      messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
    };
    if (request.system) params.system = request.system;
    if (caps.adaptiveThinking) params.thinking = { type: "adaptive" };
    if (caps.effort && candidate.effort) {
      params.output_config = { effort: candidate.effort };
    }

    let stream;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      stream = this.#client.messages.stream(params as any, {
        signal: request.signal,
      });
    } catch (cause) {
      throw upstream(cause);
    }

    try {
      for await (const event of stream) {
        if (
          event.type === "content_block_delta" &&
          event.delta.type === "text_delta"
        ) {
          yield { type: "delta", text: event.delta.text };
        }
      }

      const final = await stream.finalMessage();

      // A refusal is a successful HTTP 200 with an empty or partial body, so
      // code that reads content[0] unconditionally breaks here. Surface it as a
      // distinct outcome rather than as an empty answer.
      if (final.stop_reason === "refusal") {
        throw new GatewayError(
          "upstream-error",
          `${candidate.modelId} declined this request under its safety policy.`,
          { stopReason: "refusal", model: candidate.modelId },
        );
      }

      yield {
        type: "done",
        inputTokens: final.usage.input_tokens,
        outputTokens: final.usage.output_tokens,
        stopReason: final.stop_reason ?? "end_turn",
      };
    } catch (cause) {
      if (cause instanceof GatewayError) throw cause;
      throw upstream(cause);
    }
  }
}

function upstream(cause: unknown): GatewayError {
  const message =
    cause instanceof Error ? cause.message : "Upstream provider call failed.";
  return new GatewayError("upstream-error", message);
}

/**
 * Development stand-in used when no provider credential is configured.
 *
 * The gateway is the only thing that ever talks to a provider, so this is the
 * one place a credential-free mode can exist without weakening the constraint
 * that all traffic flows through policy and spend enforcement — it still does.
 */
export class StubProvider {
  readonly name = "stub";

  async *stream(request: StreamRequest): AsyncIterable<ProviderEvent> {
    const { candidate } = request;
    const last = request.messages[request.messages.length - 1];
    const promptTokens = Math.ceil(
      request.messages.reduce((n, m) => n + m.content.length, 0) / 3.2,
    );

    // Emitted as Markdown on purpose. A stand-in that returns flat prose lets
    // rendering bugs — unclosed fences, tables, intraword underscores — survive
    // all the way to the first real provider call. This exercises the same path
    // a model's output takes.
    const body = [
      `## Local gateway`,
      ``,
      `No provider credential is configured, so this text is generated by the`,
      `gateway rather than by a model — but the routing, policy, and accounting`,
      `around it are real.`,
      ``,
      `| | |`,
      `|---|---|`,
      `| model | \`${candidate.modelId}\` |`,
      `| effort | ${candidate.effort ?? "default"} |`,
      `| retention | ${candidate.zeroRetention ? "zero-retention endpoint" : "standard retention"} |`,
      `| rate | $${candidate.inputCostPerMTok.toFixed(2)} in / $${candidate.outputCostPerMTok.toFixed(2)} out per MTok |`,
      ``,
      `The cost under this message was computed from those rates against the`,
      `tokens actually streamed, written to the spend ledger, and charged against`,
      `this organization's cap.`,
      ``,
      `To route to the real provider, set \`ANTHROPIC_API_KEY\`:`,
      ``,
      "```bash",
      `export ANTHROPIC_API_KEY="sk-ant-..."`,
      `npm start`,
      "```",
      ``,
      `You asked: *${(last?.content ?? "").slice(0, 140).replace(/\n/g, " ")}*`,
    ].join("\n");

    let emitted = 0;
    for (const word of body.split(/(\s+)/)) {
      if (request.signal?.aborted) break;
      yield { type: "delta", text: word };
      emitted += word.length;
      await new Promise((r) => setTimeout(r, word.trim() ? 12 : 3));
    }

    yield {
      type: "done",
      inputTokens: promptTokens,
      outputTokens: Math.ceil(emitted / 3.2),
      stopReason: "end_turn",
    };
  }
}

export type Provider = AnthropicProvider | StubProvider;

export function resolveProvider(): Provider {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return new StubProvider();
  return new AnthropicProvider(key, process.env.ANTHROPIC_BASE_URL);
}
