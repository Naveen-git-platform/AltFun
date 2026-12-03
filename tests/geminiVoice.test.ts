import { afterEach, describe, expect, it, vi } from "vitest";
import {
  base64ToBytes,
  bytesToBase64,
  ensurePlayableWav,
  looksLikeWav,
  sampleRateFromMimeType,
} from "../src/main/providers/gemini/audio";
import { GeminiSpeechProvider } from "../src/main/providers/gemini/speech";
import { GeminiTranscriptionProvider, cleanTranscript } from "../src/main/providers/gemini/transcribe";
import { resolveProviderConfig } from "../src/main/providerConfig";
import { ProviderConfigurationError, ProviderRequestError } from "../src/main/providers/types";
import { encodePcm16Wav } from "../src/shared/recording";
import { startFakeServer, type FakeServer } from "./helpers/fakeServer";

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

const KEY = "voice-test-key";
const config = (extra: Record<string, string> = {}) => resolveProviderConfig({ GEMINI_API_KEY: KEY, ...extra });
const wav = () => encodePcm16Wav(new Int16Array([1, 2, 3, 4]), 16000);
const json = (response: import("node:http").ServerResponse, body: unknown, status = 200) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

describe("cleanTranscript", () => {
  it.each(["[silence]", "(no speech)", "No speech.", "[inaudible]", "silence", '"no audio"', "(No intelligible speech detected)"])(
    "treats %j as no speech",
    (text) => expect(cleanTranscript(text)).toBe(""),
  );

  it("keeps real speech, trims, and strips one layer of wrapping quotes", () => {
    expect(cleanTranscript("  where is the save button?  ")).toBe("where is the save button?");
    expect(cleanTranscript('"where is the save button?"')).toBe("where is the save button?");
    // A sentence that merely starts with a keyword is real speech.
    expect(cleanTranscript("silence is golden, why is that")).toBe("silence is golden, why is that");
    expect(cleanTranscript("nothing works on my screen")).toBe("nothing works on my screen");
  });
});

describe("GeminiTranscriptionProvider", () => {
  it("interactions style: sends text + inline wav audio and reads model_output text", async () => {
    server = await startFakeServer((_request, response) =>
      json(response, { steps: [{ type: "user_input" }, { type: "model_output", content: [{ type: "text", text: " hello there " }] }] }),
    );
    const audio = wav();
    const provider = new GeminiTranscriptionProvider(config({ GEMINI_TRANSCRIBE_MODEL: "stt-1" }), { baseUrl: server.baseUrl });
    expect(await provider.transcribe(audio)).toBe("hello there");

    const sent = server.requests[0];
    expect(sent.url).toBe("/v1beta/interactions");
    expect(sent.headers["x-goog-api-key"]).toBe(KEY);
    expect(sent.body.model).toBe("stt-1");
    expect(sent.body.input[0].type).toBe("text");
    expect(sent.body.input[1]).toEqual({ type: "audio", data: bytesToBase64(audio), mime_type: "audio/wav" });
  });

  it("generateContent style: sends inlineData and reads candidate text", async () => {
    server = await startFakeServer((_request, response) =>
      json(response, { candidates: [{ content: { parts: [{ text: "good " }, { text: "morning" }] } }] }),
    );
    const provider = new GeminiTranscriptionProvider(config({ GEMINI_API_STYLE: "generateContent", GEMINI_TRANSCRIBE_MODEL: "stt-2" }), {
      baseUrl: server.baseUrl,
    });
    expect(await provider.transcribe(wav())).toBe("good morning");
    expect(server.requests[0].url).toBe("/v1beta/models/stt-2:generateContent");
    expect(server.requests[0].body.contents[0].parts[1].inlineData.mimeType).toBe("audio/wav");
  });

  it("returns an empty transcript when the model reports silence", async () => {
    server = await startFakeServer((_request, response) => json(response, { steps: [{ type: "model_output", content: [{ type: "text", text: "[silence]" }] }] }));
    const provider = new GeminiTranscriptionProvider(config(), { baseUrl: server.baseUrl });
    expect(await provider.transcribe(wav())).toBe("");
  });

  it("returns empty (not a crash) when the response has no text at all", async () => {
    server = await startFakeServer((_request, response) => json(response, { steps: [] }));
    expect(await new GeminiTranscriptionProvider(config(), { baseUrl: server.baseUrl }).transcribe(wav())).toBe("");
  });

  it("throws a configuration error without a key, and never sends a request", async () => {
    server = await startFakeServer((_request, response) => json(response, {}));
    const provider = new GeminiTranscriptionProvider(resolveProviderConfig({}), { baseUrl: server.baseUrl });
    expect(provider.isConfigured()).toBe(false);
    await expect(provider.transcribe(wav())).rejects.toBeInstanceOf(ProviderConfigurationError);
    expect(server.requests).toHaveLength(0);
  });

  it("refuses an oversized clip before uploading it", async () => {
    server = await startFakeServer((_request, response) => json(response, {}));
    const provider = new GeminiTranscriptionProvider(config(), { baseUrl: server.baseUrl });
    await expect(provider.transcribe(new Uint8Array(15 * 1024 * 1024))).rejects.toThrow(/too large/);
    expect(server.requests).toHaveLength(0);
  });

  it("reports an HTTP failure with a hint, and scrubs the key if the server echoes it", async () => {
    server = await startFakeServer((_request, response) => json(response, { error: { message: `bad key ${KEY}` } }, 403));
    const failure = await new GeminiTranscriptionProvider(config(), { baseUrl: server.baseUrl }).transcribe(wav()).catch((error) => error);
    expect(failure).toBeInstanceOf(ProviderRequestError);
    expect(failure.message).toMatch(/403.*bad key \[redacted\].*GEMINI_API_KEY/);
    expect(failure.message).not.toContain(KEY);
  });

  it("reports an error object inside a 200 response", async () => {
    server = await startFakeServer((_request, response) => json(response, { error: { message: "model busy" } }));
    await expect(new GeminiTranscriptionProvider(config(), { baseUrl: server.baseUrl }).transcribe(wav())).rejects.toThrow(/model busy/);
  });
});

