import { describe, expect, it } from "vitest";
import { iterateServerSentEventData } from "../src/main/providers/sse";

/** Builds a stream that delivers the given string chunks one by one. */
function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<string[]> {
  const out: string[] = [];
  for await (const data of iterateServerSentEventData(stream)) out.push(data);
  return out;
}

describe("iterateServerSentEventData", () => {
  it("yields each data payload and skips event lines", async () => {
    expect(await collect(streamOf("event: a\ndata: one\n\nevent: b\ndata: two\n\n"))).toEqual(["one", "two"]);
  });

  it("reassembles a line split across chunks, even mid-word", async () => {
    expect(await collect(streamOf("da", "ta: hel", "lo\n", "\ndata: wor", "ld\n\n"))).toEqual(["hello", "world"]);
  });

  it("handles CRLF line endings", async () => {
    expect(await collect(streamOf("data: x\r\n\r\ndata: y\r\n\r\n"))).toEqual(["x", "y"]);
  });

  it("ignores comment keep-alives such as ': OPENROUTER PROCESSING'", async () => {
    expect(await collect(streamOf(": OPENROUTER PROCESSING\n\ndata: real\n\n: ping\n\n"))).toEqual(["real"]);
  });

  it("yields a final data line that has no trailing newline", async () => {
    expect(await collect(streamOf("data: last"))).toEqual(["last"]);
  });

  it("passes [DONE] through for the caller to interpret", async () => {
    expect(await collect(streamOf("data: [DONE]\n\n"))).toEqual(["[DONE]"]);
  });

  it("does not split multi-byte characters across chunk boundaries", async () => {
    const bytes = new TextEncoder().encode("data: héllo ✓\n\n");
    const middle = 8; // inside the two-byte "é"
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, middle));
        controller.enqueue(bytes.slice(middle));
        controller.close();
      },
    });
    expect(await collect(stream)).toEqual(["héllo ✓"]);
  });
});
