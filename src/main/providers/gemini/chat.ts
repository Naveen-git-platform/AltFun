import { throwForHttpFailure } from "../httpErrors";
import { iterateServerSentEventData } from "../sse";
import { CHAT_TIMEOUT_MS, withTimeout } from "../timeouts";
import {
  ProviderConfigurationError,
  ProviderRequestError,
  type ChatExchange,
  type ChatProvider,
  type ProviderConfig,
  type StreamChatRequest,
} from "../types";

export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
const MAX_OUTPUT_TOKENS = 1024;

export interface GeminiChatOptions {
  /** Overridden in tests to point at a local fake server. */
  baseUrl?: string;
}

/**
 * Gemini vision chat over Google AI Studio.
 *
 * Two wire formats, because Google's docs have moved to a new "Interactions"
 * API while the long-standing `generateContent` API may still be what a given
 * key accepts; `GEMINI_API_STYLE` picks one (default: interactions).
 *
 * The API key is sent in the `x-goog-api-key` header, never in the URL, so it
 * can't leak into logs, error messages or proxies.
 */
export class GeminiChatProvider implements ChatProvider {
  readonly id = "gemini" as const;
  private readonly baseUrl: string;

  constructor(private readonly config: ProviderConfig, options: GeminiChatOptions = {}) {
    this.baseUrl = options.baseUrl ?? GEMINI_BASE_URL;
  }

  get modelName(): string {
    return this.config.geminiChatModel;
  }

  isConfigured(): boolean {
    return this.config.geminiApiKey !== null;
  }

  async streamChat(request: StreamChatRequest): Promise<string> {
    const apiKey = this.config.geminiApiKey;
    if (!apiKey) {
      throw new ProviderConfigurationError("Gemini chat needs GEMINI_API_KEY (get one at aistudio.google.com).");
    }

    const useInteractions = this.config.geminiApiStyle === "interactions";
    const url = useInteractions
      ? `${this.baseUrl}/v1beta/interactions`
      : `${this.baseUrl}/v1beta/models/${encodeURIComponent(this.config.geminiChatModel)}:streamGenerateContent?alt=sse`;
    const body = useInteractions
      ? buildInteractionsBody(this.config.geminiChatModel, request)
      : buildGenerateContentBody(request);

    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      signal: withTimeout(request.signal, CHAT_TIMEOUT_MS),
    });
    if (!response.ok || !response.body) await throwForHttpFailure("Gemini", "chat request", response, [apiKey]);

    let accumulatedText = "";
    for await (const eventData of iterateServerSentEventData(response.body!)) {
      if (eventData === "[DONE]") break;
      let event: unknown;
      try {
        event = JSON.parse(eventData);
      } catch {
        continue; // keep-alive or partial garbage; the stream is line-delimited so skip it
      }
      const textDelta = useInteractions ? readInteractionsEvent(event) : readGenerateContentChunk(event);
      if (textDelta) {
        accumulatedText += textDelta;
        request.onTextSoFar?.(accumulatedText);
      }
    }
    return accumulatedText;
  }
}

// ---- request bodies ---------------------------------------------------------

/** History is folded into text: the Interactions API has no documented role-tagged history we can rely on. */
export function historyAsText(history: ChatExchange[]): string | null {
  if (history.length === 0) return null;
  const lines = history.map((exchange) => `user: ${exchange.userText}\nassistant: ${exchange.assistantText}`);
  return `earlier in this conversation (for context only):\n${lines.join("\n")}`;
}

export function buildInteractionsBody(model: string, request: StreamChatRequest) {
  const input: Array<Record<string, unknown>> = [];
  for (const image of request.images) {
    input.push({ type: "image", data: image.jpegBase64, mime_type: "image/jpeg" });
    input.push({ type: "text", text: image.label });
  }
  const history = historyAsText(request.history);
  if (history) input.push({ type: "text", text: history });
  input.push({ type: "text", text: request.userPrompt });

  return { model, system_instruction: request.systemPrompt, input, stream: true };
}

export function buildGenerateContentBody(request: StreamChatRequest) {
  const contents: Array<{ role: "user" | "model"; parts: unknown[] }> = [];
  for (const exchange of request.history) {
    contents.push({ role: "user", parts: [{ text: exchange.userText }] });
    contents.push({ role: "model", parts: [{ text: exchange.assistantText }] });
  }
  const currentParts: unknown[] = [];
  for (const image of request.images) {
    currentParts.push({ inlineData: { mimeType: "image/jpeg", data: image.jpegBase64 } });
    currentParts.push({ text: image.label });
  }
  currentParts.push({ text: request.userPrompt });
  contents.push({ role: "user", parts: currentParts });

  return {
    systemInstruction: { parts: [{ text: request.systemPrompt }] },
    contents,
    generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS },
  };
}

// ---- stream readers (return the text carried by one event, or throw) ---------

type Json = Record<string, any>;

/** Interactions API: text arrives as `step.delta` events with `delta.type === "text"`. */
export function readInteractionsEvent(event: unknown): string {
  const data = event as Json;
  if (data?.event_type === "error" || data?.error) {
    throw new ProviderRequestError(`Gemini stream error: ${data.error?.message ?? JSON.stringify(data.error ?? data)}`);
  }
  if (data?.event_type === "interaction.completed") {
    const status = data.interaction?.status;
    if (status && status !== "completed") {
      throw new ProviderRequestError(`Gemini interaction ended with status "${status}".`);
    }
    return "";
  }
  if (data?.delta?.type === "text" && typeof data.delta.text === "string") return data.delta.text;
  return ""; // status updates, thought summaries, step boundaries, usage
}

/** generateContent: text is in `candidates[0].content.parts[*].text`; blocks surface as feedback/finishReason. */
export function readGenerateContentChunk(event: unknown): string {
  const data = event as Json;
  if (data?.error) {
    throw new ProviderRequestError(`Gemini stream error: ${data.error.message ?? JSON.stringify(data.error)}`);
  }
  if (data?.promptFeedback?.blockReason) {
    throw new ProviderRequestError(`Gemini blocked the prompt (${data.promptFeedback.blockReason}).`);
  }
  const candidate = data?.candidates?.[0];
  const parts: Json[] = candidate?.content?.parts ?? [];
  const text = parts.map((part) => (typeof part.text === "string" ? part.text : "")).join("");
  const finishReason: string | undefined = candidate?.finishReason;
  if (!text && finishReason && !["STOP", "MAX_TOKENS"].includes(finishReason)) {
    throw new ProviderRequestError(`Gemini stopped without an answer (${finishReason}).`);
  }
  return text;
}
