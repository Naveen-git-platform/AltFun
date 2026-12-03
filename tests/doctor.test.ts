import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRedactor,
  exitCodeFor,
  formatReport,
  runChecks,
  summarize,
  type Check,
  type CheckReport,
} from "../src/main/doctor/framework";
import { parseDoctorArgs } from "../src/main/doctor/options";
import {
  geminiKeyCheck,
  liveChatCheck,
  liveVoiceRoundTripCheck,
  openRouterKeyCheck,
  openRouterModelCheck,
} from "../src/main/doctor/liveChecks";
import { keyPresenceChecks, openRouterCatalogCheck, reachabilityCheck } from "../src/main/doctor/networkChecks";
import { resolveProviderConfig } from "../src/main/providerConfig";
import type { Providers } from "../src/main/providers/types";
import { startFakeServer, type FakeServer } from "./helpers/fakeServer";

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.useRealTimers();
});

const run = async (check: Check) => (await runChecks([check]))[0];
const respondJson = (response: import("node:http").ServerResponse, body: unknown, status = 200) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

describe("runChecks (framework)", () => {
  it("records pass/warn/fail/skip with timing and runs checks in order", async () => {
    const order: string[] = [];
    const make = (id: string, status: "pass" | "warn" | "fail" | "skip"): Check => ({
      id,
      title: id,
      group: "config",
      run: async () => {
        order.push(id);
        return { status, detail: `${id} detail` };
      },
    });
    const reports = await runChecks([make("a", "pass"), make("b", "warn"), make("c", "fail"), make("d", "skip")]);
    expect(order).toEqual(["a", "b", "c", "d"]);
    expect(reports.map((report) => report.status)).toEqual(["pass", "warn", "fail", "skip"]);
    expect(reports.every((report) => report.durationMs >= 0)).toBe(true);
    expect(summarize(reports)).toEqual({ pass: 1, warn: 1, fail: 1, skip: 1 });
  });

  it("turns a thrown error into a FAIL and keeps going (a broken check never stops the doctor)", async () => {
    const reports = await runChecks([
      { id: "boom", title: "boom", group: "desktop", run: async () => { throw new Error("kaboom"); } },
      { id: "after", title: "after", group: "desktop", run: async () => ({ status: "pass", detail: "still ran" }) },
    ]);
    expect(reports[0].status).toBe("fail");
    expect(reports[0].detail).toContain("kaboom");
    expect(reports[1].status).toBe("pass");
  });

  it("turns a hang into a FAIL after the check's timeout", async () => {
    const reports = await runChecks([
      { id: "hang", title: "hang", group: "network", timeoutMs: 50, run: () => new Promise<never>(() => {}) },
    ]);
    expect(reports[0].status).toBe("fail");
    expect(reports[0].detail).toMatch(/timed out/);
  });

  it("warnings alone do not fail the run; any failure does", () => {
    const base = { title: "t", group: "config", detail: "d", durationMs: 1 } as const;
    const reports = (...statuses: CheckReport["status"][]): CheckReport[] =>
      statuses.map((status, index) => ({ ...base, id: String(index), status }));
    expect(exitCodeFor(reports("pass", "warn", "skip"))).toBe(0);
    expect(exitCodeFor(reports("pass", "fail"))).toBe(1);
  });

  it("formats a readable report, showing fixes only for warn/fail", async () => {
    const reports = await runChecks([
      { id: "p", title: "Good thing", group: "config", run: async () => ({ status: "pass", detail: "fine", fix: "hidden" }) },
      { id: "f", title: "Bad thing", group: "config", run: async () => ({ status: "fail", detail: "broken", fix: "do this" }) },
    ]);
    const text = formatReport(reports);
    expect(text).toContain("PASS  Good thing: fine");
    expect(text).toContain("FAIL  Bad thing: broken");
    expect(text).toContain("fix: do this");
    expect(text).not.toContain("hidden");
    expect(text).toContain("1 passed, 0 warnings, 1 failed, 0 skipped");
    expect(text).toContain("RESULT: PROBLEMS FOUND");
  });

  it("redacts secrets from details and fixes, but ignores very short strings", async () => {
    const secret = "sk-super-secret-value";
    const reports = await runChecks(
      [{ id: "leak", title: "leak", group: "live", run: async () => ({ status: "fail", detail: `denied for ${secret}`, fix: `unset ${secret}` }) }],
      { redact: createRedactor([secret, "ab", null, undefined]) },
    );
    expect(reports[0].detail).toBe("denied for [redacted]");
    expect(reports[0].fix).toBe("unset [redacted]");
    expect(createRedactor(["ab"])("ab ab")).toBe("ab ab");
  });
});

