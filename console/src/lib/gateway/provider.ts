import type { ContentBlock, RoutingCandidate } from "../types";

/**
 * The transport seam.
 *
 * §4.1 is a hard architectural constraint: the Next.js app never talks to a
 * model provider directly, so that there is exactly one code path where spend
 * caps and data policy are enforced and no way to accidentally bypass it. Both
 * implementations below therefore speak to *the gateway*, not to Anthropic —
 * `LocalGateway` is a stand-in for the gateway service during development, not
 * a second provider integration.
 *
 * When CROWELM_GATEWAY_URL is set, requests go to the real gateway over its
 * OpenAI-compatible surface (§7.1). When it is not, they go to LocalGateway so
 * the console runs end-to-end with no credentials.
 */

export interface ProviderRequest {
  candidate: RoutingCandidate;
  messages: { role: string; content: ContentBlock[] }[];
  maxTokens: number;
  signal?: AbortSignal;
}

export type ProviderEvent =
  | { type: "delta"; text: string }
  | { type: "done"; inputTokens: number; outputTokens: number };

export interface Provider {
  readonly name: string;
  stream(request: ProviderRequest): AsyncIterable<ProviderEvent>;
}

function textOf(blocks: ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

/**
 * Talks to the CroweLM Gateway over the OpenAI-compatible surface in §7.1.
 *
 * The gateway has already applied policy and spend enforcement by the time a
 * response comes back — this client does not re-derive either. It exists to
 * carry bytes.
 */
export class RemoteGateway implements Provider {
  readonly name = "crowelm-gateway";

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  async *stream(request: ProviderRequest): AsyncIterable<ProviderEvent> {
    const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: request.candidate.modelId,
        max_tokens: request.maxTokens,
        stream: true,
        messages: request.messages.map((m) => ({
          role: m.role,
          content: textOf(m.content),
        })),
      }),
      signal: request.signal,
    });

    if (!response.ok || !response.body) {
      throw new Error(`Gateway returned ${response.status} ${response.statusText}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let inputTokens = 0;
    let outputTokens = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // SSE frames are separated by a blank line; hold the trailing partial.
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        const line = frame.split("\n").find((l) => l.startsWith("data:"));
        if (!line) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;

        try {
          const parsed = JSON.parse(payload);
          const delta = parsed.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta.length > 0) {
            yield { type: "delta", text: delta };
          }
          if (parsed.usage) {
            inputTokens = parsed.usage.prompt_tokens ?? inputTokens;
            outputTokens = parsed.usage.completion_tokens ?? outputTokens;
          }
        } catch {
          // A frame we cannot parse is not worth failing a live stream over.
          continue;
        }
      }
    }

    yield { type: "done", inputTokens, outputTokens };
  }
}

/**
 * Development stand-in for the gateway.
 *
 * Streams deterministic text at a realistic cadence so the whole console —
 * streaming, cost accrual, provenance, cap enforcement — is exercisable without
 * credentials or a running gateway. It reports which lane and model the request
 * resolved to, which makes the routing behaviour visible while building the UI.
 */
export class LocalGateway implements Provider {
  readonly name = "local";

  async *stream(request: ProviderRequest): AsyncIterable<ProviderEvent> {
    const last = request.messages[request.messages.length - 1];
    const prompt = last ? textOf(last.content) : "";
    const promptTokens = Math.ceil(
      request.messages.reduce((n, m) => n + textOf(m.content).length, 0) / 3.2,
    );

    const body = this.#compose(prompt, request.candidate);
    const words = body.split(/(\s+)/);
    let emitted = 0;

    for (const word of words) {
      if (request.signal?.aborted) break;
      yield { type: "delta", text: word };
      emitted += word.length;
      // Cadence roughly matching a real stream, so the UI is tuned against
      // something that moves rather than text that lands all at once.
      await new Promise((r) => setTimeout(r, word.trim() ? 18 : 4));
    }

    yield {
      type: "done",
      inputTokens: promptTokens,
      outputTokens: Math.ceil(emitted / 3.2),
    };
  }

  #compose(prompt: string, candidate: RoutingCandidate): string {
    const trimmed = prompt.trim();
    const subject = trimmed.length > 90 ? `${trimmed.slice(0, 90)}…` : trimmed;
    return [
      `This response came from the local development gateway, so the text is generated`,
      `rather than a model answer — but everything around it is real.`,
      `Your request resolved to ${candidate.modelId} at ${candidate.effort ?? "default"} effort,`,
      `on a ${candidate.zeroRetention ? "zero-retention" : "standard-retention"} endpoint.`,
      `Input is billed at $${candidate.inputCostPerMTok.toFixed(2)} per million tokens and output`,
      `at $${candidate.outputCostPerMTok.toFixed(2)}. The cost shown below was computed from those`,
      `rates against the tokens actually streamed, and the same figure was written to the`,
      `spend ledger and charged against this organization's cap.`,
      subject ? `You asked: ${subject}` : `You sent an empty message.`,
      `Set CROWELM_GATEWAY_URL to route to the real gateway instead.`,
    ].join(" ");
  }
}

export function resolveProvider(): Provider {
  const url = process.env.CROWELM_GATEWAY_URL;
  const key = process.env.CROWELM_GATEWAY_KEY;
  if (url && key) return new RemoteGateway(url, key);
  return new LocalGateway();
}
