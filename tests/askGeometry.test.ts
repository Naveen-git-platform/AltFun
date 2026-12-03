import { describe, expect, it } from "vitest";
import { BYTES_PER_PIXEL, cropBitmap, sizeForUpload } from "../src/main/ask/bitmap";
import { fitInside, selectionFromTrail, toPixelRect } from "../src/main/ask/lasso";
import { placePopup } from "../src/main/ask/placement";

const display = { width: 1536, height: 864 };

/** Points of a circle of radius r around (cx, cy). */
const circle = (cx: number, cy: number, r: number, steps = 40) =>
  Array.from({ length: steps }, (_, index) => {
    const angle = (index / steps) * Math.PI * 2;
    return { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r };
  });

describe("selectionFromTrail", () => {
  it("cuts out the bounding box of a drawn circle, plus a margin so the circle's edge is included", () => {
    const selection = selectionFromTrail(circle(500, 400, 100), display)!;
    expect(selection.isFallback).toBe(false);
    // the circle spans 400..600 x 300..500; the cutout must contain all of it
    expect(selection.rect.x).toBeLessThanOrEqual(400);
    expect(selection.rect.y).toBeLessThanOrEqual(300);
    expect(selection.rect.x + selection.rect.width).toBeGreaterThanOrEqual(600);
    expect(selection.rect.y + selection.rect.height).toBeGreaterThanOrEqual(500);
    // ...but not wildly more: margin is 8% (16 px each side for a 200 px loop), never less than 12 px
    expect(selection.rect.width).toBeLessThan(260);
  });

  it("works for any shape: an L-shaped squiggle is just its bounding box", () => {
    const squiggle = [{ x: 100, y: 100 }, { x: 100, y: 300 }, { x: 400, y: 300 }];
    const { rect } = selectionFromTrail(squiggle, display)!;
    expect(rect.x).toBeLessThanOrEqual(100);
    expect(rect.x + rect.width).toBeGreaterThanOrEqual(400);
    expect(rect.y + rect.height).toBeGreaterThanOrEqual(300);
  });

  it("a tap or tiny movement (no real circle) cuts a default area centred on the cursor", () => {
    const selection = selectionFromTrail([{ x: 700, y: 400 }, { x: 703, y: 402 }], display)!;
    expect(selection.isFallback).toBe(true);
    expect(selection.rect.width).toBe(480);
    expect(selection.rect.height).toBe(320);
    const centreX = selection.rect.x + selection.rect.width / 2;
    expect(Math.abs(centreX - 703)).toBeLessThan(1);
  });

  it("keeps the cutout fully on screen when the circle is near an edge", () => {
    const { rect } = selectionFromTrail(circle(20, 20, 80), display)!;
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    const far = selectionFromTrail(circle(1520, 850, 60), display)!.rect;
    expect(far.x + far.width).toBeLessThanOrEqual(display.width);
    expect(far.y + far.height).toBeLessThanOrEqual(display.height);
  });

  it("grows a too-thin selection (a straight underline) to a readable minimum", () => {
    const { rect } = selectionFromTrail([{ x: 300, y: 500 }, { x: 600, y: 502 }], display)!;
    expect(rect.height).toBeGreaterThanOrEqual(96);
    expect(rect.width).toBeGreaterThanOrEqual(300);
  });

  it("a path bigger than the screen is clamped to the screen", () => {
    const { rect } = selectionFromTrail([{ x: -500, y: -500 }, { x: 5000, y: 5000 }], display)!;
    expect(rect).toEqual({ x: 0, y: 0, width: display.width, height: display.height });
  });

  it("returns null for an empty trail and ignores non-finite points", () => {
    expect(selectionFromTrail([], display)).toBeNull();
    expect(selectionFromTrail([{ x: Number.NaN, y: 1 }, { x: 1, y: Number.POSITIVE_INFINITY }], display)).toBeNull();
    const withBad = selectionFromTrail([{ x: Number.NaN, y: 5 }, ...circle(300, 300, 50)], display)!;
    expect(withBad.isFallback).toBe(false);
  });
});

describe("fitInside / toPixelRect", () => {
  it("fitInside shifts a rectangle in and shrinks one that is too big", () => {
    expect(fitInside({ x: -10, y: 700, width: 200, height: 300 }, display)).toEqual({ x: 0, y: 564, width: 200, height: 300 });
    expect(fitInside({ x: 0, y: 0, width: 9999, height: 9999 }, display)).toEqual({ x: 0, y: 0, ...display });
  });

  it("toPixelRect scales DIP to physical pixels (125% display) and never leaves the bitmap", () => {
    const pixelSize = { width: 1920, height: 1080 };
    expect(toPixelRect({ x: 100, y: 50, width: 200, height: 100 }, 1.25, pixelSize)).toEqual({ x: 125, y: 62, width: 250, height: 126 });
    const edge = toPixelRect({ x: 1400, y: 800, width: 500, height: 500 }, 1.25, pixelSize);
    expect(edge.x + edge.width).toBeLessThanOrEqual(1920);
    expect(edge.y + edge.height).toBeLessThanOrEqual(1080);
    expect(edge.width).toBeGreaterThan(0);
  });
});