describe("parseDoctorArgs", () => {
  it("defaults to a no-key run", () => {
    expect(parseDoctorArgs(["electron", ".", "--doctor"])).toEqual({ live: false, spend: false, json: false });
  });
  it("--spend implies --live; --json is independent", () => {
    expect(parseDoctorArgs(["--doctor", "--live"])).toEqual({ live: true, spend: false, json: false });
    expect(parseDoctorArgs(["--doctor", "--spend", "--json"])).toEqual({ live: true, spend: true, json: true });
  });
});

describe("network + config checks (no key needed)", () => {
  it("reachability passes on ANY HTTP reply, even 404", async () => {
    server = await startFakeServer((_request, response) => { response.writeHead(404); response.end("nope"); });
    const report = await run(reachabilityCheck({ id: "r", title: "r", url: server.baseUrl }));
    expect(report.status).toBe("pass");
    expect(report.detail).toContain("HTTP 404");
  });

  it("reachability fails with a networking hint when nothing is listening", async () => {
    const report = await run(reachabilityCheck({ id: "r", title: "r", url: "http://127.0.0.1:1/" }));
    expect(report.status).toBe("fail");
    expect(report.fix).toMatch(/VPN|firewall|connection/i);
  });

  it("catalog check passes with counts, fails on an empty or invalid catalog", async () => {
    const model = (id: string, free: boolean) => ({
      id,
      name: id,
      pricing: { prompt: free ? "0" : "1", completion: free ? "0" : "1" },
      architecture: { input_modalities: ["text", "image"] },
    });
    server = await startFakeServer((_request, response) => respondJson(response, { data: [model("a:free", true), model("b", false)] }));
    const ok = await run(openRouterCatalogCheck(server.baseUrl));
    expect(ok.status).toBe("pass");
    expect(ok.detail).toMatch(/2 vision-capable models, 1 free/);
    await server.close();

    server = await startFakeServer((_request, response) => respondJson(response, { data: [] }));
    expect((await run(openRouterCatalogCheck(server.baseUrl))).status).toBe("fail");
    await server.close();

    server = await startFakeServer((_request, response) => respondJson(response, { oops: 1 }));
    expect((await run(openRouterCatalogCheck(server.baseUrl))).status).toBe("fail");
  });

  it("missing keys are WARNINGS (expected before setup), present keys pass, and values are never printed", async () => {
    const withoutKeys = await runChecks(keyPresenceChecks(resolveProviderConfig({})));
    expect(withoutKeys.map((report) => report.status)).toEqual(["warn", "warn", "warn"]);
    expect(exitCodeFor(withoutKeys)).toBe(0);

    const withKeys = await runChecks(keyPresenceChecks(resolveProviderConfig({ GEMINI_API_KEY: "SECRETSECRET1", OPENROUTER_API_KEY: "SECRETSECRET2" })));
    expect(withKeys[0].status).toBe("pass");
    expect(withKeys[1].status).toBe("pass");
    expect(JSON.stringify(withKeys)).not.toContain("SECRETSECRET");
  });

  it("an OpenRouter selection with no model chosen asks the user to pick one", async () => {
    const reports = await runChecks(keyPresenceChecks(resolveProviderConfig({ CHAT_PROVIDER: "openrouter", OPENROUTER_API_KEY: "kkkkkkkk" })));
    expect(reports[2].status).toBe("warn");
    expect(reports[2].fix).toMatch(/vision model/);
  });
});

