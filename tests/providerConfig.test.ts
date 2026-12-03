import { describe, expect, it } from "vitest";
import {
  DEFAULT_GEMINI_CHAT_MODEL,
  DEFAULT_GEMINI_TTS_VOICE,
  resolveProviderConfig,
} from "../src/main/providerConfig";
import { parseDotenv } from "../src/main/dotenv";

describe("resolveProviderConfig", () => {
  it("uses safe defaults with an empty environment (no keys, gemini, interactions API)", () => {
    const config = resolveProviderConfig({});
    expect(config.chatProvider).toBe("gemini");
    expect(config.geminiApiKey).toBeNull();
    expect(config.openRouterApiKey).toBeNull();
    expect(config.geminiApiStyle).toBe("interactions");
    expect(config.geminiChatModel).toBe(DEFAULT_GEMINI_CHAT_MODEL);
    expect(config.geminiTtsVoice).toBe(DEFAULT_GEMINI_TTS_VOICE);
    expect(config.openRouterModel).toBeNull();
  });

  it("accepts GOOGLE_API_KEY as an alias, but GEMINI_API_KEY wins", () => {
    expect(resolveProviderConfig({ GOOGLE_API_KEY: "g" }).geminiApiKey).toBe("g");
    expect(resolveProviderConfig({ GOOGLE_API_KEY: "g", GEMINI_API_KEY: "k" }).geminiApiKey).toBe("k");
  });

  it("treats blank values as unset", () => {
    const config = resolveProviderConfig({ GEMINI_API_KEY: "   ", OPENROUTER_API_KEY: "", GEMINI_CHAT_MODEL: " " });
    expect(config.geminiApiKey).toBeNull();
    expect(config.openRouterApiKey).toBeNull();
    expect(config.geminiChatModel).toBe(DEFAULT_GEMINI_CHAT_MODEL);
  });

  it("falls back on invalid enum values instead of propagating them", () => {
    const config = resolveProviderConfig({ CHAT_PROVIDER: "anthropic", GEMINI_API_STYLE: "soap" });
    expect(config.chatProvider).toBe("gemini");
    expect(config.geminiApiStyle).toBe("interactions");
  });

  it("lets the panel's saved choice beat the environment", () => {
    const config = resolveProviderConfig(
      { CHAT_PROVIDER: "gemini", OPENROUTER_MODEL: "env/model" },
      { chatProvider: "openrouter", openRouterModel: "panel/model" },
    );
    expect(config.chatProvider).toBe("openrouter");
    expect(config.openRouterModel).toBe("panel/model");
  });

  it("ignores an invalid saved provider and uses the environment", () => {
    expect(resolveProviderConfig({ CHAT_PROVIDER: "openrouter" }, { chatProvider: "bogus" }).chatProvider).toBe(
      "gemini",
    );
  });

  it("never takes API keys from persisted choices", () => {
    const persistedWithKey = { chatProvider: "gemini", geminiApiKey: "leak" } as never;
    expect(resolveProviderConfig({}, persistedWithKey).geminiApiKey).toBeNull();
  });
});

describe("parseDotenv", () => {
  it("parses KEY=VALUE, quotes, comments and blank lines; keeps '=' inside values", () => {
    const parsed = parseDotenv(`# comment\n\nA=1\nB = "two words"\nC='x'\nD=a=b=c\nnot a line\n=bad\r\nE=5\r\n`);
    expect(parsed).toEqual({ A: "1", B: "two words", C: "x", D: "a=b=c", E: "5" });
  });
});
