import { afterEach, describe, expect, it } from "vitest";
import { OpenRouterChatProvider, buildChatCompletionsBody } from "../src/main/providers/openrouter/chat";
import { fetchOpenRouterVisionModels, parseVisionModels } from "../src/main/providers/openrouter/catalog";
import { resolveProviderConfig } from "../src/main/providerConfig";
import { ProviderConfigurationError, ProviderRequestError, type StreamChatRequest } from "../src/main/providers/types";
import { sseEvent, startFakeServer, type FakeServer } from "./helpers/fakeServer";

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const KEY = "sk-or-test-key";
const config = (extra: Record<string, string> = {}) =>
  resolveProviderConfig({ OPENROUTER_API_KEY: KEY, OPENROUTER_MODEL: "vendor/vision:free", ...extra });
const request = (overrides: Partial<StreamChatRequest> = {}): StreamChatRequest => ({
  images: [{ jpegBase64: "BBBB", label: "label" }],
  systemPrompt: "SYS",
  history: [{ userText: "q0", assistantText: "a0" }],
  userPrompt: "now?",
  ...overrides,
});
const chunk = (content: string) => sseEvent({ choices: [{ delta: { content }, finish_reason: null }] });

describe("OpenRouterChatProvider", () => {
  it("sends an OpenAI-style vision request with Bearer auth", async () => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(chunk("ok") + "data: [DONE]\n\n");
    });
    await new OpenRouterChatProvider(config(), { baseUrl: server.baseUrl }).streamChat(request());

    const sent = server.requests[0];
    expect(sent.url).toBe("/chat/completions");
    expect(sent.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent.body.model).toBe("vendor/vision:free");
    expect(sent.body.stream).toBe(true);
    expect(sent.body.messages[0]).toEqual({ role: "system", content: "SYS" }); // string, not parts
    expect(sent.body.messages[1]).toEqual({ role: "user", content: "q0" });
    expect(sent.body.messages[2]).toEqual({ role: "assistant", content: "a0" });
    const current = sent.body.messages[3].content;
    expect(current[0]).toEqual({ type: "image_url", image_url: { url: "data:image/jpeg;base64,BBBB" } });
    expect(current.at(-1)).toEqual({ type: "text", text: "now?" });
  });

  it("ignores comment keep-alives and usage-only chunks, and stops at [DONE]", async () => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": OPENROUTER PROCESSING\n\n");
      res.write(chunk("hel"));
      res.write(": OPENROUTER PROCESSING\n\n");
      res.write(chunk("lo"));
      res.write(sseEvent({ choices: [{ delta: { content: "" }, finish_reason: "stop" }], usage: { total_tokens: 5 } }));
      res.end(
        "data: [DONE]\n\ndata: " + JSON.stringify({ choices: [{ delta: { content: "SHOULD NOT APPEAR" } }] }) + "\n\n",
      );
    });
    expect(await new OpenRouterChatProvider(config(), { baseUrl: server.baseUrl }).streamChat(request())).toBe("hello");
  });

  it("throws on a mid-stream error chunk", async () => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        chunk("part") +
          sseEvent({
            error: { code: 502, message: "provider dropped" },
            choices: [{ finish_reason: "error", delta: { content: "" } }],
          }),
      );
    });
    await expect(
      new OpenRouterChatProvider(config(), { baseUrl: server.baseUrl }).streamChat(request()),
    ).rejects.toThrow(/provider dropped/);
  });

  it("throws on finish_reason error even without an error object", async () => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(sseEvent({ choices: [{ finish_reason: "error", delta: { content: "" } }] }));
    });
    await expect(
      new OpenRouterChatProvider(config(), { baseUrl: server.baseUrl }).streamChat(request()),
    ).rejects.toThrow(/upstream error/);
  });

  it("needs both a key and a chosen model, and says which is missing", async () => {
    const noKey = new OpenRouterChatProvider(resolveProviderConfig({ OPENROUTER_MODEL: "m" }));
    expect(noKey.isConfigured()).toBe(false);
    await expect(noKey.streamChat(request())).rejects.toThrow(/OPENROUTER_API_KEY/);

    const noModel = new OpenRouterChatProvider(resolveProviderConfig({ OPENROUTER_API_KEY: KEY }));
    expect(noModel.isConfigured()).toBe(false);
    expect(noModel.modelName).toMatch(/choose/);
    const failure = await noModel.streamChat(request()).catch((error) => error);
    expect(failure).toBeInstanceOf(ProviderConfigurationError);
    expect(failure.message).toMatch(/vision model/);
  });

  it.each([
    [401, /OPENROUTER_API_KEY/],
    [402, /credits/],
    [429, /free models/],
  ])("HTTP %i is reported with status and hint, and the key is scrubbed if echoed", async (status, hint) => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: status, message: `nope (${KEY})` } }));
    });
    const failure = await new OpenRouterChatProvider(config(), { baseUrl: server.baseUrl })
      .streamChat(request())
      .catch((error) => error);
    expect(failure).toBeInstanceOf(ProviderRequestError);
    expect(failure.status).toBe(status);
    expect(failure.message).toMatch(hint);
    expect(failure.message).not.toContain(KEY);
  });

  it("builds the body with images only on the current turn", () => {
    const body = buildChatCompletionsBody(
      "m",
      request({
        history: [
          { userText: "a", assistantText: "b" },
          { userText: "c", assistantText: "d" },
        ],
      }),
    );
    expect(JSON.stringify(body.messages).match(/"type":"image_url"/g)).toHaveLength(1);
    expect(body.messages).toHaveLength(6); // system + 2 exchanges (4) + current
  });
});

