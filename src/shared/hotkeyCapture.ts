/**
 * Turns the keys a person pressed while choosing a shortcut (browser `KeyboardEvent.code` values) into the
 * text AltFun stores, such as "Ctrl+Alt+D". Pure: the panel only collects key codes; main validates the
 * result (see keys/hotkeyRules.ts) before anything is applied.
 */
const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Win"] as const;

const MODIFIER_CODES: Record<string, (typeof MODIFIER_ORDER)[number]> = {
  ControlLeft: "Ctrl",
  ControlRight: "Ctrl",
  AltLeft: "Alt",
  AltRight: "Alt",
  ShiftLeft: "Shift",
  ShiftRight: "Shift",
  MetaLeft: "Win",
  MetaRight: "Win",
};

const NAMED_KEY_CODES: Record<string, string> = {
  Space: "Space",
  Tab: "Tab",
  Enter: "Enter",
  CapsLock: "CapsLock",
  ScrollLock: "ScrollLock",
  Pause: "Pause",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
};

function ordinaryKeyName(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  return NAMED_KEY_CODES[code] ?? null;
}

/** Null when nothing usable was pressed (or the key cannot be a shortcut). */
export function chordTextFromCodes(codes: Iterable<string>): string | null {
  const modifiers = new Set<(typeof MODIFIER_ORDER)[number]>();
  const keys: string[] = [];
  for (const code of codes) {
    const modifier = MODIFIER_CODES[code];
    if (modifier) {
      modifiers.add(modifier);
      continue;
    }
    const key = ordinaryKeyName(code);
    if (key === null) return null;
    if (!keys.includes(key)) keys.push(key);
  }
  if (keys.length > 1) return null;
  const parts = [...MODIFIER_ORDER.filter((name) => modifiers.has(name)), ...keys];
  return parts.length === 0 ? null : parts.join("+");
}