describe("audio helpers", () => {
  it("recognises WAV vs raw PCM", () => {
    expect(looksLikeWav(wav())).toBe(true);
    expect(looksLikeWav(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))).toBe(false);
    expect(looksLikeWav(new Uint8Array(3))).toBe(false);
  });

  it("reads the sample rate from the mime type, defaulting to 24 kHz", () => {
    expect(sampleRateFromMimeType("audio/L16;codec=pcm;rate=16000")).toBe(16000);
    expect(sampleRateFromMimeType("audio/L16;rate=24000")).toBe(24000);
    expect(sampleRateFromMimeType(undefined)).toBe(24000);
    expect(sampleRateFromMimeType("audio/wav")).toBe(24000);
  });

  it("passes a WAV through untouched", () => {
    const original = wav();
    expect(ensurePlayableWav(original, "audio/wav").audioBytes).toBe(original);
  });

  it("wraps raw little-endian PCM16 in a WAV header at the stated rate", () => {
    const raw = new Uint8Array([0x01, 0x00, 0xff, 0xff, 0x00, 0x80]); // 1, -1, -32768
    const result = ensurePlayableWav(raw, "audio/L16;codec=pcm;rate=22050");
    expect(result.mimeType).toBe("audio/wav");
    const view = new DataView(result.audioBytes.buffer, result.audioBytes.byteOffset);
    expect(looksLikeWav(result.audioBytes)).toBe(true);
    expect(view.getUint32(24, true)).toBe(22050);
    expect([44, 46, 48].map((offset) => view.getInt16(offset, true))).toEqual([1, -1, -32768]);
  });

  it("passes a compressed container (mp3/ogg) through with its own mime type instead of wrapping it as PCM", () => {
    const mp3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2]);
    const result = ensurePlayableWav(mp3, "audio/mpeg");
    expect(result.mimeType).toBe("audio/mpeg");
    expect(result.audioBytes).toBe(mp3);
  });

  it("treats audio with no mime type as raw PCM (the historical default)", () => {
    const result = ensurePlayableWav(new Uint8Array([1, 0, 2, 0]), undefined);
    expect(result.mimeType).toBe("audio/wav");
    expect(looksLikeWav(result.audioBytes)).toBe(true);
  });

  it("base64 round-trips", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual(Array.from(bytes));
  });
});

