import { fetchOpenRouterVisionModels } from "../providers/openrouter/catalog";
import { GEMINI_BASE_URL } from "../providers/gemini/chat";
import { OPENROUTER_BASE_URL } from "../providers/openrouter/chat";
import type { ProviderConfig } from "../providers/types";
import type { Check } from "./framework";

/**
 * Checks that need no API key. They answer: "can this machine even reach the
 * services, and is the key-less part of the system sane?"
 */

/**
 * Any HTTP reply, even 403/404, proves DNS, TLS and routing work. We do not
 * need the *right* answer, only that something answered.
 */
export function reachabilityCheck(options: { id: string; title: string; url: string }): Check {
  return {
    id: options.id,
    title: options.title,
    group: "network",
    timeoutMs: 8000,
    async run() {
      const startedAt = Date.now();
      try {
        const response = await fetch(options.url, { method: "GET", signal: AbortSignal.timeout(7000) });
        await response.body?.cancel();
        return { status: "pass", detail: `reachable (HTTP ${response.status} in ${Date.now() - startedAt} ms)` };
      } catch (error) {
        const reason = error instanceof Error ? (error.cause as Error | undefined)?.message ?? error.message : String(error);
        return {
          status: "fail",
          detail: `cannot reach ${new URL(options.url).host}: ${reason}`,
          fix: "Check your internet connection, VPN/proxy and firewall. Corporate or school networks sometimes block these hosts.",
        };
      }
    },
  };
}

export const geminiReachabilityCheck = (baseUrl: string = GEMINI_BASE_URL): Check =>
  reachabilityCheck({ id: "net-gemini", title: "Reach Google AI Studio", url: baseUrl });

export const openRouterReachabilityCheck = (baseUrl: string = OPENROUTER_BASE_URL): Check =>
  reachabilityCheck({ id: "net-openrouter", title: "Reach OpenRouter", url: baseUrl.replace(/\/api\/v1$/, "") });

/**
 * OpenRouter's catalog is public, so this is a real functional test of the
 * OpenRouter integration (request, parse, vision filter) before any key exists.
 */
export function openRouterCatalogCheck(baseUrl: string = OPENROUTER_BASE_URL): Check {
  return {
    id: "net-openrouter-catalog",
    title: "OpenRouter vision-model catalog (no key needed)",
    group: "network",
    timeoutMs: 15000,
    async run() {
      try {
        const models = await fetchOpenRouterVisionModels({ baseUrl, signal: AbortSignal.timeout(14000) });
        if (models.length === 0) {
          return {
            status: "fail",
            detail: "catalog answered but lists no image-capable models",
            fix: "OpenRouter's response shape may have changed; the catalog parser in providers/openrouter/catalog.ts needs a look.",
          };
        }
        const freeCount = models.filter((model) => model.isFree).length;
        return {
          status: "pass",
          detail: `${models.length} vision-capable models, ${freeCount} free (first: ${models[0].id})`,
        };
      } catch (error) {
        return {
          status: "fail",
          detail: `catalog request failed: ${error instanceof Error ? error.message : String(error)}`,
          fix: "Check connectivity to openrouter.ai.",
        };
      }
    },
  };
}

/**
 * Keys are *expected to be missing* before setup, so absence is a warning, not a
 * failure. Only the key the selected chat provider needs is flagged as a problem
 * once the user asks for live checks.
 */
export function keyPresenceChecks(config: ProviderConfig): Check[] {
  const present = (value: string | null) => (value ? "set" : "not set");
  return [
    {
      id: "cfg-gemini-key",
      title: "GEMINI_API_KEY",
      group: "config",
      async run() {
        return config.geminiApiKey
          ? { status: "pass", detail: "set (value never shown)" }
          : {
              status: "warn",
              detail: "not set yet (voice input/output and Gemini chat stay off until it is)",
              fix: "Create a key at aistudio.google.com and put GEMINI_API_KEY=... in .env",
            };
      },
    },
    {
      id: "cfg-openrouter-key",
      title: "OPENROUTER_API_KEY",
      group: "config",
      async run() {
        return config.openRouterApiKey
          ? { status: "pass", detail: "set (value never shown)" }
          : {
              status: "warn",
              detail: "not set yet (only needed if you chat through OpenRouter)",
              fix: "Create a key at openrouter.ai/keys and put OPENROUTER_API_KEY=... in .env",
            };
      },
    },
    {
      id: "cfg-selection",
      title: "Selected chat provider",
      group: "config",
      async run() {
        const needsModel = config.chatProvider === "openrouter";
        const ready = config.chatProvider === "gemini" ? config.geminiApiKey !== null : config.openRouterApiKey !== null && config.openRouterModel !== null;
        const model = config.chatProvider === "gemini" ? config.geminiChatModel : (config.openRouterModel ?? "(none chosen)");
        if (needsModel && !config.openRouterModel) {
          return {
            status: "warn",
            detail: `openrouter, model ${model}; Gemini key ${present(config.geminiApiKey)}, OpenRouter key ${present(config.openRouterApiKey)}`,
            fix: "Pick an OpenRouter vision model (panel dropdown or OPENROUTER_MODEL). The catalog check above lists valid ones.",
          };
        }
        return {
          status: ready ? "pass" : "warn",
          detail: `${config.chatProvider}, model ${model}${ready ? "" : " (key not set yet)"}`,
        };
      },
    },
  ];
}
