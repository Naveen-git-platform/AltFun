import { describe, expect, it } from "vitest";
import { highlightRects, padAndClamp } from "../src/shared/highlightGeometry";
import type { UiaMapPort } from "../src/main/companion";
import type { UiaSnapshot } from "../src/main/pointing/uiaProtocol";
import { makeHarness } from "./helpers/companionHarness";

const VIEWPORT = { width: 1000, height: 800 };

describe("padAndClamp / highlightRects", () => {
  it("grows a rectangle by the padding on every side", () => {
    expect(padAndClamp({ x: 100, y: 100, width: 50, height: 20 }, 4, VIEWPORT)).toEqual({ x: 96, y: 96, width: 58, height: 28 });
  });

  it("keeps the glow inside the screen when the control touches an edge", () => {
    expect(padAndClamp({ x: 0, y: 0, width: 50, height: 20 }, 4, VIEWPORT)).toEqual({ x: 0, y: 0, width: 54, height: 24 });
    expect(padAndClamp({ x: 970, y: 790, width: 30, height: 10 }, 4, VIEWPORT)).toEqual({ x: 966, y: 786, width: 34, height: 14 });
  });

  it("drops rectangles that are outside the screen or collapsed (nothing visible to draw)", () => {
    expect(padAndClamp({ x: 2000, y: 100, width: 50, height: 20 }, 4, VIEWPORT)).toBeNull();
    expect(highlightRects([{ x: 10, y: 10, width: 0, height: 0 }], VIEWPORT, 0)).toEqual([]);
  });

  it("ignores non-numbers and caps the count (a phrase over many lines is a handful of rectangles, never hundreds)", () => {
    const rects = Array.from({ length: 50 }, (_, index) => ({ x: 10, y: 10 + index * 12, width: 100, height: 10 }));
    expect(highlightRects(rects, VIEWPORT, 4, 8)).toHaveLength(8);
    expect(highlightRects([{ x: NaN, y: 1, width: 5, height: 5 }, { x: 10, y: 10, width: 40, height: 20 }], VIEWPORT)).toHaveLength(1);
  });
});

const SNAPSHOT: UiaSnapshot = {
  window: { title: "Notes", rect: { x: 0, y: 0, width: 1000, height: 800 } },
  elements: [
    { id: 1, name: "File", type: "MenuItem", rect: { x: 10, y: 10, width: 40, height: 20 } },
    { id: 2, name: "Save", type: "Button", rect: { x: 100, y: 10, width: 60, height: 24 } },
  ],
};

/** Physical pixels equal DIPs here; displays 1 and 2 split at x = 1000. */
function fakeUia(found: Array<{ x: number; y: number; width: number; height: number }> = []): UiaMapPort {
  return {
    snapshot: async () => SNAPSHOT,
    findText: async () => found,
    toDisplayLocal: (rect) => {
      const displayId = rect.x + rect.width / 2 >= 1000 ? 2 : 1;
      return { displayId, rect: { ...rect, x: displayId === 2 ? rect.x - 1000 : rect.x } };
    },
  };
}

describe("Companion: the highlight that goes with an exact answer", () => {
  it("[TARGET] glows around exactly that control and flies the arrow to its centre", async () => {
    const harness = makeHarness({ uiaMap: fakeUia() });
    harness.setChatReply("it's the save button. [TARGET:2:save]");
    await harness.companion.handleUserUtterance("where is save");
    expect(harness.highlights).toEqual([{ displayId: 1, rects: [{ x: 100, y: 10, width: 60, height: 24 }] }]);
    expect(harness.points[0].command).toMatchObject({ x: 130, y: 22, label: "save" });
  });

  it("[HIGHLIGHT] glows around every line the words span (one display), arrow at the first", async () => {
    const lines = [
      { x: 300, y: 100, width: 200, height: 18 },
      { x: 20, y: 118, width: 120, height: 18 },
    ];
    const harness = makeHarness({ uiaMap: fakeUia(lines) });
    harness.setChatReply('there. [HIGHLIGHT:"two line phrase":phrase]');
    await harness.companion.handleUserUtterance("where");
    expect(harness.highlights).toEqual([{ displayId: 1, rects: lines }]);
    expect(harness.points[0].command).toMatchObject({ x: 400, y: 109 });
  });

  it("words that span two displays glow only on the display where the arrow lands", async () => {
    const harness = makeHarness({ uiaMap: fakeUia([{ x: 100, y: 100, width: 50, height: 18 }, { x: 1100, y: 100, width: 50, height: 18 }]) });
    harness.setChatReply('there. [HIGHLIGHT:"split":x]');
    await harness.companion.handleUserUtterance("where");
    expect(harness.highlights).toHaveLength(1);
    expect(harness.highlights[0].displayId).toBe(1);
    expect(harness.highlights[0].rects).toHaveLength(1);
  });

  it("an invented control number draws no glow at all", async () => {
    const harness = makeHarness({ uiaMap: fakeUia() });
    harness.setChatReply("over there. [TARGET:77:ghost]");
    await harness.companion.handleUserUtterance("where");
    expect(harness.highlights).toEqual([]);
  });

  it("the old box answer draws no glow (it is only a guess, so it is not framed)", async () => {
    const harness = makeHarness({ uiaMap: fakeUia() });
    harness.setChatReply("it is there. [BOX:400,400,600,600:save button]");
    await harness.companion.handleUserUtterance("where is save");
    expect(harness.highlights).toEqual([]);
    expect(harness.points).toHaveLength(1);
  });

  it("a new question clears the previous glow", async () => {
    const harness = makeHarness({ uiaMap: fakeUia() });
    harness.setChatReply("ok. [TARGET:2:save]");
    await harness.companion.handleUserUtterance("where is save");
    const clearsBefore = harness.highlightClears.length;
    harness.companion.beginPushToTalk();
    expect(harness.highlightClears.length).toBeGreaterThan(clearsBefore);
  });
});
