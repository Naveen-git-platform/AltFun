import { extractErrorMessage } from "../httpErrors";
import { createRedactor } from "../../redact";
import { SPEECH_TIMEOUT_MS, withTimeout } from "../timeouts";
import type { ProviderConfig, SpeechProvider, SynthesizedSpeech } from "../types";
import { base64ToBytes, ensurePlayableWav } from "./audio";
import { GEMINI_BASE_URL } from "./chat";

type Json = Record<string, any>;

/** Interactions API: audio lives in `steps[].content[]` blocks of type "audio". */
export function readInteractionAudio(response: Json): { base64: string; mimeType?: string } | null {
  for (const step of (response.steps as Json[] | undefined) ?? []) {
    if (step?.type !== "model_output") continue;
    for (const block of (step.content as Json[] | undefined) ?? []) {
      if (block?.type === "audio" && typeof block.data === "string") {
        return { base64: block.data, mimeType: block.mime_type };
      }
    }
  }
  return null;
}

/** generateContent: audio is an `inlineData` part of the first candidate. */
export function readGenerateContentAudio(response: Json): { base64: string; mimeType?: string } | null {
  const parts: Json[] = response?.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    const inline = part?.inlineData ?? part?.inline_data;
    if (inline && typeof inline.data === "string") return { base64: inline.data, mimeType: inline.mimeType ?? inline.mime_type };
  }
  return null;
}

/**
 * Gemini text-to-speech. Failure is never fatal to the app: `synthesize`
 * returns null (and logs a short reason with no secrets), and the caller speaks
 * with the Windows system voice instead. Only an abort is re-thrown.
 */
export class GeminiSpeechProvider implements SpeechProvider {
  private readonly baseUrl: string;

  constructor(private readonly config: ProviderConfig, options: { baseUrl?: string } = {}) {
    this.baseUrl = options.baseUrl ?? GEMINI_BASE_URL;
  }

  get modelName(): string {
    return this.config.geminiTtsModel;
  }

  isConfigured(): boolean {
    return this.config.geminiApiKey !== null;
  }

  async synthesize(text: string, signal?: AbortSignal): Promise<SynthesizedSpeech | null> {
    const apiKey = this.config.geminiApiKey;
    if (!apiKey) return null;

    const useInteractions = this.config.geminiApiStyle === "interactions";
    const model = this.config.geminiTtsModel;
    const voice = this.config.geminiTtsVoice;

    const url = useInteractions
      ? `${this.baseUrl}/v1beta/interactions`
      : `${this.baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const body = useInteractions
      ? {
          model,
          input: [{ type: "user_input", content: [{ type: "text", text }] }],
          response_format: { type: "audio" },
          generation_config: { speech_config: [{ voice }] },
        }
      : {
          contents: [{ parts: [{ text }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
          },
        };

    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
        signal: withTimeout(signal, SPEECH_TIMEOUT_MS),
      });
      if (!response.ok) {
        const detail = createRedactor([apiKey])(extractErrorMessage(await response.text().catch(() => "")));
        console.warn(`[tts] Gemini returned HTTP ${response.status}${detail ? `: ${detail}` : ""}; using system voice`);
        return null;
      }

      const json = (await response.json()) as Json;
      const audio = useInteractions ? readInteractionAudio(json) : readGenerateContentAudio(json);
      if (!audio) {
        console.warn("[tts] Gemini reply contained no audio; using system voice");
        return null;
      }
      return ensurePlayableWav(base64ToBytes(audio.base64), audio.mimeType);
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn(`[tts] Gemini request failed (${error instanceof Error ? error.message : "unknown"}); using system voice`);
      return null;
    }
  }
}
