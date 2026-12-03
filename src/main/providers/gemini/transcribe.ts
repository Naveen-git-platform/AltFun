import { throwForHttpFailure } from "../httpErrors";
import {
  ProviderConfigurationError,
  ProviderRequestError,
  type ProviderConfig,
  type TranscriptionProvider,
} from "../types";
import { TRANSCRIBE_TIMEOUT_MS, withTimeout } from "../timeouts";
import { bytesToBase64 } from "./audio";
import { GEMINI_BASE_URL } from "./chat";

/** Inline request cap is 20 MB total; base64 inflates by 4/3, so stay safely below. */
const MAX_INLINE_AUDIO_BYTES = 14 * 1024 * 1024;

const TRANSCRIBE_PROMPT =
  "Transcribe the speech in this audio exactly as spoken. Output only the words spoken, with normal punctuation, " +
  "and nothing else. If there is no intelligible speech, output nothing at all.";

type Json = Record<string, any>;

/**
 * Models sometimes describe silence instead of returning nothing ("[silence]",
 * "(no speech)"). Treating that as a real question would send junk to the chat
 * model, so it is normalised to an empty transcript.
 */
const NON_SPEECH_WORDS = "no (?:intelligible )?(?:speech|audio)|silence|silent|inaudible|unintelligible";
/** "[silence]", "(No intelligible speech detected)": a bracketed note that mentions a non-speech word. */
const BRACKETED_NON_SPEECH = new RegExp(`^[\\s"'\`]*[\\[(][^\\])]*\\b(?:${NON_SPEECH_WORDS})\\b[^\\])]*[\\])][\\s."'\`]*$`, "i");
/** The same words with no brackets, but only when they are the *entire* reply. */
const BARE_NON_SPEECH = new RegExp(`^[\\s"'\`]*(?:${NON_SPEECH_WORDS})(?: detected)?[\\s."'\`]*$`, "i");

export function cleanTranscript(rawText: string): string {
  let text = rawText.trim();
  if (BRACKETED_NON_SPEECH.test(text) || BARE_NON_SPEECH.test(text)) return "";
  // Strip one layer of wrapping quotes the model sometimes adds.
  const wrapped = /^(["'`])([\s\S]*)\1$/.exec(text);
  if (wrapped) text = wrapped[2].trim();
  return text;
}

/** Interactions API (non-streaming): text lives in `steps[].content[]` of `model_output` steps. */
export function readInteractionText(response: Json): string {
  if (typeof response.output_text === "string") return response.output_text;
  const pieces: string[] = [];
  for (const step of (response.steps as Json[] | undefined) ?? []) {
    if (step?.type !== "model_output") continue;
    for (const block of (step.content as Json[] | undefined) ?? []) {
      if (block?.type === "text" && typeof block.text === "string") pieces.push(block.text);
    }
  }
  return pieces.join("");
}

/** generateContent: text lives in `candidates[0].content.parts[]`. */
export function readGenerateContentText(response: Json): string {
  if (response?.promptFeedback?.blockReason) {
    throw new ProviderRequestError(`Gemini blocked the audio (${response.promptFeedback.blockReason}).`);
  }
  const parts: Json[] = response?.candidates?.[0]?.content?.parts ?? [];
  return parts.map((part) => (typeof part.text === "string" ? part.text : "")).join("");
}

export class GeminiTranscriptionProvider implements TranscriptionProvider {
  private readonly baseUrl: string;

  constructor(private readonly config: ProviderConfig, options: { baseUrl?: string } = {}) {
    this.baseUrl = options.baseUrl ?? GEMINI_BASE_URL;
  }

  get modelName(): string {
    return this.config.geminiTranscribeModel;
  }

  isConfigured(): boolean {
    return this.config.geminiApiKey !== null;
  }

  async transcribe(wavBytes: Uint8Array, signal?: AbortSignal): Promise<string> {
    const apiKey = this.config.geminiApiKey;
    if (!apiKey) {
      throw new ProviderConfigurationError("Voice input needs GEMINI_API_KEY (get one at aistudio.google.com).");
    }
    if (wavBytes.length > MAX_INLINE_AUDIO_BYTES) {
      throw new ProviderRequestError("The recording is too large to send inline; record a shorter clip.");
    }

    const audioBase64 = bytesToBase64(wavBytes);
    const useInteractions = this.config.geminiApiStyle === "interactions";
    const model = this.config.geminiTranscribeModel;

    const url = useInteractions
      ? `${this.baseUrl}/v1beta/interactions`
      : `${this.baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const body = useInteractions
      ? {
          model,
          input: [
            { type: "text", text: TRANSCRIBE_PROMPT },
            { type: "audio", data: audioBase64, mime_type: "audio/wav" },
          ],
        }
      : {
          contents: [
            { role: "user", parts: [{ text: TRANSCRIBE_PROMPT }, { inlineData: { mimeType: "audio/wav", data: audioBase64 } }] },
          ],
        };

    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      signal: withTimeout(signal, TRANSCRIBE_TIMEOUT_MS),
    });
    if (!response.ok) await throwForHttpFailure("Gemini", "transcription request", response, [apiKey]);

    const json = (await response.json()) as Json;
    if (json?.error) {
      throw new ProviderRequestError(`Gemini transcription error: ${json.error.message ?? JSON.stringify(json.error)}`);
    }
    return cleanTranscript(useInteractions ? readInteractionText(json) : readGenerateContentText(json));
  }
}
