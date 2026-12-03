import { describe, expect, it } from "vitest";
import { captureLabel, matchSources, orderCursorFirst, thumbnailBoxEdge, type DisplayLike } from "../src/main/displayPlan";
import { refineByZoom, type PixelFrame } from "../src/main/pointing/zoomRefine";
import type { ScreenCapture } from "../src/main/capture";
import type { ChatProvider } from "../src/main/providers/types";
import { fitLongestEdge, screenshotPointToDisplayLocal } from "../src/shared/geometry";
import { makeHarness } from "./helpers/companionHarness";

/**
 * No second monitor was available to test on, so these tests describe real layouts as data and
 * check the logic that handles them. They prove the arithmetic and the numbering, NOT that Windows
 * reports displays this way on any particular machine: that needs the hardware (see `npm run displaytest`).
 */
const display = (id: number, x: number, y: number, width: number, height: number, scaleFactor = 1): DisplayLike => ({
  id,
  bounds: { x, y, width, height },
  scaleFactor,
});

const LAYOUTS: Record<string, DisplayLike[]> = {
  "single laptop (125%)": [display(1, 0, 0, 1536, 864, 1.25)],
  "monitor to the right, mixed scaling": [display(1, 0, 0, 1920, 1080, 1), display(2, 1920, 0, 1707, 960, 1.5)],
  "monitor to the LEFT (negative x)": [display(1, 0, 0, 1920, 1080, 1), display(2, -1280, 0, 1280, 720, 1)],
  "monitor ABOVE (negative y)": [display(1, 0, 0, 1920, 1080, 1), display(2, 0, -1080, 1920, 1080, 1)],
  "portrait monitor offset upward": [display(1, 0, 0, 1920, 1080, 1), display(2, 1920, -420, 1080, 1920, 1)],
  "4K at 200% beside two others": [display(1, 0, 0, 1920, 1080, 2), display(2, 1920, 0, 1920, 1080, 1), display(3, -1366, 200, 1366, 768, 1)],
};

/** What capture.ts builds for a layout, with the cursor on the given display (pure parts only). */
function buildCaptures(layout: DisplayLike[], cursorId: number, droppedIds: number[] = []): ScreenCapture[] {
  const ordered = orderCursorFirst(layout, cursorId);
  const sources = layout.filter((d) => !droppedIds.includes(d.id)).map((d) => ({ display_id: String(d.id) }));
  const matched = matchSources(ordered, layout, sources);
  return matched.map(({ display: d }, index) => {
    const size = fitLongestEdge(d.bounds, 1280);
    return {
      display: { id: d.id },
      jpegBase64: "JPEG",
      screenshotWidth: size.width,
      screenshotHeight: size.height,
      displayBounds: { ...d.bounds },
      isCursorScreen: d.id === cursorId,
      label: captureLabel(index, matched.length, d.id === cursorId),
    } as unknown as ScreenCapture;
  });
}

describe("orderCursorFirst", () => {
  const layout = LAYOUTS["4K at 200% beside two others"];
  it("puts the cursor's display first and keeps the others in order", () => {
    expect(orderCursorFirst(layout, 2).map((d) => d.id)).toEqual([2, 1, 3]);
    expect(orderCursorFirst(layout, 3).map((d) => d.id)).toEqual([3, 1, 2]);
    expect(orderCursorFirst(layout, 1).map((d) => d.id)).toEqual([1, 2, 3]);
  });
  it("does not change the order for an unknown cursor display, and does not mutate its input", () => {
    const copy = [...layout];
    expect(orderCursorFirst(layout, 99).map((d) => d.id)).toEqual([1, 2, 3]);
    expect(layout).toEqual(copy);
  });
});

describe("matchSources", () => {
  const displays = LAYOUTS["4K at 200% beside two others"];
  it("pairs by display id even when the sources arrive in another order", () => {
    const sources = [{ display_id: "3" }, { display_id: "1" }, { display_id: "2" }];
    expect(matchSources(displays, displays, sources).map((pair) => [pair.display.id, pair.source.display_id])).toEqual([[1, "1"], [2, "2"], [3, "3"]]);
  });
  it("falls back to the operating system's order when the driver reports empty ids", () => {
    const sources = [{ display_id: "" }, { display_id: "" }, { display_id: "" }];
    const ordered = orderCursorFirst(displays, 3); // cursor on the third display
    const pairs = matchSources(ordered, displays, sources);
    // display 3 is third in the OS order, so it gets the THIRD source, not the first
    expect(pairs.map((pair) => [pair.display.id, sources.indexOf(pair.source)])).toEqual([[3, 2], [1, 0], [2, 1]]);
  });
  it("drops a display that has no source before anything is numbered", () => {
    const sources = [{ display_id: "1" }, { display_id: "3" }];
    expect(matchSources(displays, displays, sources).map((pair) => pair.display.id)).toEqual([1, 3]);
  });
  it("never gives one display another display's screenshot when its own is missing", () => {
    const sources = [{ display_id: "1" }, { display_id: "3" }]; // display 2 has none, and sits at index 1
    const pairs = matchSources(displays, displays, sources);
    expect(pairs.map((pair) => pair.source.display_id)).toEqual(["1", "3"]);
    expect(new Set(pairs.map((pair) => pair.source)).size).toBe(pairs.length); // no source used twice
  });
});

describe("captureLabel", () => {
  it("names a lone cursor screen plainly, and numbers several screens from 1", () => {
    expect(captureLabel(0, 1, true)).toBe("user's screen (cursor is here)");
    expect(captureLabel(0, 2, true)).toBe("screen 1 of 2 - cursor is on this screen (primary focus)");
    expect(captureLabel(1, 2, false)).toBe("screen 2 of 2 - secondary screen");
  });
});

