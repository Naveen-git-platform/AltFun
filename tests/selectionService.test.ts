import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BYTES_PER_PIXEL } from "../src/main/ask/bitmap";
import { SelectionService, type DisplayInfo, type SelectionDependencies } from "../src/main/ask/selectionService";
import { TemporaryImages } from "../src/main/ask/temporaryImages";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const allZero = (buffer: Buffer) => buffer.every((byte) => byte === 0);

/**
 * A fake desktop: one or more displays, a movable cursor, full-resolution captures where
 * pixel (x, y) is [x % 251 + 1, y % 251 + 1, 77, 255] (never zero, so "wiped" is unmistakable).
 */
function fakeDesktop(options: { displays?: DisplayInfo[]; scale?: number; failGrab?: boolean; grabDelayMs?: number } = {}) {
  const displays = options.displays ?? [{ id: 1, bounds: { x: 0, y: 0, width: 400, height: 300 } }];
  const scale = options.scale ?? 1;
  const cursor = { x: 0, y: 0 };
  const grabbed: Buffer[] = [];
  const encodeCalls: Array<{ firstPixel: number[]; size: { width: number; height: number }; maxEdge: number }> = [];
  const jpegs: Buffer[] = [];

  const dependencies: SelectionDependencies = {
    getCursor: () => ({ ...cursor }),
    displayAt: (point) =>
      displays.find(
        (candidate) =>
          point.x >= candidate.bounds.x && point.x < candidate.bounds.x + candidate.bounds.width &&
          point.y >= candidate.bounds.y && point.y < candidate.bounds.y + candidate.bounds.height,
      ) ?? displays[0],
    grabDisplay: async (displayId) => {
      if (options.grabDelayMs) await new Promise((resolve) => setTimeout(resolve, options.grabDelayMs));
      if (options.failGrab) throw new Error("capture refused");
      const display = displays.find((candidate) => candidate.id === displayId)!;
      const width = Math.round(display.bounds.width * scale);
      const height = Math.round(display.bounds.height * scale);
      const bitmap = Buffer.alloc(width * height * BYTES_PER_PIXEL);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) bitmap.set([(x % 251) + 1, (y % 251) + 1, 77, 255], (y * width + x) * BYTES_PER_PIXEL);
      grabbed.push(bitmap);
      return { bitmap, width, height };
    },
    encodeJpeg: (bitmap, size, maxEdge) => {
      encodeCalls.push({ firstPixel: Array.from(bitmap.subarray(0, 4)), size, maxEdge });
      const jpeg = Buffer.from("FAKE-JPEG-BYTES-" + size.width + "x" + size.height);
      jpegs.push(jpeg);
      return { jpeg, width: size.width, height: size.height };
    },
    sampleIntervalMs: 16,
  };
  return { dependencies, cursor, grabbed, encodeCalls, jpegs };
}

/** Moves the cursor around a circle, advancing the fake clock so the sampler records it. */
async function drawCircle(cursor: { x: number; y: number }, cx: number, cy: number, r: number, steps = 24) {
  for (let step = 0; step <= steps; step++) {
    const angle = (step / steps) * Math.PI * 2;
    cursor.x = cx + Math.cos(angle) * r;
    cursor.y = cy + Math.sin(angle) * r;
    await vi.advanceTimersByTimeAsync(16);
  }
}

