import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GESTURE_TIMINGS, GestureDetector, type Gesture } from "../src/main/keys/gestures";
import { KeyboardController, type KeyStateReader } from "../src/main/keys/keyboard";
import { VK_MASK, describeVirtualKey, parseChord } from "../src/main/keys/virtualKeys";

afterEach(() => vi.useRealTimers());

describe("parseChord", () => {
  it("parses Alt as every Alt variant, and flags it for menu masking", () => {
    const chord = parseChord("Alt");
    expect(chord.label).toBe("Alt");
    expect(chord.keyCodes).toEqual([0x12]);
    expect([0x12, 0xa4, 0xa5].every((code) => chord.ownCodes.has(code))).toBe(true);
    expect(chord.needsMenuMask).toBe(true);
  });

  it("parses combinations case-insensitively, with spaces and the word 'control'", () => {
    const chord = parseChord(" control + ALT ");
    expect(chord.label).toBe("Ctrl+Alt");
    expect(chord.keyCodes).toEqual([0x11, 0x12]);
    expect(chord.ownCodes.has(0xa2)).toBe(true); // left Ctrl counts as part of the chord
  });

  it("parses letters, digits, function keys, named keys and raw codes", () => {
    expect(parseChord("Alt+K").keyCodes).toEqual([0x12, 0x4b]);
    expect(parseChord("5").keyCodes).toEqual([0x35]);
    expect(parseChord("F9").keyCodes).toEqual([0x78]);
    expect(parseChord("Ctrl+Space").keyCodes).toEqual([0x11, 0x20]);
    expect(parseChord("vk:0x5A").keyCodes).toEqual([0x5a]);
    expect(parseChord("vk:90").keyCodes).toEqual([90]);
  });

  it("only needs the menu mask when Alt or Win is involved", () => {
    expect(parseChord("Ctrl+Shift+K").needsMenuMask).toBe(false);
    expect(parseChord("Win+Z").needsMenuMask).toBe(true);
  });

  it.each(["", "  ", "Alt+Banana", "F25", "vk:0x1FF", "vk:0", "++"])("rejects %j with a readable message", (text) => {
    expect(() => parseChord(text)).toThrow(/key|empty|range/i);
  });

  it("names keys for the probe report", () => {
    expect(describeVirtualKey(0x12)).toBe("Alt");
    expect(describeVirtualKey(0x41)).toBe("A");
    expect(describeVirtualKey(0x70)).toBe("F1");
    expect(describeVirtualKey(0xe8)).toBe("(unassigned)");
    expect(describeVirtualKey(0xfe)).toBe("0xFE");
  });
});

/** Drives a detector with a scripted timeline: [timeMs, chordDown, otherKeyDown]. */
function run(script: Array<[number, boolean, boolean?]>): Gesture[] {
  const gestures: Gesture[] = [];
  const detector = new GestureDetector((gesture) => gestures.push(gesture));
  for (const [time, chordDown, otherKeyDown] of script) detector.update(time, { chordDown, otherKeyDown: otherKeyDown ?? false });
  return gestures;
}

describe("GestureDetector: hold to talk", () => {
  const { holdMs } = DEFAULT_GESTURE_TIMINGS;

  it("starts listening only after the chord has been held alone for holdMs, and sends on release", () => {
    expect(
      run([
        [0, true],
        [holdMs - 10, true], // not yet
        [holdMs, true], // now
        [1500, true],
        [1600, false],
      ]),
    ).toEqual(["hold-start", "hold-end"]);
  });

  it("a hold that is released before holdMs is not a hold", () => {
    const gestures = run([[0, true], [200, true], [250, false]]);
    expect(gestures).toEqual([]);
  });

  it("another key during the wait means a shortcut (Alt+Tab): nothing happens, even after the key is released", () => {
    expect(
      run([
        [0, true],
        [50, true, true], // Tab pressed while Alt held
        [400, true], // Tab released, Alt still held > holdMs
        [900, true],
        [1000, false],
      ]),
    ).toEqual([]);
  });

  it("another key DURING a hold cancels the recording instead of sending it", () => {
    expect(
      run([
        [0, true],
        [holdMs, true],
        [800, true, true],
        [1200, false],
      ]),
    ).toEqual(["hold-start", "hold-cancel"]);
  });

  it("a fresh hold works after a cancelled one", () => {
    expect(
      run([
        [0, true], [holdMs, true], [800, true, true], [900, false],
        [2000, true], [2000 + holdMs, true], [3000, false],
      ]),
    ).toEqual(["hold-start", "hold-cancel", "hold-start", "hold-end"]);
  });

  it("does not start a hold when nothing is pressed", () => {
    expect(run([[0, false], [500, false], [1000, false]])).toEqual([]);
  });
});

