import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { parseDotenv } from "./dotenv";
import type { HotkeyId } from "../shared/ipc";
import { DEFAULT_HOTKEYS } from "./keys/hotkeyRules";
import type { StoredKeys } from "./keys/keyStore";
import { resolveProviderConfig } from "./providerConfig";
import type { ProviderConfig } from "./providers/types";

/**
 * Runtime configuration. API keys live ONLY in the main process: renderer
 * windows never see them. Keys come from the environment; the panel's choices
 * (provider, model, buddy visibility) are the only things persisted to disk.
 */
export interface AppConfig extends ProviderConfig {
  /** Fallback system-wide toggle shortcut; only registered when hold-to-talk keys cannot be read. */
  hotkey: string;
  /** Keys to hold to talk, e.g. "Alt" or "Ctrl+Alt". Release sends; a double-tap toggles hands-free. */
  holdKeys: string;
  /** Resolved label of the hold keys once the keyboard reader started; null if it is unavailable. */
  holdKeysLabel: string | null;
  /** Keys held to circle something with the cursor and ask about it, e.g. "Alt+Space". */
  askKeys: string;
  /** Shortcut that pauses and resumes AltFun; empty when none is set. */
  pauseKeys: string;
  /** Resolved label of the ask keys once the keyboard reader started; null if it is unavailable. */
  askKeysLabel: string | null;
  alwaysShowBuddy: boolean;
  /** Pause: AltFun ignores input and hides the buddy. Remembered across restarts. */
  paused: boolean;
}

const DEFAULT_HOTKEY = "Control+Alt+W";
/**
 * Laptop "Fn" keys are handled by the keyboard firmware and almost never reach Windows, so
 * "Fn+Alt" arrives as plain Alt. Hold-to-talk therefore watches Alt alone (and only a clean,
 * held Alt: Alt+Tab, Alt+F4 and menu use are ignored). Run `npm run keyprobe` to see what your
 * keyboard really sends, and set ALTFUN_HOLD_KEYS if Fn+Alt shows up as something else.
 */

interface PersistedSettings {
  /** Shortcuts chosen in the panel; an empty string means the feature's shortcut is switched off. */
  hotkeys?: Partial<Record<HotkeyId, string>>;
  alwaysShowBuddy?: boolean;
  paused?: boolean;
  chatProvider?: string;
  openRouterModel?: string;
}

function readDotenvIfPresent(filePath: string): Record<string, string> {
  try {
    return parseDotenv(fs.readFileSync(filePath, "utf8"));
  } catch {
    return {};
  }
}

function settingsFilePath(): string {
  return path.join(app.getPath("userData"), "settings.json");
}

function readPersistedSettings(): PersistedSettings {
  try {
    return JSON.parse(fs.readFileSync(settingsFilePath(), "utf8")) as PersistedSettings;
  } catch {
    return {};
  }
}

/** Best effort: a read-only disk must not break the running app (the choice just won't survive a restart). */
export function persistSettings(settings: PersistedSettings): void {
  try {
    const merged = { ...readPersistedSettings(), ...settings };
    fs.mkdirSync(path.dirname(settingsFilePath()), { recursive: true });
    fs.writeFileSync(settingsFilePath(), JSON.stringify(merged, null, 2));
  } catch (error) {
    console.warn(`[altfun] could not save settings: ${String(error)}`);
  }
}

/**
 * Precedence for environment values: real env > keys saved in the panel (encrypted) > %APPDATA%/altfun/.env >
 * ./.env (project root). `storedKeys` are the decrypted keys from the key store.
 */
export function loadConfig(storedKeys: StoredKeys = {}): AppConfig {
  const projectEnvironment = readDotenvIfPresent(path.join(app.getAppPath(), ".env"));
  const userEnvironment = readDotenvIfPresent(path.join(app.getPath("userData"), ".env"));
  const environment: Record<string, string | undefined> = {
    ...projectEnvironment,
    ...userEnvironment,
    ...storedKeys,
    ...process.env,
  };

  const persisted = readPersistedSettings();
  return {
    ...resolveProviderConfig(environment, persisted),
    hotkey: environment.ALTFUN_HOTKEY?.trim() || DEFAULT_HOTKEY,
    // Shortcuts: chosen in the panel > environment variable > built-in default (same order as the provider choice).
    holdKeys: persisted.hotkeys?.talk ?? (environment.ALTFUN_HOLD_KEYS?.trim() || DEFAULT_HOTKEYS.talk),
    holdKeysLabel: null,
    askKeys: persisted.hotkeys?.ask ?? (environment.ALTFUN_ASK_KEYS?.trim() || DEFAULT_HOTKEYS.ask),
    pauseKeys: persisted.hotkeys?.pause ?? DEFAULT_HOTKEYS.pause,
    askKeysLabel: null,
    alwaysShowBuddy: persisted.alwaysShowBuddy ?? true,
    paused: persisted.paused === true,
  };
}
