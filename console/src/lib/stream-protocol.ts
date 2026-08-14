import type { GatewayErrorCode, Provenance, SpendState, Usage } from "./types";

/**
 * The SSE protocol between the route handler and the chat surface.
 *
 * This is deliberately richer than a text-delta stream, and that is the point.
 * A chat wrapper only needs tokens; this console also has to answer "who served
 * this and under what policy" and "what did it cost" — so those are first-class
 * frames rather than something fetched afterward.
 *
 * `meta` is emitted before the first token. The routing decision is known once
 * policy resolves, which is strictly before the provider is called, so the UI
 * can show the resolved model and retention posture while the answer is still
 * arriving instead of retroactively.
 *
 * Note this is why the console hand-rolls SSE rather than using the Vercel AI
 * SDK as §9 suggests: `useChat` models a text/tool-delta stream, and the frames
 * that make this product what it is would have to travel out-of-band. The
 * plumbing saved is roughly the `parseStream` function below.
 */
export type StreamEvent =
  | { type: "meta"; messageId: string; provenance: Provenance; spend: SpendState }
  | { type: "delta"; text: string }
  | { type: "usage"; usage: Usage; spend: SpendState }
  | { type: "error"; code: GatewayErrorCode | "internal"; message: string }
  | { type: "done"; finishReason: "stop" | "length" | "error" | "aborted" };

export function encodeEvent(event: StreamEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

/** Parse an SSE byte stream into typed events. */
export async function* parseStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<StreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        const line = frame.split("\n").find((l) => l.startsWith("data:"));
        if (!line) continue;
        try {
          yield JSON.parse(line.slice(5).trim()) as StreamEvent;
        } catch {
          continue;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