describe("GestureDetector: double tap for hands-free", () => {
  it("two quick taps within the gap emit one double-tap", () => {
    expect(
      run([
        [0, true], [100, false], // tap 1
        [250, true], [350, false], // tap 2, 250 ms after tap 1 ended
      ]),
    ).toEqual(["double-tap"]);
  });

  it("two taps too far apart are just two taps", () => {
    expect(run([[0, true], [100, false], [800, true], [900, false]])).toEqual([]);
  });

  it("a single tap does nothing", () => {
    expect(run([[0, true], [120, false]])).toEqual([]);
  });

  it("three quick taps give ONE double-tap, not two (the third starts a new pair)", () => {
    expect(
      run([[0, true], [80, false], [200, true], [280, false], [400, true], [480, false]]),
    ).toEqual(["double-tap"]);
  });

  it("tap then press-and-hold is a hold, not a double tap", () => {
    const { holdMs } = DEFAULT_GESTURE_TIMINGS;
    expect(
      run([[0, true], [100, false], [250, true], [250 + holdMs, true], [1500, false]]),
    ).toEqual(["hold-start", "hold-end"]);
  });

  it("a tap polluted by another key never counts toward a double tap", () => {
    expect(
      run([
        [0, true], [50, true, true], [100, false], // Alt+key: tainted, not a tap
        [200, true], [280, false], // a clean tap
      ]),
    ).toEqual([]);
  });

  it("a press longer than a tap but shorter than a hold is ignored and breaks the pair", () => {
    // 320 ms: past tapMax (300) but before hold (350)
    expect(run([[0, true], [100, false], [200, true], [520, false]])).toEqual([]);
    expect(run([[0, true], [100, false], [200, true], [520, false], [600, true], [680, false]])).toEqual([]);
  });

  it("reset() forgets a half-finished gesture", () => {
    const gestures: Gesture[] = [];
    const detector = new GestureDetector((gesture) => gestures.push(gesture));
    detector.update(0, { chordDown: true, otherKeyDown: false });
    detector.update(100, { chordDown: false, otherKeyDown: false }); // tap 1
    detector.reset();
    detector.update(200, { chordDown: true, otherKeyDown: false });
    detector.update(280, { chordDown: false, otherKeyDown: false }); // would have been tap 2
    expect(gestures).toEqual([]);
  });

  it("rejects timings where a tap could outlast a hold", () => {
    expect(() => new GestureDetector(() => {}, { holdMs: 300, tapMaxMs: 300, doubleTapGapMs: 400 })).toThrow();
  });
});

// ---- the controller, with a fake keyboard and a fake clock -----------------------------------

class FakeKeyboard implements KeyStateReader {
  down = new Set<number>();
  maskPresses = 0;
  isDown(code: number) {
    return this.down.has(code);
  }
  anyOtherDown(ignore: ReadonlySet<number>) {
    return [...this.down].some((code) => !ignore.has(code) && code !== VK_MASK);
  }
  sendMaskKey() {
    this.maskPresses++;
  }
}

function controllerHarness(chordText = "Alt", timings?: ConstructorParameters<typeof KeyboardController>[3]) {
  const keyboard = new FakeKeyboard();
  const gestures: Gesture[] = [];
  let now = 0;
  const controller = new KeyboardController(
    parseChord(chordText),
    keyboard,
    { onGesture: (gesture) => gestures.push(gesture) },
    timings,
    () => now,
  );
  /** Advance the fake clock and poll once every 15 ms, like the real timer. */
  const advance = (milliseconds: number) => {
    const end = now + milliseconds;
    while (now < end) {
      now += 15;
      controller.tick();
    }
  };
  return { keyboard, gestures, controller, advance };
}