describe("OpenRouter model catalog", () => {
  const sample = {
    data: [
      {
        id: "b/paid-vision",
        name: "B Paid",
        context_length: 8000,
        pricing: { prompt: "0.000001", completion: "0.000002" },
        architecture: { input_modalities: ["text", "image"] },
      },
      {
        id: "a/text-only",
        name: "A Text",
        pricing: { prompt: "0", completion: "0" },
        architecture: { input_modalities: ["text"] },
      },
      {
        id: "c/free-vision:free",
        name: "C Free",
        context_length: 32000,
        pricing: { prompt: "0", completion: "0" },
        architecture: { input_modalities: ["text", "image"] },
      },
      { id: "d/no-arch", name: "D" },
      { name: "no id", architecture: { input_modalities: ["image"] } },
      {
        id: "e/auto",
        name: "Auto Router",
        pricing: { prompt: "-1", completion: "-1" },
        architecture: { input_modalities: ["text", "image"] },
      },
    ],
  };

  it("keeps only image-capable models with an id, free first, then by name", () => {
    expect(parseVisionModels(sample).map((model) => model.id)).toEqual([
      "c/free-vision:free", // free first
      "e/auto", // then by display name: "Auto Router" < "B Paid"
      "b/paid-vision",
    ]);
  });

  it("marks :free variants as free but not the router's -1 sentinel price", () => {
    const models = parseVisionModels(sample);
    expect(models.find((model) => model.id === "c/free-vision:free")?.isFree).toBe(true);
    expect(models.find((model) => model.id === "b/paid-vision")?.isFree).toBe(false);
    expect(models.find((model) => model.id === "e/auto")?.isFree).toBe(false);
  });

  it("rejects a response that is not a catalog", () => {
    expect(() => parseVisionModels({ nope: true })).toThrow(/unexpected shape/);
  });

  it("fetches the catalog without any Authorization header", async () => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(sample));
    });
    const models = await fetchOpenRouterVisionModels({ baseUrl: server.baseUrl });
    expect(models).toHaveLength(3);
    expect(server.requests[0].url).toBe("/models?input_modalities=image");
    expect(server.requests[0].headers.authorization).toBeUndefined();
  });

  it("reports an HTTP failure from the catalog endpoint", async () => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(503);
      res.end("down");
    });
    await expect(fetchOpenRouterVisionModels({ baseUrl: server.baseUrl })).rejects.toThrow(/HTTP 503/);
  });
});