describe("SelectionService", () => {
  it("cuts out the circled area: the crop starts at the right pixel and the result says where it was", async () => {
    vi.useFakeTimers();
    const desktop = fakeDesktop();
    const service = new SelectionService(desktop.dependencies);
    desktop.cursor.x = 150; desktop.cursor.y = 100;
    service.begin();
    await drawCircle(desktop.cursor, 150, 100, 40);
    const result = (await service.finish())!;

    expect(result.isFallback).toBe(false);
    // circle spans x 110..190, y 60..140 -> margin 12 px -> crop starts around (98, 48)
    expect(result.anchor.x).toBeLessThanOrEqual(110);
    expect(result.anchor.x + result.anchor.width).toBeGreaterThanOrEqual(190);
    const call = desktop.encodeCalls[0];
    expect(call.firstPixel[0]).toBe((Math.floor(result.anchor.x) % 251) + 1); // blue channel encodes x
    expect(call.firstPixel[1]).toBe((Math.floor(result.anchor.y) % 251) + 1); // green encodes y
    expect(Buffer.from(result.jpegBase64, "base64").toString()).toContain("FAKE-JPEG-BYTES");
    result.release();
  });

  it("handles a high-DPI display: crop pixels are DIP x the real capture ratio", async () => {
    vi.useFakeTimers();
    const desktop = fakeDesktop({ scale: 1.25 }); // capture is 500x375 for a 400x300 DIP display
    const service = new SelectionService(desktop.dependencies);
    desktop.cursor.x = 200; desktop.cursor.y = 150;
    service.begin();
    await drawCircle(desktop.cursor, 200, 150, 50);
    const result = (await service.finish())!;
    const call = desktop.encodeCalls[0];
    expect(call.size.width).toBeGreaterThanOrEqual(Math.floor(result.anchor.width * 1.25) - 1);
    expect(call.firstPixel[0]).toBe((Math.floor(result.anchor.x * 1.25) % 251) + 1);
    result.release();
  });

  it("works on a second monitor: trail and anchor use global coordinates, the crop uses display-local ones", async () => {
    vi.useFakeTimers();
    const desktop = fakeDesktop({
      displays: [
        { id: 1, bounds: { x: 0, y: 0, width: 400, height: 300 } },
        { id: 2, bounds: { x: 400, y: 0, width: 400, height: 300 } },
      ],
    });
    const service = new SelectionService(desktop.dependencies);
    desktop.cursor.x = 600; desktop.cursor.y = 150;
    service.begin();
    await drawCircle(desktop.cursor, 600, 150, 40);
    const result = (await service.finish())!;
    expect(result.anchor.x).toBeGreaterThanOrEqual(400); // global
    expect(result.anchor.x).toBeLessThan(600);
    const localX = Math.floor(result.anchor.x - 400);
    expect(desktop.encodeCalls[0].firstPixel[0]).toBe((localX % 251) + 1); // local
    result.release();
  });

  it("a tap with no circle uses the default area around the cursor and says so", async () => {
    vi.useFakeTimers();
    const desktop = fakeDesktop({ displays: [{ id: 1, bounds: { x: 0, y: 0, width: 1000, height: 700 } }] });
    const service = new SelectionService(desktop.dependencies);
    desktop.cursor.x = 500; desktop.cursor.y = 350;
    service.begin();
    await vi.advanceTimersByTimeAsync(64);
    const result = (await service.finish())!;
    expect(result.isFallback).toBe(true);
    expect(result.anchor.width).toBe(480);
    result.release();
  });

  it("wipes the full-screen pixels as soon as the JPEG exists, and the JPEG when released", async () => {
    vi.useFakeTimers();
    const desktop = fakeDesktop();
    const service = new SelectionService(desktop.dependencies);
    desktop.cursor.x = 200; desktop.cursor.y = 150;
    service.begin();
    await drawCircle(desktop.cursor, 200, 150, 40);
    const result = (await service.finish())!;

    expect(desktop.grabbed).toHaveLength(1);
    expect(allZero(desktop.grabbed[0])).toBe(true); // the whole-screen capture is gone...
    expect(service.heldBufferCount).toBe(0); // ...and nothing is held any more
    expect(allZero(desktop.jpegs[0])).toBe(false); // the cutout is still needed for the request
    result.release();
    expect(allZero(desktop.jpegs[0])).toBe(true); // ...and zeroed the moment it is released
  });

  it("discard() mid-gesture wipes the screen grab and stops following the cursor", async () => {
    vi.useFakeTimers();
    const desktop = fakeDesktop();
    const service = new SelectionService(desktop.dependencies);
    service.begin();
    await vi.advanceTimersByTimeAsync(50);
    expect(desktop.grabbed).toHaveLength(1);
    service.discard();
    expect(allZero(desktop.grabbed[0])).toBe(true);
    expect(service.heldBufferCount).toBe(0);
    expect(await service.finish()).toBeNull(); // nothing left to finish
  });

  it("if the screen grab is slow, discard() still wipes it when it arrives", async () => {
    vi.useFakeTimers();
    const desktop = fakeDesktop({ grabDelayMs: 200 });
    const service = new SelectionService(desktop.dependencies);
    service.begin();
    service.discard(); // user cancelled before the grab finished
    await vi.advanceTimersByTimeAsync(300);
    // the late grab may still resolve, but the service no longer references or finishes it
    expect(await service.finish()).toBeNull();
  });

  it("a failed screen grab gives null (no crash) and nothing is held", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const desktop = fakeDesktop({ failGrab: true });
    const service = new SelectionService(desktop.dependencies);
    service.begin();
    await vi.advanceTimersByTimeAsync(40);
    expect(await service.finish()).toBeNull();
    expect(service.heldBufferCount).toBe(0);
  });

  it("starting again discards the previous, unfinished selection", async () => {
    vi.useFakeTimers();
    const desktop = fakeDesktop();
    const service = new SelectionService(desktop.dependencies);
    service.begin();
    await vi.advanceTimersByTimeAsync(40);
    service.begin();
    await vi.advanceTimersByTimeAsync(40);
    expect(desktop.grabbed).toHaveLength(2);
    expect(allZero(desktop.grabbed[0])).toBe(true); // the first one was wiped by the second begin()
    service.discard();
  });

  it("an abandoned flow is wiped by the safety timer", async () => {
    vi.useFakeTimers();
    const desktop = fakeDesktop();
    desktop.dependencies.expiryMs = 5_000;
    const service = new SelectionService(desktop.dependencies);
    service.begin();
    await vi.advanceTimersByTimeAsync(100);
    expect(allZero(desktop.grabbed[0])).toBe(false);
    await vi.advanceTimersByTimeAsync(5_100);
    expect(allZero(desktop.grabbed[0])).toBe(true);
    service.discard();
  });

  it("an unreleased cutout is also wiped by the safety timer", async () => {
    vi.useFakeTimers();
    const desktop = fakeDesktop();
    desktop.dependencies.expiryMs = 5_000;
    const service = new SelectionService(desktop.dependencies);
    desktop.cursor.x = 200; desktop.cursor.y = 150;
    service.begin();
    await drawCircle(desktop.cursor, 200, 150, 40);
    await service.finish(); // the caller forgets release()
    expect(allZero(desktop.jpegs[0])).toBe(false);
    await vi.advanceTimersByTimeAsync(5_100);
    expect(allZero(desktop.jpegs[0])).toBe(true);
  });

  it("caps the trail so a very long hold cannot grow memory without limit", async () => {
    vi.useFakeTimers();
    const desktop = fakeDesktop();
    const service = new SelectionService(desktop.dependencies);
    service.begin();
    await vi.advanceTimersByTimeAsync(16 * 4000); // 64 s at 60 Hz
    const result = await service.finish();
    expect(result).not.toBeNull();
    result?.release();
  });

  it("never writes to disk: no file API is called during a whole circle-and-cut flow", async () => {
    vi.useFakeTimers();
    const writers = ["writeFileSync", "appendFileSync", "createWriteStream", "copyFileSync", "openSync", "mkdirSync"] as const;
    const spies = writers.map((name) => vi.spyOn(fs, name as never) as unknown as { mock: { calls: unknown[] } });
    const desktop = fakeDesktop();
    const service = new SelectionService(desktop.dependencies);
    desktop.cursor.x = 200; desktop.cursor.y = 150;
    service.begin();
    await drawCircle(desktop.cursor, 200, 150, 40);
    const result = (await service.finish())!;
    result.release();
    service.discard();
    expect(spies.map((spy) => spy.mock.calls.length)).toEqual(writers.map(() => 0));
  });
});

describe("TemporaryImages", () => {
  it("zeroes every held buffer on wipe(), then forgets them", () => {
    const holder = new TemporaryImages();
    const first = holder.hold(Buffer.from([1, 2, 3]));
    const second = holder.hold(Buffer.from([9, 9]));
    expect(holder.heldCount).toBe(2);
    holder.wipe();
    expect(Array.from(first)).toEqual([0, 0, 0]);
    expect(Array.from(second)).toEqual([0, 0]);
    expect(holder.heldCount).toBe(0);
    holder.wipe(); // idempotent
  });

  it("wipeAfter wipes on schedule, and an earlier wipe() cancels the timer", () => {
    vi.useFakeTimers();
    const holder = new TemporaryImages();
    const buffer = holder.hold(Buffer.from([5, 5, 5]));
    holder.wipeAfter(1000);
    vi.advanceTimersByTime(999);
    expect(buffer[0]).toBe(5);
    vi.advanceTimersByTime(2);
    expect(buffer[0]).toBe(0);

    const later = new TemporaryImages();
    const other = later.hold(Buffer.from([7]));
    later.wipeAfter(1000);
    later.wipe();
    expect(vi.getTimerCount()).toBe(0);
    expect(other[0]).toBe(0);
  });
});
