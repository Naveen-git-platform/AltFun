import { describe, expect, it } from "vitest";
import { chordTextFromCodes } from "../src/shared/hotkeyCapture";
import type { HotkeyId } from "../src/shared/ipc";
import { HotkeyManager } from "../src/main/keys/hotkeyManager";
import { checkHotkey, DEFAULT_HOTKEYS } from "../src/main/keys/hotkeyRules";
import type { KeyStateReader } from "../src/main/keys/keyboard";
import type { Gesture } from "../src/main/keys/gestures";

const defaults = DEFAULT_HOTKEYS;
const withChange = (id: HotkeyId, chord: string): Record<HotkeyId, string> => ({ ...defaults, [id]: chord });

describe("checkHotkey: which shortcuts are accepted", () => {
  it("accepts safe choices and returns the normalised text", () => {
    expect(checkHotkey("pause", "ctrl+alt+p", defaults)).toEqual({ ok: true, chord: "Ctrl+Alt+P" });
    expect(checkHotkey("talk", "Ctrl+Alt", defaults)).toEqual({ ok: true, chord: "Ctrl+Alt" });
    expect(checkHotkey("ask", "F9", defaults)).toEqual({ ok: true, chord: "F9" });
    expect(checkHotkey("ask", "Alt+Q", defaults)).toEqual({ ok: true, chord: "Alt+Q" });
  });

  it("the shipped defaults are themselves valid and do not clash", () => {
    expect(checkHotkey("talk", defaults.talk, defaults).ok).toBe(true);
    expect(checkHotkey("ask", defaults.ask, defaults).ok).toBe(true);
  });

  it("refuses shortcuts that would fire while typing or use other programs' shortcuts (negative control)", () => {
    for (const bad of ["D", "Ctrl+C", "Ctrl+Shift+T", "Shift+A", "Space", "Ctrl", "Shift", "Ctrl+Shift", "Alt+Shift"]) {
      expect(checkHotkey("pause", bad, defaults).ok, bad).toBe(false);
    }
  });

  it("refuses the Windows key, Alt+Tab and Alt+F4", () => {
    expect(checkHotkey("pause", "Win+P", defaults).error).toMatch(/Windows key/);
    expect(checkHotkey("pause", "Alt+Tab", defaults).error).toMatch(/Alt\+Tab/);
    expect(checkHotkey("pause", "Alt+F4", defaults).error).toMatch(/Alt\+F4/);
  });

  it("refuses more than three keys, two ordinary keys, and unknown keys", () => {
    expect(checkHotkey("pause", "Ctrl+Alt+Shift+P", defaults).ok).toBe(false);
    expect(checkHotkey("pause", "Alt+A+B", defaults).ok).toBe(false);
    expect(checkHotkey("pause", "Alt+Banana", defaults).error).toMatch(/Unknown key/);
  });

  it("two features cannot share the same keys, whatever the order or case", () => {
    expect(checkHotkey("pause", "Alt+Space", defaults).error).toMatch(/Circle and ask/);
    expect(checkHotkey("ask", "space+alt", withChange("pause", "Ctrl+Alt+P")).ok).toBe(true); // Alt+Space is its own current value
    expect(checkHotkey("pause", "Ctrl+Alt+P", withChange("ask", "P+Ctrl+Alt")).error).toMatch(/Circle and ask/);
  });

  it("only talk is required; ask and pause can be switched off", () => {
    expect(checkHotkey("talk", "", defaults).ok).toBe(false);
    expect(checkHotkey("ask", "", defaults)).toEqual({ ok: true, chord: "" });
    expect(checkHotkey("pause", "   ", defaults)).toEqual({ ok: true, chord: "" });
  });

  it("a switched-off shortcut does not block another from using the keys", () => {
    expect(checkHotkey("pause", "Alt+Space", withChange("ask", "")).ok).toBe(true);
  });
});

