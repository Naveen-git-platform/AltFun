/**
 * Asks the provider whether an API key is accepted, using the cheapest authenticated request each one
 * offers (list one model / describe the key). Nothing is generated, so it costs no quota worth counting.
 * The key travels only in a request header (never in the URL), and no message returned from here contains it.
 */
export type KeyProvider = "gemini" | "openrouter";

export interface KeyTestOutcome {
  /** The provider accepted the key (or accepted it and is merely rate limiting). */
  accepted: boolean;
  /** The provider said the key is wrong: it should not be kept. */
  rejected: boolean;
  message: string;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number }>;

const ENDPOINTS: Record<KeyProvider, { label: string; url: string; headers: (key: string) => Record<string, string> }> = {
  gemini: {
    label: "Google AI Studio",
    url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
    headers: (key) => ({ "x-goog-api-key": key }),
  },
  openrouter: {
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1/auth/key",
    headers: (key) => ({ Authorization: `Bearer ${key}` }),
  },
};

export async function verifyApiKey(
  provider: KeyProvider,
  key: string,
  fetchFn: FetchLike = fetch as unknown as FetchLike,
  timeoutMs = 8000,
): Promise<KeyTestOutcome> {
  const endpoint = ENDPOINTS[provider];
  try {
    const response = await fetchFn(endpoint.url, {
      method: "GET",
      headers: endpoint.headers(key),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const { status } = response;
    if (status >= 200 && status < 300) return { accepted: true, rejected: false, message: `${endpoint.label} accepted the key.` };
    if (status === 429) {
      return { accepted: true, rejected: false, message: `${endpoint.label} accepted the key but is limiting requests right now (quota). Try again later.` };
    }
    if (status === 400 || status === 401 || status === 403) {
      return { accepted: false, rejected: true, message: `${endpoint.label} did not accept this key (HTTP ${status}). Check that you copied all of it.` };
    }
    return { accepted: false, rejected: false, message: `Could not confirm the key: ${endpoint.label} answered HTTP ${status}. It was kept; try again later.` };
  } catch {
    return { accepted: false, rejected: false, message: `Could not reach ${endpoint.label} to check the key (offline?). It was kept; try again when you are online.` };
  }
}