describe("cropBitmap", () => {
  /** A 6x4 BGRA bitmap where pixel (x, y) is [x, y, 100, 255]. */
  const makeBitmap = () => {
    const bitmap = Buffer.alloc(6 * 4 * BYTES_PER_PIXEL);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) bitmap.set([x, y, 100, 255], (y * 6 + x) * BYTES_PER_PIXEL);
    return bitmap;
  };

  it("copies exactly the requested pixels, row by row", () => {
    const cropped = cropBitmap(makeBitmap(), { width: 6, height: 4 }, { x: 2, y: 1, width: 3, height: 2 });
    expect(cropped.length).toBe(3 * 2 * BYTES_PER_PIXEL);
    const pixel = (x: number, y: number) => Array.from(cropped.subarray((y * 3 + x) * 4, (y * 3 + x) * 4 + 4));
    expect(pixel(0, 0)).toEqual([2, 1, 100, 255]);
    expect(pixel(2, 0)).toEqual([4, 1, 100, 255]);
    expect(pixel(0, 1)).toEqual([2, 2, 100, 255]);
    expect(pixel(2, 1)).toEqual([4, 2, 100, 255]);
  });

  it("returns a NEW buffer: wiping the crop must not touch the source, and vice versa", () => {
    const source = makeBitmap();
    const cropped = cropBitmap(source, { width: 6, height: 4 }, { x: 0, y: 0, width: 2, height: 2 });
    cropped.fill(0);
    expect(source[0]).toBe(0); // pixel (0,0) is legitimately [0,0,...]
    expect(source[(1 * 6 + 5) * 4]).toBe(5); // an untouched pixel is intact
  });

  it("rejects an out-of-range rectangle and a bitmap smaller than it claims", () => {
    expect(() => cropBitmap(makeBitmap(), { width: 6, height: 4 }, { x: 5, y: 0, width: 3, height: 1 })).toThrow(/outside/);
    expect(() => cropBitmap(makeBitmap(), { width: 6, height: 4 }, { x: -1, y: 0, width: 1, height: 1 })).toThrow(/outside/);
    expect(() => cropBitmap(makeBitmap(), { width: 6, height: 4 }, { x: 0, y: 0, width: 0, height: 1 })).toThrow(/outside/);
    expect(() => cropBitmap(Buffer.alloc(8), { width: 6, height: 4 }, { x: 0, y: 0, width: 1, height: 1 })).toThrow(/smaller/);
  });
});

describe("sizeForUpload", () => {
  it("scales down so the longest edge is at most the limit, keeping the aspect ratio", () => {
    expect(sizeForUpload({ width: 2560, height: 1280 })).toEqual({ width: 1280, height: 640 });
    expect(sizeForUpload({ width: 600, height: 3000 })).toEqual({ width: 256, height: 1280 });
  });
  it("never upscales", () => {
    expect(sizeForUpload({ width: 300, height: 200 })).toEqual({ width: 300, height: 200 });
  });
});

describe("placePopup", () => {
  const work = { x: 0, y: 0, width: 1536, height: 824 };
  const popup = { width: 420, height: 320 };

  it("prefers the right of the circled area, aligned to its top", () => {
    expect(placePopup({ x: 100, y: 200, width: 300, height: 150 }, popup, work)).toEqual({ x: 412, y: 200 });
  });

  it("goes to the left when there is no room on the right", () => {
    const position = placePopup({ x: 1200, y: 200, width: 300, height: 150 }, popup, work);
    expect(position.x).toBe(1200 - 12 - 420);
  });

  it("never covers the circled area when it can avoid it, and always stays inside the work area", () => {
    for (const anchor of [
      { x: 0, y: 0, width: 200, height: 100 },
      { x: 1300, y: 700, width: 200, height: 100 },
      { x: 600, y: 300, width: 400, height: 200 },
      { x: 0, y: 0, width: 1536, height: 824 }, // the whole screen was circled
    ]) {
      const { x, y } = placePopup(anchor, popup, work);
      expect(x).toBeGreaterThanOrEqual(work.x);
      expect(y).toBeGreaterThanOrEqual(work.y);
      expect(x + popup.width).toBeLessThanOrEqual(work.x + work.width);
      expect(y + popup.height).toBeLessThanOrEqual(work.y + work.height);
    }
    const p = placePopup({ x: 100, y: 200, width: 300, height: 150 }, popup, work);
    const overlaps = p.x < 400 && p.x + 420 > 100 && p.y < 350 && p.y + 320 > 200;
    expect(overlaps).toBe(false);
  });

  it("with no anchor, uses the bottom-right corner", () => {
    expect(placePopup(null, popup, work)).toEqual({ x: 1536 - 420 - 24, y: 824 - 320 - 24 });
  });

  it("respects a work area that does not start at the origin (second monitor / taskbar on top)", () => {
    const second = { x: 1920, y: 40, width: 1280, height: 680 };
    const { x, y } = placePopup({ x: 2000, y: 100, width: 200, height: 100 }, popup, second);
    expect(x).toBeGreaterThanOrEqual(1920);
    expect(y).toBeGreaterThanOrEqual(40);
  });
});