describe("chordTextFromCodes: what the panel records", () => {
  it("builds the text in a fixed order whatever the press order", () => {
    expect(chordTextFromCodes(["KeyD", "AltLeft", "ControlLeft"])).toBe("Ctrl+Alt+D");
    expect(chordTextFromCodes(["AltRight"])).toBe("Alt");
    expect(chordTextFromCodes(["ControlRight", "AltLeft"])).toBe("Ctrl+Alt");
    expect(chordTextFromCodes(["AltLeft", "Space"])).toBe("Alt+Space");
    expect(chordTextFromCodes(["F9"])).toBe("F9");
    expect(chordTextFromCodes(["AltLeft", "Digit5"])).toBe("Alt+5");
  });

  it("returns null for nothing, unsupported keys, or two ordinary keys", () => {
    expect(chordTextFromCodes([])).toBeNull();
    expect(chordTextFromCodes(["AltLeft", "Backquote"])).toBeNull();
    expect(chordTextFromCodes(["AltLeft", "KeyA", "KeyB"])).toBeNull();
  });

  it("what the panel records is something main understands (round trip through the rules)", () => {
    const recorded = chordTextFromCodes(["ControlLeft", "AltLeft", "KeyD"]);
    expect(recorded && checkHotkey("pause", recorded, defaults)).toEqual({ ok: true, chord: "Ctrl+Alt+D" });
  });
});

/** A keyboard reader driven by hand, so the manager's real controllers can be exercised. */
function fakeReader() {
  const down = new Set<number>();
  const reader: KeyStateReader = {
    isDown: (code) => down.has(code),
    anyOtherDown: () => false,
    sendMaskKey: () => {},
  };
  return { reader, down };
}

describe("HotkeyManager", () => {
  function makeManager(createBlocker: () => never | null = () => null) {
    const { reader, down } = fakeReader();
    const talk: Gesture[] = [];
    const ask: Gesture[] = [];
    let pauses = 0;
    const problems: string[] = [];
    const manager = new HotkeyManager({
      keyReader: reader,
      onTalkGesture: (gesture) => talk.push(gesture),
      onAskGesture: (gesture) => ask.push(gesture),
      onPauseKey: () => pauses++,
      createBlocker: createBlocker as never,
      reportProblem: (message) => problems.push(message),
    });
    return { manager, down, talk, ask, problems, pauses: () => pauses };
  }

  it("labels reflect the shortcuts being watched, and an off shortcut has no label", () => {
    const { manager } = makeManager();
    manager.apply({ talk: "Ctrl+Alt", ask: "", pause: "Alt+P" }, false);
    expect(manager.label("talk")).toBe("Ctrl+Alt");
    expect(manager.label("ask")).toBeNull();
    expect(manager.label("pause")).toBe("Alt+P");
    expect(manager.hasTalk).toBe(true);
  });

  it("an invalid shortcut is reported, not thrown, and the others still work", () => {
    const { manager, problems } = makeManager();
    expect(() => manager.apply({ talk: "Banana", ask: "Alt+Q", pause: "" }, false)).not.toThrow();
    expect(problems.join(" ")).toMatch(/talk shortcut "Banana" is invalid/);
    expect(manager.hasTalk).toBe(false);
    expect(manager.label("ask")).toBe("Alt+Q");
  });

  it("applying new shortcuts replaces the old watchers: the old keys stop working, the new ones start", async () => {
    const { manager, down, talk } = makeManager();
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    manager.apply({ talk: "Alt", ask: "", pause: "" }, false);
    down.add(0x12); // Alt held long enough to be a hold
    await wait(600);
    expect(talk).toContain("hold-start");
    down.clear();
    await wait(60);
    expect(talk).toContain("hold-end");

    // switch the same manager to Ctrl+Alt: Alt on its own must no longer count as a hold
    talk.length = 0;
    manager.apply({ talk: "Ctrl+Alt", ask: "", pause: "" }, false);
    down.add(0x12);
    await wait(600);
    expect(talk).toEqual([]);
    down.clear();
    manager.stopAll();
  });

  it("pausing switches talk and ask off, but the pause shortcut keeps working so it can resume", async () => {
    const { manager, down, talk, pauses } = makeManager();
    manager.apply({ talk: "Alt", ask: "", pause: "F9" }, false);
    manager.setPaused(true);
    down.add(0x12); // Alt
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(talk).toEqual([]); // nothing reacts to the keyboard while paused
    down.clear();
    down.add(0x78); // F9
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(pauses()).toBe(1);
    down.clear();
    manager.stopAll();
  });
});
