import { describe, expect, it } from "vitest";
import { capture, makeHarness } from "./helpers/companionHarness";
import type { ZoomRefineInput } from "../src/main/pointing/zoomRefine";

type RefineInput = Omit<ZoomRefineInput, "encodeJpeg">;

// Screenshot is 1280x720 of a 1920x1080 display, so screenshot (640,360) is display (960,540).
// A box centred on that point; 200/1000 of 1920 = 384 DIP wide, under the "large target" limit.
const BOX_AT_CENTRE = "it is there. [BOX:400,400,600,600:save button]";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("Companion: pointing with a box", () => {
  it("without a close-up helper the arrow goes to the centre of the box", async () => {
    const harness = makeHarness();
    harness.setChatReply(BOX_AT_CENTRE);
    await harness.companion.handleUserUtterance("where is save");
    expect(harness.points).toEqual([{ displayId: 1, command: { x: 960, y: 540, label: "save button" } }]);
    expect(harness.speakCalls[0].text).toBe("it is there.");
  });

  it("asks for a close-up and flies to the refined point", async () => {
    const seen: RefineInput[] = [];
    const harness = makeHarness({
      captures: [capture({ withPixels: true })],
      refinePoint: async (input) => {
        seen.push(input);
        return { x: 1000, y: 600 };
      },
    });
    harness.setChatReply(BOX_AT_CENTRE);
    await harness.companion.handleUserUtterance("where is save");

    expect(seen).toHaveLength(1);
    expect(seen[0].coarse).toEqual({ x: 960, y: 540 });
    expect(seen[0].question).toBe("where is save");
    expect(harness.points).toEqual([{ displayId: 1, command: { x: 1000, y: 600, label: "save button" } }]);
  });

  it("falls back to the first answer when the close-up finds nothing", async () => {
    const harness = makeHarness({ captures: [capture({ withPixels: true })], refinePoint: async () => null });
    harness.setChatReply(BOX_AT_CENTRE);
    await harness.companion.handleUserUtterance("where");
    expect(harness.points[0].command).toMatchObject({ x: 960, y: 540 });
  });

  it("falls back to the first answer when the close-up fails, and does not report an error", async () => {
    const harness = makeHarness({
      captures: [capture({ withPixels: true })],
      refinePoint: async () => {
        throw new Error("model unavailable");
      },
    });
    harness.setChatReply(BOX_AT_CENTRE);
    await harness.companion.handleUserUtterance("where");
    expect(harness.points[0].command).toMatchObject({ x: 960, y: 540 });
    expect(harness.companion.currentState).toBe("idle");
    expect(harness.companion.getStatus().lastError).toBeNull();
  });

  it("does not ask for a close-up of a target that is already large", async () => {
    let calls = 0;
    const harness = makeHarness({
      captures: [capture({ withPixels: true })],
      refinePoint: async () => {
        calls++;
        return null;
      },
    });
    harness.setChatReply("the whole window. [BOX:100,100,900,900:window]"); // 1536 x 864 DIP
    await harness.companion.handleUserUtterance("where");
    expect(calls).toBe(0);
    expect(harness.points).toHaveLength(1);
  });

  it("does not ask for a close-up when no full-resolution pixels were kept", async () => {
    let calls = 0;
    const harness = makeHarness({
      refinePoint: async () => {
        calls++;
        return null;
      },
    });
    harness.setChatReply(BOX_AT_CENTRE);
    await harness.companion.handleUserUtterance("where");
    expect(calls).toBe(0);
    expect(harness.points[0].command).toMatchObject({ x: 960, y: 540 });
  });

  it("the old [POINT] form is still honoured and is never refined", async () => {
    let calls = 0;
    const harness = makeHarness({
      captures: [capture({ withPixels: true })],
      refinePoint: async () => {
        calls++;
        return null;
      },
    });
    harness.setChatReply("there. [POINT:640,360:save]");
    await harness.companion.handleUserUtterance("where");
    expect(calls).toBe(0);
    expect(harness.points[0].command).toMatchObject({ x: 960, y: 540 });
  });

  it("converts a refined point on a second monitor to that display's own coordinates", async () => {
    const second = capture({ id: 2, isCursor: false, withPixels: true, bounds: { x: 1920, y: 0, width: 1280, height: 720 } });
    const harness = makeHarness({
      captures: [capture({ id: 1 }), second],
      refinePoint: async (input) => {
        expect(input.displayBounds.x).toBe(1920);
        return { x: 2500, y: 100 }; // global coordinates
      },
    });
    harness.setChatReply("over there. [BOX:400,400,600,600:terminal:screen2]");
    await harness.companion.handleUserUtterance("where");
    expect(harness.points).toEqual([{ displayId: 2, command: { x: 580, y: 100, label: "terminal" } }]);
  });

  it("a negative-origin monitor (to the left of the main one) is handled the same way", async () => {
    const left = capture({ id: 2, isCursor: true, withPixels: true, bounds: { x: -1280, y: 0, width: 1280, height: 720 } });
    const harness = makeHarness({
      captures: [left],
      refinePoint: async (input) => {
        expect(input.coarse).toEqual({ x: -640, y: 360 });
        return { x: -1000, y: 200 };
      },
    });
    harness.setChatReply(BOX_AT_CENTRE);
    await harness.companion.handleUserUtterance("where");
    expect(harness.points[0].command).toMatchObject({ x: 280, y: 200 });
  });

  it("speaking does not wait for the close-up", async () => {
    let release: (point: { x: number; y: number }) => void = () => {};
    const harness = makeHarness({
      captures: [capture({ withPixels: true })],
      refinePoint: () => new Promise((resolve) => (release = resolve)),
    });
    harness.setChatReply(BOX_AT_CENTRE);
    const done = harness.companion.handleUserUtterance("where");
    await tick();
    await tick();
    expect(harness.speakCalls).toHaveLength(1); // speaking has begun
    expect(harness.points).toHaveLength(0); // the arrow is still waiting for its close-up
    release({ x: 1, y: 2 });
    await done;
    expect(harness.points[0].command).toMatchObject({ x: 1, y: 2 });
  });

  it("an interrupted request never draws its arrow, even if the close-up finishes later", async () => {
    let release: (point: { x: number; y: number }) => void = () => {};
    const harness = makeHarness({
      captures: [capture({ withPixels: true })],
      refinePoint: () => new Promise((resolve) => (release = resolve)),
    });
    harness.setChatReply(BOX_AT_CENTRE);
    const first = harness.companion.handleUserUtterance("first");
    await tick();
    await tick();
    harness.setChatReply("no pointing. [POINT:none]");
    await harness.companion.handleUserUtterance("second");
    release({ x: 5, y: 5 });
    await first;
    expect(harness.points).toHaveLength(0);
  });
});

