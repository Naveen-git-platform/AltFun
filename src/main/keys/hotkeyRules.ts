import type { HotkeyId } from "../../shared/ipc";
import { parseChord } from "./virtualKeys";

/**
 * Which shortcuts AltFun will accept for its features. Pure, so every rule is unit tested.
 *
 * AltFun only WATCHES the keyboard (it does not swallow keys), so a shortcut that other programs also use
 * would fire AltFun at the wrong moments. The rules below keep the choice safe:
 *  - no Windows key (Windows keeps those for itself);
 *  - no Alt+Tab or Alt+F4;
 *  - a key that types (a letter, a digit, Space...) needs Alt with it, so ordinary typing and the shortcuts
 *    of other apps (Ctrl+C, Ctrl+Shift+T) never trigger AltFun;
 *  - modifier-only shortcuts are limited to Alt and Ctrl+Alt (Shift+Alt and Ctrl+Shift switch the keyboard
 *    layout in Windows, and Ctrl or Shift alone are used constantly);
 *  - function keys may be used alone;
 *  - two features cannot share the same keys.
 */
export const HOTKEY_NAMES: Record<HotkeyId, string> = {
  talk: "Talk",
  ask: "Circle and ask",
  pause: "Pause / resume",
};

/** Talk and ask have defaults; pause is off until the user picks a shortcut (no surprise global hotkey). */
export const DEFAULT_HOTKEYS: Record<HotkeyId, string> = {
  talk: "Alt",
  ask: "Alt+Space",
  pause: "",
};

/** Features that may be switched off by clearing the shortcut. Talk cannot: it is the app's main way in. */
const OPTIONAL: Record<HotkeyId, boolean> = { talk: false, ask: true, pause: true };

export interface HotkeyCheck {
  ok: boolean;
  /** The normalised text to store (empty string = switched off). Present when ok. */
  chord?: string;
  /** Plain-language reason. Present when not ok. */
  error?: string;
}

const VK = { SHIFT: 0x10, CTRL: 0x11, ALT: 0x12, WIN: 0x5b, TAB: 0x09, F4: 0x73 };
const isModifierCode = (code: number) => code === VK.SHIFT || code === VK.CTRL || code === VK.ALT || code === VK.WIN;
const isFunctionKey = (code: number) => code >= 0x70 && code <= 0x87;

const fail = (error: string): HotkeyCheck => ({ ok: false, error });

function signature(text: string): string | null {
  if (text.trim() === "") return null;
  try {
    return [...parseChord(text).keyCodes].sort((a, b) => a - b).join(",");
  } catch {
    return null;
  }
}

/** Checks `text` as the shortcut for `id`, given the shortcuts currently in use. */
export function checkHotkey(id: HotkeyId, text: string, current: Record<HotkeyId, string>): HotkeyCheck {
  const trimmed = text.trim();
  if (trimmed === "") {
    return OPTIONAL[id] ? { ok: true, chord: "" } : fail(`${HOTKEY_NAMES[id]} needs a shortcut; it cannot be switched off.`);
  }

  let chord;
  try {
    chord = parseChord(trimmed);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "That shortcut was not understood.");
  }

  const codes = chord.keyCodes;
  if (codes.length > 3) return fail("Use at most three keys.");
  const modifiers = new Set(codes.filter(isModifierCode));
  const keys = codes.filter((code) => !isModifierCode(code));
  if (keys.length > 1) return fail("Use at most one ordinary key together with modifiers (Ctrl, Alt, Shift).");

  if (modifiers.has(VK.WIN)) return fail("Windows keeps shortcuts that use the Windows key for itself. Use Alt or Ctrl+Alt instead.");
  if (modifiers.has(VK.ALT) && keys[0] === VK.TAB) return fail("Alt+Tab switches windows.");
  if (modifiers.has(VK.ALT) && keys[0] === VK.F4) return fail("Alt+F4 closes windows.");

  if (keys.length === 0) {
    const onlyAlt = modifiers.size === 1 && modifiers.has(VK.ALT);
    const ctrlAlt = modifiers.size === 2 && modifiers.has(VK.ALT) && modifiers.has(VK.CTRL);
    if (!onlyAlt && !ctrlAlt) {
      return fail("Modifier-only shortcuts can be Alt or Ctrl+Alt. Others would fire while you type or switch the keyboard layout.");
    }
  } else if (!isFunctionKey(keys[0]) && !modifiers.has(VK.ALT)) {
    return fail("Add Alt to it (for example Alt+D or Ctrl+Alt+D). Without Alt it would also fire while you type or use other programs' shortcuts.");
  }

  const mine = [...codes].sort((a, b) => a - b).join(",");
  for (const other of Object.keys(current) as HotkeyId[]) {
    if (other === id) continue;
    if (signature(current[other]) === mine) return fail(`${chord.label} is already used for "${HOTKEY_NAMES[other]}".`);
  }

  return { ok: true, chord: chord.label };
}