describe("KeyboardController", () => {
  it("hold Alt 600 ms then release: hold-start then hold-end", () => {
    const { keyboard, gestures, advance } = controllerHarness();
    keyboard.down.add(0x12);
    advance(600);
    expect(gestures).toEqual(["hold-start"]);
    keyboard.down.delete(0x12);
    advance(30);
    expect(gestures).toEqual(["hold-start", "hold-end"]);
  });

  it("two quick Alt taps give a double-tap", () => {
    const { keyboard, gestures, advance } = controllerHarness();
    keyboard.down.add(0x12);
    advance(90);
    keyboard.down.delete(0x12);
    advance(120);
    keyboard.down.add(0x12);
    advance(90);
    keyboard.down.delete(0x12);
    advance(30);
    expect(gestures).toEqual(["double-tap"]);
  });

  it("Alt+Tab is ignored entirely", () => {
    const { keyboard, gestures, advance } = controllerHarness();
    keyboard.down.add(0x12);
    advance(30);
    keyboard.down.add(0x09); // Tab
    advance(600);
    keyboard.down.clear();
    advance(60);
    expect(gestures).toEqual([]);
  });

  it("a mouse click while Alt is held counts as 'another key' and cancels the hold", () => {
    const { keyboard, gestures, advance } = controllerHarness();
    keyboard.down.add(0x12);
    advance(600);
    keyboard.down.add(0x01); // mouse left
    advance(30);
    expect(gestures).toEqual(["hold-start", "hold-cancel"]);
  });

  it("the left/right variant of the chord key is still 'the chord', not another key", () => {
    const { keyboard, gestures, advance } = controllerHarness();
    keyboard.down.add(0x12);
    keyboard.down.add(0xa4); // Windows reports generic Alt AND left Alt together
    advance(600);
    expect(gestures).toEqual(["hold-start"]);
  });

  it("masks a lone Alt exactly once per press, so Windows does not open the menu bar", () => {
    const { keyboard, advance } = controllerHarness();
    keyboard.down.add(0x12);
    advance(600);
    expect(keyboard.maskPresses).toBe(1);
    keyboard.down.delete(0x12);
    advance(60);
    keyboard.down.add(0x12);
    advance(200);
    expect(keyboard.maskPresses).toBe(2);
  });

  it("does not touch the keyboard for a quick Alt+Tab (mask waits until Alt has been alone briefly)", () => {
    const { keyboard, advance } = controllerHarness();
    keyboard.down.add(0x12);
    advance(15);
    keyboard.down.add(0x09);
    advance(300);
    expect(keyboard.maskPresses).toBe(0);
  });

  it("never masks a chord with no Alt/Win key", () => {
    const { keyboard, advance } = controllerHarness("Ctrl+Shift");
    keyboard.down.add(0x11);
    keyboard.down.add(0x10);
    advance(600);
    expect(keyboard.maskPresses).toBe(0);
  });

  it("a multi-key chord needs ALL its keys down", () => {
    const { keyboard, gestures, advance } = controllerHarness("Ctrl+Alt");
    keyboard.down.add(0x11);
    advance(600);
    expect(gestures).toEqual([]);
    keyboard.down.add(0x12);
    advance(600);
    expect(gestures).toEqual(["hold-start"]);
  });

  it("stop() while holding cancels the recording so listening can never stay on (e.g. on Pause)", () => {
    const { keyboard, gestures, controller, advance } = controllerHarness();
    keyboard.down.add(0x12);
    advance(600);
    controller.stop();
    expect(gestures).toEqual(["hold-start", "hold-cancel"]);
    expect(controller.isRunning).toBe(false);
  });

  it("start() polls on a timer and stop() clears it", () => {
    vi.useFakeTimers();
    const keyboard = new FakeKeyboard();
    const gestures: Gesture[] = [];
    const controller = new KeyboardController(parseChord("Alt"), keyboard, { onGesture: (g) => gestures.push(g) });
    controller.start();
    controller.start(); // idempotent
    keyboard.down.add(0x12);
    vi.advanceTimersByTime(600);
    expect(gestures).toEqual(["hold-start"]);
    controller.stop();
    keyboard.down.delete(0x12);
    vi.advanceTimersByTime(600);
    expect(gestures).toEqual(["hold-start", "hold-cancel"]); // no further events after stop
  });
});

describe("KeyboardController with the ask chord (Alt+Space)", () => {
  const ASK_TIMINGS = { holdMs: 120, tapMaxMs: 100, doubleTapGapMs: 300 };
  const SPACE = 0x20;

  it("starts quickly once Alt and Space are both held, and ends on release", () => {
    const { keyboard, gestures, advance } = controllerHarness("Alt+Space", ASK_TIMINGS);
    keyboard.down.add(0x12);
    keyboard.down.add(SPACE);
    advance(60);
    expect(gestures).toEqual([]); // not yet: a brush of the keys is not a request
    advance(120);
    expect(gestures).toEqual(["hold-start"]);
    keyboard.down.clear();
    advance(30);
    expect(gestures).toEqual(["hold-start", "hold-end"]);
  });

  it("holding only Alt, or only Space, does nothing (so the Alt hold-to-talk and normal typing are unaffected)", () => {
    const alone = controllerHarness("Alt+Space", ASK_TIMINGS);
    alone.keyboard.down.add(0x12);
    alone.advance(800);
    expect(alone.gestures).toEqual([]);
    const spaceOnly = controllerHarness("Alt+Space", ASK_TIMINGS);
    spaceOnly.keyboard.down.add(SPACE);
    spaceOnly.advance(800);
    expect(spaceOnly.gestures).toEqual([]);
  });

  it("another key during the hold (Esc) cancels it", () => {
    const { keyboard, gestures, advance } = controllerHarness("Alt+Space", ASK_TIMINGS);
    keyboard.down.add(0x12);
    keyboard.down.add(SPACE);
    advance(300);
    keyboard.down.add(0x1b); // Escape
    advance(30);
    expect(gestures).toEqual(["hold-start", "hold-cancel"]);
  });

  it("a quick brush of Alt+Space (a tap) starts nothing", () => {
    const { keyboard, gestures, advance } = controllerHarness("Alt+Space", ASK_TIMINGS);
    keyboard.down.add(0x12);
    keyboard.down.add(SPACE);
    advance(60);
    keyboard.down.clear();
    advance(60);
    expect(gestures).toEqual([]);
  });

  it("the Alt hold-to-talk controller ignores Alt+Space entirely: Space makes it a shortcut, not a request to talk", () => {
    const talk = controllerHarness("Alt");
    talk.keyboard.down.add(0x12);
    talk.advance(30);
    talk.keyboard.down.add(SPACE);
    talk.advance(800);
    talk.keyboard.down.clear();
    talk.advance(60);
    expect(talk.gestures).toEqual([]);
  });
});
