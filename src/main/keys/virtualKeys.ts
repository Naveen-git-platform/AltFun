/**
 * Windows virtual-key codes and the "chord" the user holds to talk.
 * Pure (no Windows calls) so parsing and naming are unit tested.
 */

export const VK_MENU = 0x12; // Alt (either side)
export const VK_CONTROL = 0x11;
export const VK_SHIFT = 0x10;
/** "Unassigned" key code used to tell Windows "a key was pressed", so a lone Alt doesn't open a menu. */
export const VK_MASK = 0xe8;

/** Every code a modifier can report as, so "Alt" matches left Alt, right Alt and generic Alt. */
const MODIFIER_FAMILIES: Record<string, number[]> = {
  alt: [0x12, 0xa4, 0xa5],
  ctrl: [0x11, 0xa2, 0xa3],
  shift: [0x10, 0xa0, 0xa1],
  win: [0x5b, 0x5c],
};

const NAMED_KEYS: Record<string, number> = {
  space: 0x20,
  tab: 0x09,
  enter: 0x0d,
  capslock: 0x14,
  scrolllock: 0x91,
  pause: 0x13,
  insert: 0x2d,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
};

export interface Chord {
  /** Human-readable, e.g. "Alt" or "Ctrl+Alt". */
  label: string;
  /** One representative virtual-key code per key; ALL must be down for the chord to be held. */
  keyCodes: number[];
  /** Codes belonging to the chord's own keys; pressing these never counts as "another key". */
  ownCodes: ReadonlySet<number>;
  /** True when the chord includes Alt or Win, which Windows treats specially if pressed alone. */
  needsMenuMask: boolean;
}

/** "Alt", "Ctrl+Alt", "Alt+F9", "vk:0x5A" -> a Chord. Throws a readable Error for anything unknown. */
export function parseChord(text: string): Chord {
  const parts = text
    .split("+")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) throw new Error("The push-to-talk key is empty.");

  const keyCodes: number[] = [];
  const ownCodes = new Set<number>();
  const labels: string[] = [];

  for (const rawPart of parts) {
    const part = rawPart === "control" ? "ctrl" : rawPart === "meta" || rawPart === "windows" ? "win" : rawPart;
    let code: number | undefined;

    if (part in MODIFIER_FAMILIES) {
      const family = MODIFIER_FAMILIES[part];
      code = family[0];
      family.forEach((member) => ownCodes.add(member));
      labels.push(part === "alt" ? "Alt" : part === "ctrl" ? "Ctrl" : part === "shift" ? "Shift" : "Win");
    } else if (part in NAMED_KEYS) {
      code = NAMED_KEYS[part];
      labels.push(part[0].toUpperCase() + part.slice(1));
    } else if (/^[a-z0-9]$/.test(part)) {
      code = part.toUpperCase().charCodeAt(0); // VK_A..VK_Z and VK_0..VK_9 equal their ASCII codes
      labels.push(part.toUpperCase());
    } else if (/^f([1-9]|1\d|2[0-4])$/.test(part)) {
      code = 0x70 + Number(part.slice(1)) - 1; // VK_F1 = 0x70
      labels.push(part.toUpperCase());
    } else if (/^vk:(0x[0-9a-f]{1,2}|\d{1,3})$/.test(part)) {
      code = Number(part.slice(3));
      labels.push(`VK 0x${code.toString(16).toUpperCase()}`);
    } else {
      throw new Error(
        `Unknown key "${rawPart}". Use Alt, Ctrl, Shift, Win, a letter or digit, F1-F24, Space, or vk:0x.. (run npm run keyprobe to find a code).`,
      );
    }

    if (code < 1 || code > 254) throw new Error(`Key code ${code} is out of range (1-254).`);
    keyCodes.push(code);
    ownCodes.add(code);
  }

  return {
    label: labels.join("+"),
    keyCodes,
    ownCodes,
    needsMenuMask: parts.some((part) => part === "alt" || part === "win" || part === "meta" || part === "windows"),
  };
}

/** Names for the keyprobe report. Unknown codes are printed as hex. */
export function describeVirtualKey(code: number): string {
  if (code >= 0x41 && code <= 0x5a) return String.fromCharCode(code);
  if (code >= 0x30 && code <= 0x39) return String.fromCharCode(code);
  if (code >= 0x70 && code <= 0x87) return `F${code - 0x70 + 1}`;
  const known: Record<number, string> = {
    0x01: "Mouse left",
    0x02: "Mouse right",
    0x04: "Mouse middle",
    0x08: "Backspace",
    0x09: "Tab",
    0x0d: "Enter",
    0x10: "Shift",
    0x11: "Ctrl",
    0x12: "Alt",
    0x13: "Pause",
    0x14: "CapsLock",
    0x1b: "Esc",
    0x20: "Space",
    0x5b: "Left Win",
    0x5c: "Right Win",
    0xa0: "Left Shift",
    0xa1: "Right Shift",
    0xa2: "Left Ctrl",
    0xa3: "Right Ctrl",
    0xa4: "Left Alt",
    0xa5: "Right Alt",
    0xe8: "(unassigned)",
  };
  return known[code] ?? `0x${code.toString(16).toUpperCase()}`;
}