describe("thumbnailBoxEdge", () => {
  it("is the normal screenshot size when full-resolution pixels are not wanted", () => {
    expect(thumbnailBoxEdge(LAYOUTS["4K at 200% beside two others"], 1280, false)).toBe(1280);
  });
  it("reaches the largest PHYSICAL edge (DIP times scaling) when they are", () => {
    expect(thumbnailBoxEdge(LAYOUTS["4K at 200% beside two others"], 1280, true)).toBe(3840);
    expect(thumbnailBoxEdge(LAYOUTS["monitor to the right, mixed scaling"], 1280, true)).toBe(2561); // 1707 x 1.5 = 2560.5, rounded
  });
  it("never goes below the screenshot size for small displays", () => {
    expect(thumbnailBoxEdge([display(1, 0, 0, 800, 600)], 1280, true)).toBe(1280);
  });
});

describe("geometry on unusual displays", () => {
  it("a portrait display keeps its aspect ratio in the screenshot and maps back exactly", () => {
    const size = fitLongestEdge({ width: 1080, height: 1920 });
    expect(size).toEqual({ width: 720, height: 1280 });
    expect(screenshotPointToDisplayLocal({ x: 360, y: 640 }, size, { width: 1080, height: 1920 })).toEqual({ x: 540, y: 960 });
  });
});

describe("the arrow lands on the right monitor, whatever the layout", () => {
  // Where on the screen the model's box centre is, as fractions of the screenshot.
  const SPOTS = [
    { fx: 0.5, fy: 0.5 },
    { fx: 0.1, fy: 0.9 },
    { fx: 0.95, fy: 0.05 },
  ];

  for (const [name, layout] of Object.entries(LAYOUTS)) {
    for (const cursor of layout) {
      it(`${name}: cursor on display ${cursor.id}`, async () => {
        const captures = buildCaptures(layout, cursor.id);
        for (const [index, shot] of captures.entries()) {
          for (const { fx, fy } of SPOTS) {
            const harness = makeHarness({ captures });
            const centreX = Math.round(fx * 1000);
            const centreY = Math.round(fy * 1000);
            // a tiny box (so the target counts as small) centred on the spot, on screen N
            harness.setChatReply(
              `there. [BOX:${centreY - 1},${centreX - 1},${centreY + 1},${centreX + 1}:thing:screen${index + 1}]`,
            );
            await harness.companion.handleUserUtterance("where");

            expect(harness.points).toHaveLength(1);
            const { displayId, command } = harness.points[0];
            expect(displayId).toBe(shot.display.id); // the display the label said
            expect(command.x).toBeCloseTo(fx * shot.displayBounds.width, 5);
            expect(command.y).toBeCloseTo(fy * shot.displayBounds.height, 5);
            // display-local: always inside that display, never a global coordinate
            expect(command.x).toBeGreaterThanOrEqual(0);
            expect(command.x).toBeLessThanOrEqual(shot.displayBounds.width);
            expect(command.y).toBeGreaterThanOrEqual(0);
            expect(command.y).toBeLessThanOrEqual(shot.displayBounds.height);
          }
        }
      });
    }
  }

  it("when a display could not be captured, the remaining screens are renumbered so :screen2 is still correct", async () => {
    const layout = LAYOUTS["4K at 200% beside two others"];
    const captures = buildCaptures(layout, 1, [2]); // display 2 failed to capture
    expect(captures.map((shot) => shot.display.id)).toEqual([1, 3]);
    expect(captures[1].label).toBe("screen 2 of 2 - secondary screen");
    const harness = makeHarness({ captures });
    harness.setChatReply("over there. [BOX:499,499,501,501:thing:screen2]");
    await harness.companion.handleUserUtterance("where");
    expect(harness.points[0].displayId).toBe(3); // the model's "screen 2" is display 3, as labelled
  });
});

describe("the close-up on unusual displays", () => {
  const chatAnswering = (reply: string): ChatProvider => ({ id: "gemini", modelName: "fake", isConfigured: () => true, streamChat: async () => reply });
  const encode = (_bitmap: Buffer, size: { width: number; height: number }) => ({ jpeg: Buffer.from("J"), width: size.width, height: size.height });

  it("works at a non-integer scale on a portrait display placed at a negative y", async () => {
    // 1080x1920 DIP at 150% = 1620x2880 physical pixels, sitting at (1920, -420)
    const bounds = { x: 1920, y: -420, width: 1080, height: 1920 };
    const frame: PixelFrame = { bitmap: Buffer.alloc(1620 * 2880 * 4), width: 1620, height: 2880 };
    const coarse = { x: 1920 + 540, y: -420 + 960 };
    const point = await refineByZoom({ chat: chatAnswering("[BOX:400,400,600,600:x]"), frame, displayBounds: bounds, coarse, question: "q", encodeJpeg: encode });
    expect(point?.x).toBeCloseTo(coarse.x, 5);
    expect(point?.y).toBeCloseTo(coarse.y, 5);
  });

  it("the crop of a display smaller than the usual crop stays inside it", async () => {
    const bounds = { x: -400, y: 100, width: 400, height: 300 }; // smaller than the 520x340 crop
    const frame: PixelFrame = { bitmap: Buffer.alloc(400 * 300 * 4), width: 400, height: 300 };
    const point = await refineByZoom({
      chat: chatAnswering("[BOX:0,0,1000,1000:x]"), frame, displayBounds: bounds, coarse: { x: -200, y: 250 }, question: "q", encodeJpeg: encode,
    });
    // the crop is the whole display, so its centre is the display's centre
    expect(point).toEqual({ x: -200, y: 250 });
  });
});
