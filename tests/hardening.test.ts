import { describe, expect, it } from "vitest";
import { parseRecordingPayload } from "../src/main/engineValidation";
import { iterateServerSentEventData } from "../src/main/providers/sse";
import { withTimeout } from "../src/main/providers/timeouts";
import { startFakeServer } from "./helpers/fakeServer";
import { liveVoiceRoundTripCheck } from "../src/main/doctor/liveChecks";
import { runChecks } from "../src/main/doctor/framework";
import type { Providers } from "../src/main/providers/types";

describe("withTimeout", () => {
  it("aborts with a TimeoutError once the deadline passes", async () => {
    const signal = withTimeout(undefined, 20);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(signal.aborted).toBe(true);
    expect((signal.reason as Error).name).toBe("TimeoutError");
  });

  it("still honours the caller's own abort, with the caller's reason", () => {
    const caller = new AbortController();
    const combined = withTimeout(caller.signal, 60_000);
    expect(combined.aborted).toBe(false);
    caller.abort();
    expect(combined.aborted).toBe(true);
    expect((combined.reason as Error).name).toBe("AbortError");
  });

  it("a stalled server cannot hold a request open past the deadline", async () => {
    const server = await startFakeServer(() => {
      /* accept the request, never answer */
    });
    try {
      const startedAt = Date.now();
      await expect(fetch(server.baseUrl, { signal: withTimeout(undefined, 80) })).rejects.toMatchObject({
        name: "TimeoutError",
      });
      expect(Date.now() - startedAt).toBeLessThan(2000);
    } finally {
      await server.close();
    }
  });
});

describe("iterateServerSentEventData releases the connection on early exit", () => {
  it("cancels the underlying stream when the consumer stops reading", async () => {
    let cancelled = false;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(encoder.encode("data: one\n\n"));
      },
      cancel() {
        cancelled = true;
      },
    });
    for await (const data of iterateServerSentEventData(stream)) {
      expect(data).toBe("one");
      break; // e.g. [DONE] or an error event: stop without draining
    }
    expect(cancelled).toBe(true);
  });
});

describe("parseRecordingPayload (a window is not fully trusted)", () => {
  const valid = {
    sessionId: 3,
    wavBytes: new Uint8Array(44),
    durationSeconds: 1.5,
    isSilentOrTooShort: false,
    wasTruncated: false,
  };

  it("accepts a well-formed clip", () => {
    expect(parseRecordingPayload(valid)).toEqual(valid);
  });

  it.each([
    ["null", null],
    ["a string", "clip"],
    ["a missing session id", { ...valid, sessionId: undefined }],
    ["a fractional session id", { ...valid, sessionId: 1.5 }],
    ["bytes that are not a Uint8Array", { ...valid, wavBytes: [1, 2, 3] }],
    ["a negative duration", { ...valid, durationSeconds: -1 }],
    ["a NaN duration", { ...valid, durationSeconds: Number.NaN }],
    ["a non-boolean flag", { ...valid, isSilentOrTooShort: "no" }],
    ["an absurdly large clip", { ...valid, wavBytes: new Uint8Array(17 * 1024 * 1024) }],
  ])("rejects %s", (_label, payload) => {
    expect(parseRecordingPayload(payload)).toBeNull();
  });

  it("drops unexpected extra fields", () => {
    const parsed = parseRecordingPayload({ ...valid, evil: "payload" });
    expect(parsed).not.toHaveProperty("evil");
  });
});

describe("doctor voice round trip: whole words only", () => {
  const providersHearing = (heard: string): Providers => ({
    chat: { id: "gemini", modelName: "m", isConfigured: () => true, streamChat: async () => "ok" },
    speech: {
      modelName: "tts",
      isConfigured: () => true,
      synthesize: async () => ({ audioBytes: new Uint8Array(2048), mimeType: "audio/wav" }),
    },
    transcription: { modelName: "stt", isConfigured: () => true, transcribe: async () => heard },
  });
  const statusFor = async (heard: string) =>
    (await runChecks([liveVoiceRoundTripCheck(providersHearing(heard))]))[0].status;

  it("passes on the real phrase and on a partial but genuine match", async () => {
    expect(await statusFor("Testing, one, two, three.")).toBe("pass");
    expect(await statusFor("testing one two")).toBe("pass");
  });

  it("accepts digits, which is how the real transcriber wrote it: 'Testing 1 2 3.'", async () => {
    expect(await statusFor("Testing 1 2 3.")).toBe("pass");
    // digits that are not the probe numbers don't count
    expect(await statusFor("room 12 and 45")).toBe("warn");
  });

  it("does NOT pass on unrelated text that merely contains the letters 'one'", async () => {
    expect(await statusFor("someone said phone none")).toBe("warn");
    expect(await statusFor("")).toBe("warn");
  });
});
