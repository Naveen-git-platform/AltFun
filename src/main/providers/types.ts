/**
 * Provider contracts. The rest of the app (`Companion`) depends only on these
 * interfaces, never on a vendor, so swapping Gemini for OpenRouter (or adding a
 * third provider) touches `registry.ts` and one adapter file, nothing else.
 *
 * This file imports nothing from Electron so provider code is unit-testable
 * under plain Node.
 */

export type ChatProviderId = "gemini" | "openrouter";
export type GeminiApiStyle = "interactions" | "generateContent";

export interface ProviderConfig {
  chatProvider: ChatProviderId;

  geminiApiKey: string | null;
  geminiApiStyle: GeminiApiStyle;
  geminiChatModel: string;
  geminiTranscribeModel: string;
  geminiTtsModel: string;
  geminiTtsVoice: string;

  openRouterApiKey: string | null;
  /** No default: OpenRouter's catalog changes constantly, so the user picks a vision model. */
  openRouterModel: string | null;
}

// ---- errors ---------------------------------------------------------------

/** The provider can't run because configuration is missing or invalid (no key, bad model). */
export class ProviderConfigurationError extends Error {
  override readonly name = "ProviderConfigurationError";
}

/** The provider was reached and said no (HTTP error or in-stream error event). */
export class ProviderRequestError extends Error {
  override readonly name = "ProviderRequestError";
  constructor(message: string, readonly status: number | null = null) {
    super(message);
  }
}

// ---- chat -----------------------------------------------------------------

export interface LabeledScreenshot {
  jpegBase64: string;
  /** Text shown to the model right after the image, e.g. dimensions + which screen. */
  label: string;
}

export interface ChatExchange {
  userText: string;
  assistantText: string;
}

export interface StreamChatRequest {
  images: LabeledScreenshot[];
  systemPrompt: string;
  history: ChatExchange[];
  userPrompt: string;
  signal?: AbortSignal;
  onTextSoFar?: (accumulatedText: string) => void;
}

export interface ChatProvider {
  readonly id: ChatProviderId;
  /** Human-readable model name shown in the panel. */
  readonly modelName: string;
  /** False when the key (or other required config) is missing. */
  isConfigured(): boolean;
  /** Streams a vision chat completion and resolves with the full reply text. */
  streamChat(request: StreamChatRequest): Promise<string>;
}

// ---- speech to text -------------------------------------------------------

export interface TranscriptionProvider {
  readonly modelName: string;
  isConfigured(): boolean;
  /** `wavBytes` is a complete WAV file (PCM16 mono 16 kHz). Returns "" for no speech. */
  transcribe(wavBytes: Uint8Array, signal?: AbortSignal): Promise<string>;
}

// ---- text to speech -------------------------------------------------------

export interface SynthesizedSpeech {
  audioBytes: Uint8Array;
  /** e.g. "audio/wav"; the engine window plays it with a Blob of this type. */
  mimeType: string;
}

export interface SpeechProvider {
  readonly modelName: string;
  isConfigured(): boolean;
  /**
   * Returns null when speech can't be produced (not configured, or the provider
   * failed); the caller then falls back to the Windows system voice.
   */
  synthesize(text: string, signal?: AbortSignal): Promise<SynthesizedSpeech | null>;
}

export interface Providers {
  chat: ChatProvider;
  transcription: TranscriptionProvider;
  speech: SpeechProvider;
}
