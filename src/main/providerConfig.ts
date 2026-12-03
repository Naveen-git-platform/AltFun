import type { ChatProviderId, GeminiApiStyle, ProviderConfig } from "./providers/types";

/**
 * Pure (Electron-free) resolution of provider settings, so precedence and
 * validation can be unit tested. Precedence for each field:
 *   persisted user choice (panel) > environment/.env > built-in default
 * except API keys, which come only from the environment: they are never
 * written to the settings file.
 */
export interface PersistedProviderChoices {
  chatProvider?: string;
  openRouterModel?: string;
}

// Chosen from live measurements (see BUILD_JOURNAL "Live verification"): fastest of the models that answered.
export const DEFAULT_GEMINI_CHAT_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_GEMINI_TRANSCRIBE_MODEL = "gemini-3.5-transcribe";
export const DEFAULT_GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts";
export const DEFAULT_GEMINI_TTS_VOICE = "Kore";

const CHAT_PROVIDER_IDS: readonly ChatProviderId[] = ["gemini", "openrouter"];
const GEMINI_API_STYLES: readonly GeminiApiStyle[] = ["interactions", "generateContent"];

function nonEmpty(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function oneOf<T extends string>(value: string | null | undefined, allowed: readonly T[], fallback: T): T {
  return allowed.find((candidate) => candidate === value) ?? fallback;
}

export function resolveProviderConfig(
  environment: Record<string, string | undefined>,
  persisted: PersistedProviderChoices = {},
): ProviderConfig {
  return {
    chatProvider: oneOf(persisted.chatProvider ?? nonEmpty(environment.CHAT_PROVIDER), CHAT_PROVIDER_IDS, "gemini"),

    // AI Studio's own tooling uses either name for the same key.
    geminiApiKey: nonEmpty(environment.GEMINI_API_KEY) ?? nonEmpty(environment.GOOGLE_API_KEY),
    geminiApiStyle: oneOf(nonEmpty(environment.GEMINI_API_STYLE), GEMINI_API_STYLES, "interactions"),
    geminiChatModel: nonEmpty(environment.GEMINI_CHAT_MODEL) ?? DEFAULT_GEMINI_CHAT_MODEL,
    geminiTranscribeModel: nonEmpty(environment.GEMINI_TRANSCRIBE_MODEL) ?? DEFAULT_GEMINI_TRANSCRIBE_MODEL,
    geminiTtsModel: nonEmpty(environment.GEMINI_TTS_MODEL) ?? DEFAULT_GEMINI_TTS_MODEL,
    geminiTtsVoice: nonEmpty(environment.GEMINI_TTS_VOICE) ?? DEFAULT_GEMINI_TTS_VOICE,

    openRouterApiKey: nonEmpty(environment.OPENROUTER_API_KEY),
    openRouterModel: persisted.openRouterModel ?? nonEmpty(environment.OPENROUTER_MODEL),
  };
}

/** Input from a renderer window is untrusted: accept only known provider ids... */
export function isChatProviderId(value: unknown): value is ChatProviderId {
  return typeof value === "string" && (CHAT_PROVIDER_IDS as readonly string[]).includes(value);
}

/** ...and model ids that look like OpenRouter ids (vendor/name:variant), nothing else. */
export function isPlausibleModelId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 200 && /^[A-Za-z0-9][\w.\-]*\/[\w.\-:]+$/.test(value);
}
