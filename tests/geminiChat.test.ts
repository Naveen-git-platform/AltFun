import { afterEach, describe, expect, it } from "vitest";
import {
  GeminiChatProvider,
  buildGenerateContentBody,
  buildInteractionsBody,
  historyAsText,
} from "../src/main/providers/gemini/chat";
import { resolveProviderConfig } from "../src/main/providerConfig";
import { ProviderConfigurationError, ProviderRequestError, type StreamChatRequest } from "../src/main/providers/types";
import { sseEvent, startFakeServer, type FakeServer } from "./helpers/fakeServer";

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const KEY = "test-gemini-key-123";
const baseRequest = (overrides: Partial<StreamChatRequest> = {}): StreamChatRequest => ({
  images: [{ jpegBase64: "AAAA", label: "user's screen (image dimensions: 1280x720 pixels)" }],
  systemPrompt: "SYSTEM",
  history: [{ userText: "earlier q", assistantText: "earlier a" }],
  userPrompt: "where is save?",
  ...overrides,
});

const interactionsDelta = (text: string) =>
  sseEvent({ event_type: "step.delta", index: 0, delta: { type: "text", text } }, "step.delta");

describe("GeminiChatProvider - interactions style", () => {
  it("posts the documented request shape with the key in a header, not the URL", async () => {
    server = await startFakeServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(interactionsDelta("hi") + sseEvent("[DONE]", "done"));
    });
    const config = resolveProviderConfig({ GEMINI_API_KEY: KEY, GEMINI_CHAT_MODEL: "m-1" });
    await new GeminiChatProvider(config, { baseUrl: server.baseUrl }).streamChat(baseRequest());

    const sent = server.requests[0];
    expect(sent.method).toBe("POST");
    expect(sent.url).toBe("/v1beta/interactions");
    expect(sent.url).not.toContain(KEY);
    expect(sent.headers["x-goog-api-key"]).toBe(KEY);
    expect(sent.body.model).toBe("m-1");
    expect(sent.body.stream).toBe(true);
    expect(sent.body.system_instruction).toBe("SYSTEM");
    // image, its label, folded history, then the question - in that order
    expect(sent.body.input).toEqual([
      { type: "image", data: "AAAA", mime_type: "image/jpeg" },
      { type: "text", text: "user's screen (image dimensions: 1280x720 pixels)" },
      { type: "text", text: expect.stringContaining("user: earlier q\nassistant: earlier a") },
      { type: "text", text: "where is save?" },
    ]);
  });

  it("accumulates only text deltas, ignoring status/thought/usage events, across split chunks", async () => {
    const stream =
      sseEvent({ event_type: "interaction.created" }, "interaction.created") +
      sseEvent({ event_type: "step.start", step: { type: "model_output" } }, "step.start") +
      interactionsDelta("click the ") +
      sseEvent({ event_type: "step.delta", delta: { type: "thought_summary", text: "hmm" } }, "step.delta") +
      interactionsDelta("save button. [POINT:640,360:save]") +
      sseEvent(
        { event_type: "interaction.completed", interaction: { status: "completed", usage: {} } },
        "interaction.completed",
      ) +
      sseEvent("[DONE]", "done");
    server = await startFakeServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(stream.slice(0, 41)); // split mid-line on purpose
      setTimeout(() => response.end(stream.slice(41)), 15);
    });
    const updates: string[] = [];
    const provider = new GeminiChatProvider(resolveProviderConfig({ GEMINI_API_KEY: KEY }), {
      baseUrl: server.baseUrl,
    });
    const text = await provider.streamChat(baseRequest({ onTextSoFar: (soFar) => updates.push(soFar) }));
    expect(text).toBe("click the save button. [POINT:640,360:save]");
    expect(updates.at(-1)).toBe(text);
  });

  it("fails on an in-stream error event", async () => {
    server = await startFakeServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        interactionsDelta("partial") + sseEvent({ event_type: "error", error: { message: "overloaded" } }, "error"),
      );
    });
    const provider = new GeminiChatProvider(resolveProviderConfig({ GEMINI_API_KEY: KEY }), {
      baseUrl: server.baseUrl,
    });
    await expect(provider.streamChat(baseRequest())).rejects.toThrow(/overloaded/);
  });

  it("fails when the interaction completes with a non-completed status", async () => {
    server = await startFakeServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        sseEvent({ event_type: "interaction.completed", interaction: { status: "failed" } }, "interaction.completed"),
      );
    });
    const provider = new GeminiChatProvider(resolveProviderConfig({ GEMINI_API_KEY: KEY }), {
      baseUrl: server.baseUrl,
    });
    await expect(provider.streamChat(baseRequest())).rejects.toThrow(/status "failed"/);
  });
});

