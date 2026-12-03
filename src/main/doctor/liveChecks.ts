import { extractErrorMessage } from "../providers/httpErrors";
import { GEMINI_BASE_URL } from "../providers/gemini/chat";
import { fetchOpenRouterVisionModels } from "../providers/openrouter/catalog";
import { OPENROUTER_BASE_URL } from "../providers/openrouter/chat";
import type { Providers, ProviderConfig } from "../providers/types";
import type { Check, CheckResult } from "./framework";

/**
 * Checks that need a real API key.
 *
 * Two tiers, because they differ in cost:
 *  - `--live`           validate keys with read-only endpoints (no tokens billed).
 *  - `--live --spend`   make one tiny real call per capability (a few tokens).
 */

type Json = Record<string, any>;

const httpFailure = async (what: string, response: Response, keyVariable: string): Promise<CheckResult> => {
  const detail = extractErrorMessage(await response.text().catch(() => ""));
  const authProblem = response.status === 401 || response.status === 403;
  return {
    status: "fail",
    detail: `${what} -> HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
    fix: authProblem ? `The key was refused. Re-check ${keyVariable} (no spaces/quotes, correct account).` : undefined,
  };
};

/** Gemini: list models with the key. Proves the key works and shows which of our model IDs exist. */
export function geminiKeyCheck(config: ProviderConfig, baseUrl: string = GEMINI_BASE_URL): Check {
  return {
    id: "live-gemini-key",
    title: "Gemini key + model availability",
    group: "live",
    timeoutMs: 15000,
    async run() {
      if (!config.geminiApiKey) return { status: "skip", detail: "no GEMINI_API_KEY set" };
      const response = await fetch(`${baseUrl}/v1beta/models?pageSize=1000`, {
        headers: { "x-goog-api-key": config.geminiApiKey },
        signal: AbortSignal.timeout(14000),
      });
      if (!response.ok) return httpFailure("list models", response, "GEMINI_API_KEY");

      const body = (await response.json()) as Json;
      const available = new Set<string>(((body.models as Json[] | undefined) ?? []).map((model) => String(model.name).replace(/^models\//, "")));

      const wanted: Array<[string, string]> = [
        ["chat", config.geminiChatModel],
        ["speech-to-text", config.geminiTranscribeModel],
        ["text-to-speech", config.geminiTtsModel],
      ];
      const missing = wanted.filter(([, id]) => !available.has(id));
      if (available.size === 0) {
        return { status: "warn", detail: "key accepted, but the model list was empty or in an unexpected shape", fix: "Run with --spend to test the models directly." };
      }
      if (missing.length > 0) {
        return {
          status: "warn",
          detail: `key accepted (${available.size} models listed). Not in the list: ${missing.map(([role, id]) => `${role}=${id}`).join(", ")}`,
          fix: "A model may still work even if unlisted. Confirm with --spend, or set GEMINI_CHAT_MODEL / GEMINI_TRANSCRIBE_MODEL / GEMINI_TTS_MODEL to a listed ID.",
        };
      }
      return { status: "pass", detail: `key accepted; chat, speech-to-text and text-to-speech models are all listed (${available.size} models)` };
    },
  };
}

/** OpenRouter: GET /key reports the key's own metadata and costs nothing. */
export function openRouterKeyCheck(config: ProviderConfig, baseUrl: string = OPENROUTER_BASE_URL): Check {
  return {
    id: "live-openrouter-key",
    title: "OpenRouter key",
    group: "live",
    timeoutMs: 15000,
    async run() {
      if (!config.openRouterApiKey) return { status: "skip", detail: "no OPENROUTER_API_KEY set" };
      const response = await fetch(`${baseUrl}/key`, {
        headers: { authorization: `Bearer ${config.openRouterApiKey}` },
        signal: AbortSignal.timeout(14000),
      });
      if (!response.ok) return httpFailure("key check", response, "OPENROUTER_API_KEY");

      const data = ((await response.json()) as Json).data ?? {};
      // Deliberately not printing `label`: OpenRouter derives it from the key itself.
      const parts = [
        data.is_free_tier === true ? "free tier" : data.is_free_tier === false ? "paid" : null,
        data.limit_remaining != null ? `credit left ${data.limit_remaining}` : null,
      ].filter(Boolean);
      return { status: "pass", detail: `key accepted${parts.length ? ` (${parts.join(", ")})` : ""}` };
    },
  };
}

/** If chat goes through OpenRouter, the chosen model must exist and accept images. */
export function openRouterModelCheck(config: ProviderConfig, baseUrl: string = OPENROUTER_BASE_URL): Check {
  return {
    id: "live-openrouter-model",
    title: "OpenRouter chosen model supports images",
    group: "live",
    timeoutMs: 15000,
    async run() {
      if (config.chatProvider !== "openrouter") return { status: "skip", detail: "OpenRouter is not the selected chat provider" };
      if (!config.openRouterModel) {
        // Setup isn't finished, which is a to-do (warn), not a broken tool (fail).
        return { status: "warn", detail: "no model chosen yet", fix: "Pick one in the panel or set OPENROUTER_MODEL." };
      }
      const models = await fetchOpenRouterVisionModels({ baseUrl, signal: AbortSignal.timeout(14000) });
      return models.some((model) => model.id === config.openRouterModel)
        ? { status: "pass", detail: `${config.openRouterModel} is listed and accepts images` }
        : {
            status: "fail",
            detail: `${config.openRouterModel} is not a vision-capable model in the catalog`,
            fix: "AltFun sends a screenshot with every question, so the model must accept images. Choose one from the catalog list.",
          };
    },
  };
}

// ---- --spend: one tiny real call per capability ------------------------------

const PROBE_SPEECH = "testing one two three";

/** One real streamed chat call with a tiny image. Costs a handful of tokens. */
export function liveChatCheck(providers: Providers, makeTinyJpegBase64: () => string): Check {
  return {
    id: "spend-chat",
    title: `Real chat call (${providers.chat.id} / ${providers.chat.modelName})`,
    group: "live",
    timeoutMs: 45000,
    async run() {
      if (!providers.chat.isConfigured()) return { status: "skip", detail: "chat provider is not configured" };
      const reply = await providers.chat.streamChat({
        images: [{ jpegBase64: makeTinyJpegBase64(), label: "test image (image dimensions: 64x64 pixels)" }],
        systemPrompt: "You are a connectivity probe. Reply with exactly one short word.",
        history: [],
        userPrompt: "Say ok.",
        signal: AbortSignal.timeout(40000),
      });
      return reply.trim()
        ? { status: "pass", detail: `streamed a reply (${reply.trim().length} chars)` }
        : { status: "fail", detail: "the call succeeded but the stream carried no text", fix: "The streaming event shape may differ from what the adapter expects; try GEMINI_API_STYLE=generateContent." };
    },
  };
}

/** Speak a phrase with TTS, then transcribe that audio: proves both voice models, end to end. */
export function liveVoiceRoundTripCheck(providers: Providers): Check {
  return {
    id: "spend-voice",
    title: `Real voice round trip (${providers.speech.modelName} -> ${providers.transcription.modelName})`,
    group: "live",
    timeoutMs: 60000,
    async run() {
      if (!providers.speech.isConfigured() || !providers.transcription.isConfigured()) {
        return { status: "skip", detail: "needs GEMINI_API_KEY" };
      }
      const speech = await providers.speech.synthesize(PROBE_SPEECH, AbortSignal.timeout(30000));
      if (!speech) {
        return { status: "fail", detail: "text-to-speech returned no audio (the app would fall back to the Windows voice)", fix: "Check GEMINI_TTS_MODEL / GEMINI_API_STYLE; see the warning printed above." };
      }
      const heard = await providers.transcription.transcribe(speech.audioBytes, AbortSignal.timeout(30000));
      // Whole words only, and at least two: "someone" or "phone" contain "one" and must not count as a match.
      // Transcribers often write numbers as digits ("Testing 1 2 3."), so count 1/2/3 as one/two/three.
      const spokenForm = heard.toLowerCase().replace(/\b[123]\b/g, (digit) => ({ "1": "one", "2": "two", "3": "three" })[digit] as string);
      const matchedWords = new Set(spokenForm.match(/\b(testing|one|two|three)\b/g) ?? []);
      return matchedWords.size >= 2
        ? { status: "pass", detail: `spoke ${(speech.audioBytes.length / 1024).toFixed(0)} KiB of audio and heard back: "${heard.slice(0, 60)}"` }
        : { status: "warn", detail: `audio was produced but transcription returned "${heard.slice(0, 60)}"`, fix: "Both calls worked, but the text didn't match; check GEMINI_TRANSCRIBE_MODEL." };
    },
  };
}
