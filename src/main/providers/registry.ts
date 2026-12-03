import { GeminiChatProvider } from "./gemini/chat";
import { GeminiSpeechProvider } from "./gemini/speech";
import { GeminiTranscriptionProvider } from "./gemini/transcribe";
import { OpenRouterChatProvider } from "./openrouter/chat";
import type { ChatProvider, ProviderConfig, Providers } from "./types";

/**
 * The single place that knows which concrete adapter implements each role.
 *
 * Chat is switchable (Gemini or OpenRouter). Speech-to-text and text-to-speech
 * are Gemini-only: OpenRouter offers no equivalent we rely on, and keeping the
 * voice path on one vendor means one key covers a complete voice loop.
 */
export function createProviders(config: ProviderConfig): Providers {
  return {
    chat: createChatProvider(config),
    transcription: new GeminiTranscriptionProvider(config),
    speech: new GeminiSpeechProvider(config),
  };
}

export function createChatProvider(config: ProviderConfig): ChatProvider {
  return config.chatProvider === "openrouter" ? new OpenRouterChatProvider(config) : new GeminiChatProvider(config);
}