describe("GeminiChatProvider - generateContent style", () => {
  const config = () =>
    resolveProviderConfig({ GEMINI_API_KEY: KEY, GEMINI_API_STYLE: "generateContent", GEMINI_CHAT_MODEL: "m-2" });

  it("posts to :streamGenerateContent?alt=sse with role-tagged history and inlineData", async () => {
    server = await startFakeServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        sseEvent({ candidates: [{ content: { parts: [{ text: "hello " }] } }] }) +
          sseEvent({ candidates: [{ content: { parts: [{ text: "world" }] }, finishReason: "STOP" }] }),
      );
    });
    const text = await new GeminiChatProvider(config(), { baseUrl: server.baseUrl }).streamChat(baseRequest());
    expect(text).toBe("hello world");

    const sent = server.requests[0];
    expect(sent.url).toBe("/v1beta/models/m-2:streamGenerateContent?alt=sse");
    expect(sent.headers["x-goog-api-key"]).toBe(KEY);
    expect(sent.body.systemInstruction).toEqual({ parts: [{ text: "SYSTEM" }] });
    expect(sent.body.contents[0]).toEqual({ role: "user", parts: [{ text: "earlier q" }] });
    expect(sent.body.contents[1]).toEqual({ role: "model", parts: [{ text: "earlier a" }] });
    expect(sent.body.contents[2].role).toBe("user");
    expect(sent.body.contents[2].parts[0]).toEqual({ inlineData: { mimeType: "image/jpeg", data: "AAAA" } });
    expect(sent.body.contents[2].parts.at(-1)).toEqual({ text: "where is save?" });
  });

  it("surfaces a blocked prompt instead of returning silence", async () => {
    server = await startFakeServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(sseEvent({ promptFeedback: { blockReason: "SAFETY" } }));
    });
    await expect(new GeminiChatProvider(config(), { baseUrl: server.baseUrl }).streamChat(baseRequest())).rejects.toThrow(
      /blocked.*SAFETY/,
    );
  });

  it("surfaces a safety stop with no text", async () => {
    server = await startFakeServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(sseEvent({ candidates: [{ finishReason: "SAFETY" }] }));
    });
    await expect(new GeminiChatProvider(config(), { baseUrl: server.baseUrl }).streamChat(baseRequest())).rejects.toThrow(
      /SAFETY/,
    );
  });

  it("a MAX_TOKENS finish that carries text is not an error", async () => {
    server = await startFakeServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        sseEvent({ candidates: [{ content: { parts: [{ text: "cut off" }] }, finishReason: "MAX_TOKENS" }] }),
      );
    });
    expect(await new GeminiChatProvider(config(), { baseUrl: server.baseUrl }).streamChat(baseRequest())).toBe(
      "cut off",
    );
  });
});

describe("GeminiChatProvider - failures", () => {
  it("refuses to call out without a key, with an actionable message", async () => {
    const provider = new GeminiChatProvider(resolveProviderConfig({}));
    expect(provider.isConfigured()).toBe(false);
    await expect(provider.streamChat(baseRequest())).rejects.toBeInstanceOf(ProviderConfigurationError);
    await expect(provider.streamChat(baseRequest())).rejects.toThrow(/GEMINI_API_KEY/);
  });

  it.each([
    [401, /GEMINI_API_KEY/],
    [404, /GEMINI_CHAT_MODEL|GEMINI_API_STYLE/],
    [429, /Rate limited/],
    [500, /server error/],
  ])("HTTP %i becomes an error carrying the status and a hint", async (status, hint) => {
    server = await startFakeServer((_request, response) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "upstream said no" } }));
    });
    const provider = new GeminiChatProvider(resolveProviderConfig({ GEMINI_API_KEY: KEY }), {
      baseUrl: server.baseUrl,
    });
    const failure = await provider.streamChat(baseRequest()).catch((error) => error);
    expect(failure).toBeInstanceOf(ProviderRequestError);
    expect(failure.status).toBe(status);
    expect(failure.message).toContain("upstream said no");
    expect(failure.message).toMatch(hint);
  });

  it("scrubs the API key even when the SERVER echoes it back in its error body", async () => {
    // Without redaction this test fails: the server body is copied into the message.
    server = await startFakeServer((_request, response) => {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: `API key not valid: ${KEY}` } }));
    });
    const provider = new GeminiChatProvider(resolveProviderConfig({ GEMINI_API_KEY: KEY }), {
      baseUrl: server.baseUrl,
    });
    const failure = await provider.streamChat(baseRequest()).catch((error) => error);
    expect(failure).toBeInstanceOf(ProviderRequestError);
    expect(failure.message).toContain("[redacted]");
    expect(failure.message).not.toContain(KEY);
  });

  it("aborting the request rejects instead of hanging", async () => {
    server = await startFakeServer(() => {
      /* never respond */
    });
    const controller = new AbortController();
    const provider = new GeminiChatProvider(resolveProviderConfig({ GEMINI_API_KEY: KEY }), {
      baseUrl: server.baseUrl,
    });
    const pending = provider.streamChat(baseRequest({ signal: controller.signal }));
    setTimeout(() => controller.abort(), 20);
    // Must be an abort, not just any failure (a refused connection would also reject).
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("request builders", () => {
  it("omits the history block entirely when there is none", () => {
    expect(historyAsText([])).toBeNull();
    const body = buildInteractionsBody("m", baseRequest({ history: [] }));
    expect(body.input.map((item) => item.type)).toEqual(["image", "text", "text"]);
  });

  it("sends images only on the current turn in generateContent style", () => {
    const body = buildGenerateContentBody(
      baseRequest({
        history: [
          { userText: "a", assistantText: "b" },
          { userText: "c", assistantText: "d" },
        ],
      }),
    );
    expect(JSON.stringify(body.contents).match(/inlineData/g)).toHaveLength(1);
    expect(body.contents).toHaveLength(5);
  });
});
