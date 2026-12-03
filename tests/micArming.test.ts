import { describe, expect, it } from "vitest";
import { DEFAULT_GESTURE_TIMINGS, GestureDetector, type Gesture } from "../src/main/keys/gestures";
import { PreRollBuffer } from "../src/shared/preRoll";
import { makeHarness } from "./helpers/companionHarness";

const ARM_MS = 150;

/** Like keys.test.ts: a scripted timeline [timeMs, chordDown, otherKeyDown], but with arming switched on. */
function run(script: Array<[number, boolean, boolean?]>, armMs: number | null = ARM_MS): Gesture[] {
  const gestures: Gesture[] = [];
  const detector = new GestureDetector((gesture) => gestures.push(gesture), { ...DEFAULT_GESTURE_TIMINGS, armMs: armMs ?? undefined });
  for (const [time, chordDown, otherKeyDown] of script) detector.update(time, { chordDown, otherKeyDown: otherKeyDown ?? false });
  return gestures;
}

describe("GestureDetector: arming the microphone early (issue #3)", () => {
  const { holdMs } = DEFAULT_GESTURE_TIMINGS;

  it("arms after armMs of a clean press, before the hold is confirmed, and never disarms a confirmed hold", () => {
    expect(run([[0, true], [ARM_MS - 15, true], [ARM_MS, true], [holdMs, true], [1500, true], [1600, false]])).toEqual([
      "arm",
      "hold-start",
      "hold-end",
    ]);
  });

  it("a quick tap is shorter than armMs: the microphone is never touched", () => {
    expect(run([[0, true], [100, false]])).toEqual([]);
  });

  it("a press released between armMs and holdMs disarms (it was neither a tap nor a hold)", () => {
    expect(run([[0, true], [ARM_MS, true], [250, true], [280, false]])).toEqual(["arm", "disarm"]);
  });

  it("another key after arming (Alt+Tab pressed slowly) disarms, and nothing else happens", () => {
    expect(run([[0, true], [ARM_MS, true], [200, true, true], [900, true], [1000, false]])).toEqual(["arm", "disarm"]);
  });

  it("another key BEFORE armMs (a normal Alt+Tab) never arms at all", () => {
    expect(run([[0, true], [60, true, true], [400, true], [500, false]])).toEqual([]);
  });

  it("a double-tap whose second press was long enough to arm: the double-tap comes first, then the disarm", () => {
    expect(run([[0, true], [100, false], [250, true], [ARM_MS + 250, true], [ARM_MS + 260, false]])).toEqual([
      "arm",
      "double-tap",
      "disarm",
    ]);
  });

  it("reset() while armed releases the microphone", () => {
    const gestures: Gesture[] = [];
    const detector = new GestureDetector((gesture) => gestures.push(gesture), { ...DEFAULT_GESTURE_TIMINGS, armMs: ARM_MS });
    detector.update(0, { chordDown: true, otherKeyDown: false });
    detector.update(ARM_MS, { chordDown: true, otherKeyDown: false });
    detector.reset();
    expect(gestures).toEqual(["arm", "disarm"]);
  });

  it("without armMs nothing ever arms (the default behaviour is unchanged)", () => {
    expect(run([[0, true], [200, true], [250, false]], null)).toEqual([]);
  });

  it("armMs must be shorter than holdMs", () => {
    expect(() => new GestureDetector(() => {}, { ...DEFAULT_GESTURE_TIMINGS, armMs: DEFAULT_GESTURE_TIMINGS.holdMs })).toThrow(/armMs/);
  });
});

describe("PreRollBuffer", () => {
  const frame = (value: number) => new Int16Array([value, value]);

  it("returns frames oldest first and empties itself", () => {
    const buffer = new PreRollBuffer(5);
    buffer.push(frame(1), 0.1);
    buffer.push(frame(2), 0.2);
    expect(buffer.drain().map((entry) => entry.frame[0])).toEqual([1, 2]);
    expect(buffer.length).toBe(0);
    expect(buffer.drain()).toEqual([]);
  });

  it("keeps only the newest maxFrames (it can never grow without bound)", () => {
    const buffer = new PreRollBuffer(3);
    for (let value = 1; value <= 10; value++) buffer.push(frame(value), 0);
    expect(buffer.drain().map((entry) => entry.frame[0])).toEqual([8, 9, 10]);
  });

  it("clear() zeroes the audio before forgetting it", () => {
    const buffer = new PreRollBuffer(3);
    const kept = frame(7);
    buffer.push(kept, 0.5);
    buffer.clear();
    expect(Array.from(kept)).toEqual([0, 0]);
    expect(buffer.length).toBe(0);
  });

  it("rejects a nonsense size", () => {
    expect(() => new PreRollBuffer(0)).toThrow();
    expect(() => new PreRollBuffer(1.5)).toThrow();
  });
});

describe("Companion: arming the microphone", () => {
  it("arm and disarm reach the audio engine, and arming records nothing", () => {
    const harness = makeHarness();
    harness.companion.armMicrophone();
    harness.companion.disarmMicrophone();
    expect(harness.engineLog).toEqual(["arm", "disarm"]);
    expect(harness.companion.currentState).toBe("idle");
  });

  it("does not arm while paused, while already recording, or without a speech-to-text key", () => {
    const paused = makeHarness({ paused: true });
    paused.companion.armMicrophone();
    expect(paused.engineLog).toEqual([]);

    const recording = makeHarness();
    recording.companion.toggleHandsFree();
    recording.engineLog.length = 0;
    recording.companion.armMicrophone();
    expect(recording.engineLog).toEqual([]);

    const noKey = makeHarness({ transcriptionConfigured: false });
    noKey.companion.armMicrophone();
    expect(noKey.engineLog).toEqual([]);
  });
});