describe("live checks (--live): fake servers stand in for the real APIs", () => {
  it("Gemini: no key -> skip; refused key -> FAIL with the right hint; listed models -> pass", async () => {
    expect((await run(geminiKeyCheck(resolveProviderConfig({})))).status).toBe("skip");

    server = await startFakeServer((_request, response) => respondJson(response, { error: { message: "API key not valid" } }, 400));
    const config = resolveProviderConfig({ GEMINI_API_KEY: "gem-key-123456", GEMINI_CHAT_MODEL: "c", GEMINI_TRANSCRIBE_MODEL: "s", GEMINI_TTS_MODEL: "t" });
    const refused = await run(geminiKeyCheck(config, server.baseUrl));
    expect(refused.status).toBe("fail");
    expect(refused.detail).toContain("API key not valid");
    await server.close();

    server = await startFakeServer((request, response) => {
      expect(request.headers["x-goog-api-key"]).toBe("gem-key-123456");
      respondJson(response, { models: [{ name: "models/c" }, { name: "models/s" }, { name: "models/t" }] });
    });
    const good = await run(geminiKeyCheck(config, server.baseUrl));
    expect(good.status).toBe("pass");
  });

  it("Gemini: key works but a configured model isn't listed -> WARN naming the role and model", async () => {
    server = await startFakeServer((_request, response) => respondJson(response, { models: [{ name: "models/c" }] }));
    const config = resolveProviderConfig({ GEMINI_API_KEY: "gem-key-123456", GEMINI_CHAT_MODEL: "c", GEMINI_TRANSCRIBE_MODEL: "missing-stt", GEMINI_TTS_MODEL: "t" });
    const report = await run(geminiKeyCheck(config, server.baseUrl));
    expect(report.status).toBe("warn");
    expect(report.detail).toContain("speech-to-text=missing-stt");
    expect(report.detail).toContain("text-to-speech=t");
    expect(report.detail).not.toContain("chat=");
  });

  it("OpenRouter: 401 -> FAIL; valid -> pass and never prints the label (it is derived from the key)", async () => {
    const config = resolveProviderConfig({ OPENROUTER_API_KEY: "or-key-123456" });
    server = await startFakeServer((_request, response) => respondJson(response, { error: { message: "User not found." } }, 401));
    expect((await run(openRouterKeyCheck(config, server.baseUrl))).status).toBe("fail");
    await server.close();

    server = await startFakeServer((request, response) => {
      expect(request.url).toBe("/key");
      expect(request.headers.authorization).toBe("Bearer or-key-123456");
      respondJson(response, { data: { label: "sk-or-v1-abc...xyz", is_free_tier: true, limit_remaining: 4.5 } });
    });
    const good = await run(openRouterKeyCheck(config, server.baseUrl));
    expect(good.status).toBe("pass");
    expect(good.detail).toContain("free tier");
    expect(good.detail).not.toContain("sk-or-v1");
  });

  it("OpenRouter model: must be in the vision catalog", async () => {
    const entry = (id: string, images: boolean) => ({
      id,
      name: id,
      pricing: { prompt: "0", completion: "0" },
      architecture: { input_modalities: images ? ["text", "image"] : ["text"] },
    });
    server = await startFakeServer((_request, response) => respondJson(response, { data: [entry("good/vision", true)] }));
    const make = (model: string) => resolveProviderConfig({ CHAT_PROVIDER: "openrouter", OPENROUTER_API_KEY: "or-key-123456", OPENROUTER_MODEL: model });
    expect((await run(openRouterModelCheck(make("good/vision"), server.baseUrl))).status).toBe("pass");
    const bad = await run(openRouterModelCheck(make("text/only"), server.baseUrl));
    expect(bad.status).toBe("fail");
    expect(bad.fix).toMatch(/accept images/);

    expect((await run(openRouterModelCheck(resolveProviderConfig({}), server.baseUrl))).status).toBe("skip");
  });

  const fakeProviders = (overrides: Partial<{ chatReply: string; speech: boolean; heard: string }> = {}): Providers => ({
    chat: {
      id: "gemini",
      modelName: "m",
      isConfigured: () => true,
      streamChat: async () => overrides.chatReply ?? "ok",
    },
    speech: {
      modelName: "tts",
      isConfigured: () => true,
      synthesize: async () => (overrides.speech === false ? null : { audioBytes: new Uint8Array(2048), mimeType: "audio/wav" }),
    },
    transcription: {
      modelName: "stt",
      isConfigured: () => true,
      transcribe: async () => overrides.heard ?? "testing one two three",
    },
  });

  it("--spend chat: a reply passes; an empty stream FAILS with an API-style hint", async () => {
    expect((await run(liveChatCheck(fakeProviders(), () => "JPEG"))).status).toBe("pass");
    const empty = await run(liveChatCheck(fakeProviders({ chatReply: "  " }), () => "JPEG"));
    expect(empty.status).toBe("fail");
    expect(empty.fix).toMatch(/GEMINI_API_STYLE/);
  });

  it("--spend voice round trip: TTS then STT must hear the phrase back", async () => {
    expect((await run(liveVoiceRoundTripCheck(fakeProviders()))).status).toBe("pass");
    expect((await run(liveVoiceRoundTripCheck(fakeProviders({ speech: false })))).status).toBe("fail");
    expect((await run(liveVoiceRoundTripCheck(fakeProviders({ heard: "completely different" })))).status).toBe("warn");
  });

  it("a thrown provider error inside a live check becomes a FAIL, not a crash", async () => {
    const providers = fakeProviders();
    providers.chat.streamChat = async () => {
      throw new Error("HTTP 429 rate limited");
    };
    const report = await run(liveChatCheck(providers, () => "JPEG"));
    expect(report.status).toBe("fail");
    expect(report.detail).toContain("429");
  });
});
