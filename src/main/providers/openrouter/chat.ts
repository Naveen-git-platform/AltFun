import { throwForHttpFailure } from "../httpErrors";
import { iterateServerSentEventData } from "../sse";
import { CHAT_TIMEOUT_MS, withTimeout } from "../timeouts";
import {
  ProviderConfigurationError,
  ProviderRequestError,
  type ChatProvider,
  type ProviderConfig,
  type StreamChatRequest,
} from "../types";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const MAX_OUTPUT_TOKENS = 1024;

export interface OpenRouterChatOptions {
  /** Overridden in tests to point at a local fake server. */
  baseUrl?: string;
}

/**
 * OpenRouter chat (OpenAI-compatible). The model is chosen by the user from the
 * public catalog; there is deliberately no default because the catalog changes
 * constantly and a stale default would fail in a confusing way.
 */
export class OpenRouterChatProvider implements ChatProvider {
  readonly id = "openrouter" as const;
  private readonly baseUrl: string;

  constructor(private readonly config: ProviderConfig, options: OpenRouterChatOptions = {}) {
    this.baseUrl = options.baseUrl ?? OPENROUTER_BASE_URL;
  }

  get modelName(): string {
    return this.config.openRouterModel ?? "(choose a model)";
  }

  isConfigured(): boolean {
    return this.config.openRouterApiKey !== null && this.config.openRouterModel !== null;
  }

  async streamChat(request: StreamChatRequest): Promise<string> {
    const { openRouterApiKey: apiKey, openRouterModel: model } = this.config;
    if (!apiKey) {
      throw new ProviderConfigurationError("OpenRouter chat needs OPENROUTER_API_KEY (openrouter.ai/keys).");
    }
    if (!model) {
      throw new ProviderConfigurationError(
        "Choose an OpenRouter vision model (panel dropdown or OPENROUTER_MODEL). Run `npm run doctor` to list them.",
      );
    }

    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
        "x-title": "AltFun",
      },
      body: JSON.stringify(buildChatCompletionsBody(model, request)),
      signal: withTimeout(request.signal, CHAT_TIMEOUT_MS),
    });
    if (!response.ok || !response.body) await throwForHttpFailure("OpenRouter", "chat request", response, [apiKey]);

    let accumulatedText = "";
    for await (const eventData of iterateServerSentEventData(response.body!)) {
      if (eventData === "[DONE]") break;
      let chunk: unknown;
      try {
        chunk = JSON.parse(eventData);
      } catch {
        continue;
      }
      const textDelta = readChatCompletionChunk(chunk);
      if (textDelta) {
        accumulatedText += textDelta;
        request.onTextSoFar?.(accumulatedText);
      }
    }
    return accumulatedText;
  }
}

export function buildChatCompletionsBody(model: string, request: StreamChatRequest) {
  const messages: Array<{ role: "system" | "user" | "assistant"; content: unknown }> = [
    // content parts are only allowed for the user role, so system stays a plain string
    { role: "system", content: request.systemPrompt },
  ];
  for (const exchange of request.history) {
    messages.push({ role: "user", content: exchange.userText });
    messages.push({ role: "assistant", content: exchange.assistantText });
  }

  const currentTurn: unknown[] = [];
  for (const image of request.images) {
    currentTurn.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${image.jpegBase64}` } });
    currentTurn.push({ type: "text", text: image.label });
  }
  currentTurn.push({ type: "text", text: request.userPrompt });
  messages.push({ role: "user", content: currentTurn });

  return { model, stream: true, max_tokens: MAX_OUTPUT_TOKENS, messages };
}

/** One streamed chunk -> its text delta. Mid-stream failures arrive as an `error` chunk. */
export function readChatCompletionChunk(chunk: unknown): string {
  const data = chunk as Record<string, any>;
  if (data?.error) {
    const message = data.error.message ?? JSON.stringify(data.error);
    throw new ProviderRequestError(`OpenRouter stream error: ${message}`, typeof data.error.code === "number" ? data.error.code : null);
  }
  const choice = data?.choices?.[0];
  if (choice?.finish_reason === "error") {
    throw new ProviderRequestError("OpenRouter stream ended with an upstream error.");
  }
  const content = choice?.delta?.content;
  return typeof content === "string" ? content : "";
}
