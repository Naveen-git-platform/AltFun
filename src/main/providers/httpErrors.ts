import { createRedactor } from "../redact";
import { ProviderRequestError } from "./types";

/**
 * Turns a failed provider HTTP response into an error a person can act on.
 * The hint is chosen from the status code because those are the failures users
 * actually hit: wrong key, no credit, wrong model, rate limit.
 */
export type ProviderName = "Gemini" | "OpenRouter";

const KEY_VARIABLE: Record<ProviderName, string> = {
  Gemini: "GEMINI_API_KEY",
  OpenRouter: "OPENROUTER_API_KEY",
};

function hintFor(provider: ProviderName, status: number): string {
  switch (status) {
    case 400:
      return "The request was rejected: check the model ID and that it accepts this input (images/audio).";
    case 401:
    case 403:
      return `The key was refused: check ${KEY_VARIABLE[provider]}.`;
    case 402:
      return "Out of credits on this account.";
    case 404:
      return provider === "Gemini"
        ? "Not found: the model ID or API style isn't available to this key. Check GEMINI_CHAT_MODEL / GEMINI_API_STYLE."
        : "Not found: check the OpenRouter model ID.";
    case 429:
      return provider === "OpenRouter"
        ? "Rate limited (free models allow about 20 requests/minute and a daily cap). Wait, or pick another model."
        : "Rate limited or quota exceeded. Wait a moment, or check your AI Studio quota.";
    default:
      return status >= 500 ? "The provider had a server error; try again." : "";
  }
}

/** Pulls `error.message` out of a JSON error body, else a trimmed snippet of the raw text. */
export function extractErrorMessage(bodyText: string): string {
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === "string") return parsed.error;
    if (parsed.error?.message) return parsed.error.message;
    if (parsed.message) return parsed.message;
  } catch {
    // not JSON; fall through
  }
  return bodyText.trim().slice(0, 300);
}

export async function throwForHttpFailure(
  provider: ProviderName,
  what: string,
  response: Response,
  /** Secrets to scrub: a server can echo the key (or part of the request) back in its error body. */
  secrets: Array<string | null> = [],
): Promise<never> {
  const redact = createRedactor(secrets);
  const bodyText = await response.text().catch(() => "");
  const detail = redact(extractErrorMessage(bodyText));
  const hint = hintFor(provider, response.status);
  throw new ProviderRequestError(
    `${provider} ${what} failed (HTTP ${response.status})${detail ? `: ${detail}` : ""}${hint ? ` ${hint}` : ""}`,
    response.status,
  );
}