describe("GeminiSpeechProvider", () => {
  it("interactions style: sends the documented TTS request and returns playable WAV", async () => {
    const audio = wav();
    server = await startFakeServer((_request, response) =>
      json(response, { steps: [{ type: "model_output", content: [{ type: "audio", data: bytesToBase64(audio), mime_type: "audio/wav" }] }] }),
    );
    const provider = new GeminiSpeechProvider(config({ GEMINI_TTS_MODEL: "tts-1", GEMINI_TTS_VOICE: "Puck" }), { baseUrl: server.baseUrl });
    const speech = await provider.synthesize("hello there");

    expect(speech?.mimeType).toBe("audio/wav");
    expect(Array.from(speech!.audioBytes)).toEqual(Array.from(audio));
    const sent = server.requests[0];
    expect(sent.body.model).toBe("tts-1");
    expect(sent.body.input).toEqual([{ type: "user_input", content: [{ type: "text", text: "hello there" }] }]);
    expect(sent.body.response_format).toEqual({ type: "audio" });
    expect(sent.body.generation_config).toEqual({ speech_config: [{ voice: "Puck" }] });
    expect(sent.headers["x-goog-api-key"]).toBe(KEY);
  });

  it("generateContent style: requests AUDIO modality and wraps the raw PCM it returns", async () => {
    const pcm = new Uint8Array([1, 0, 2, 0]);
    server = await startFakeServer((_request, response) =>
      json(response, { candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: bytesToBase64(pcm) } }] } }] }),
    );
    const provider = new GeminiSpeechProvider(config({ GEMINI_API_STYLE: "generateContent", GEMINI_TTS_VOICE: "Kore" }), { baseUrl: server.baseUrl });
    const speech = await provider.synthesize("hi");
    expect(looksLikeWav(speech!.audioBytes)).toBe(true);

    const body = server.requests[0].body;
    expect(body.generationConfig.responseModalities).toEqual(["AUDIO"]);
    expect(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Kore");
  });

  it("returns null (so the Windows voice speaks) on HTTP errors, empty replies and network failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    server = await startFakeServer((_request, response) => json(response, { error: { message: "quota" } }, 429));
    expect(await new GeminiSpeechProvider(config(), { baseUrl: server.baseUrl }).synthesize("hi")).toBeNull();
    await server.close();

    server = await startFakeServer((_request, response) => json(response, { steps: [] }));
    expect(await new GeminiSpeechProvider(config(), { baseUrl: server.baseUrl }).synthesize("hi")).toBeNull();
    await server.close();

    server = undefined;
    expect(await new GeminiSpeechProvider(config(), { baseUrl: "http://127.0.0.1:1" }).synthesize("hi")).toBeNull();
  });

  it("returns null without a key and does not call the network", async () => {
    server = await startFakeServer((_request, response) => json(response, {}));
    const provider = new GeminiSpeechProvider(resolveProviderConfig({}), { baseUrl: server.baseUrl });
    expect(provider.isConfigured()).toBe(false);
    expect(await provider.synthesize("hi")).toBeNull();
    expect(server.requests).toHaveLength(0);
  });

  it("re-throws an abort instead of swallowing it as a TTS failure", async () => {
    server = await startFakeServer(() => {
      /* never respond */
    });
    const controller = new AbortController();
    const pending = new GeminiSpeechProvider(config(), { baseUrl: server.baseUrl }).synthesize("hi", controller.signal);
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("scrubs the key from the log line even when the server echoes it back", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    server = await startFakeServer((_request, response) =>
      json(response, { error: { message: `denied for key ${KEY}` } }, 403),
    );
    await new GeminiSpeechProvider(config(), { baseUrl: server.baseUrl }).synthesize("hi");
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("denied for key [redacted]");
    expect(logged).not.toContain(KEY);
  });
});
