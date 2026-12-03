import { OPENROUTER_BASE_URL } from "./chat";
import { ProviderRequestError } from "../types";

export interface OpenRouterModelInfo {
  id: string;
  name: string;
  /** True for ":free" variants (price 0). They are rate limited. */
  isFree: boolean;
  contextLength: number | null;
}

/**
 * The public OpenRouter model catalog (no API key needed), filtered to models
 * that accept images, since AltFun always sends a screenshot.
 *
 * Sorted free-first, then by name, so the first entries are the cheapest to try.
 */
export function parseVisionModels(responseBody: unknown): OpenRouterModelInfo[] {
  const rawModels = (responseBody as { data?: unknown })?.data;
  if (!Array.isArray(rawModels)) {
    throw new ProviderRequestError("OpenRouter model catalog had an unexpected shape (no `data` array).");
  }

  const models: OpenRouterModelInfo[] = [];
  for (const raw of rawModels as Array<Record<string, any>>) {
    if (typeof raw?.id !== "string") continue;
    const inputModalities: unknown = raw.architecture?.input_modalities;
    if (!Array.isArray(inputModalities) || !inputModalities.includes("image")) continue;

    const promptPrice = Number(raw.pricing?.prompt);
    const completionPrice = Number(raw.pricing?.completion);
    models.push({
      id: raw.id,
      name: typeof raw.name === "string" ? raw.name : raw.id,
      isFree: raw.id.endsWith(":free") || (promptPrice === 0 && completionPrice === 0),
      contextLength: typeof raw.context_length === "number" ? raw.context_length : null,
    });
  }

  return models.sort((a, b) => Number(b.isFree) - Number(a.isFree) || a.name.localeCompare(b.name));
}

export async function fetchOpenRouterVisionModels(
  options: { baseUrl?: string; signal?: AbortSignal } = {},
): Promise<OpenRouterModelInfo[]> {
  const response = await fetch(`${options.baseUrl ?? OPENROUTER_BASE_URL}/models?input_modalities=image`, {
    signal: options.signal,
  });
  if (!response.ok) {
    throw new ProviderRequestError(`OpenRouter model catalog request failed (HTTP ${response.status}).`, response.status);
  }
  return parseVisionModels(await response.json());
}