describe("Companion: full-resolution pixels are zeroed after use", () => {
  it("after a successful pointing reply", async () => {
    const screen = capture({ withPixels: true });
    const bitmap = screen.pixels!.bitmap;
    const harness = makeHarness({ captures: [screen], refinePoint: async () => ({ x: 1, y: 1 }) });
    harness.setChatReply(BOX_AT_CENTRE);
    await harness.companion.handleUserUtterance("where");
    expect(screen.pixels).toBeUndefined();
    expect(bitmap.every((byte) => byte === 0)).toBe(true);
  });

  it("after a reply with nothing to point at", async () => {
    const screen = capture({ withPixels: true });
    const bitmap = screen.pixels!.bitmap;
    const harness = makeHarness({ captures: [screen] });
    harness.setChatReply("just talk. [POINT:none]");
    await harness.companion.handleUserUtterance("hi");
    expect(screen.pixels).toBeUndefined();
    expect(bitmap.every((byte) => byte === 0)).toBe(true);
  });

  it("when the model call fails", async () => {
    const screen = capture({ withPixels: true });
    const bitmap = screen.pixels!.bitmap;
    const harness = makeHarness({ captures: [screen] });
    harness.setChatReply(async () => {
      throw new Error("provider down");
    });
    await harness.companion.handleUserUtterance("hi");
    expect(screen.pixels).toBeUndefined();
    expect(bitmap.every((byte) => byte === 0)).toBe(true);
  });

  it("when the close-up fails", async () => {
    const screen = capture({ withPixels: true });
    const bitmap = screen.pixels!.bitmap;
    const harness = makeHarness({
      captures: [screen],
      refinePoint: async () => {
        throw new Error("boom");
      },
    });
    harness.setChatReply(BOX_AT_CENTRE);
    await harness.companion.handleUserUtterance("where");
    expect(bitmap.every((byte) => byte === 0)).toBe(true);
  });

  it("when a screen grabbed for a recording is thrown away unused", async () => {
    const screen = capture({ withPixels: true });
    const bitmap = screen.pixels!.bitmap;
    const harness = makeHarness({ captures: [screen] });
    harness.companion.toggleListening(); // start recording
    harness.companion.toggleListening(); // stop: the screen is grabbed while the clip is transcribed
    harness.companion.handleEngineError("microphone vanished");
    await tick();
    await tick();
    expect(screen.pixels).toBeUndefined();
    expect(bitmap.every((byte) => byte === 0)).toBe(true);
  });
});
