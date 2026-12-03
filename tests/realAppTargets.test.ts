import { describe, expect, it } from "vitest";
import { selectTargets, sizeClass, stableTargets, type UiaElement } from "../src/main/devtools/realAppTargets";

const element = (name: string, x: number, y: number, width: number, height: number, type = "Button"): UiaElement => ({ name, type, x, y, width, height });
const options = { app: "Notepad", scaleFactor: 1.25, displaySize: { width: 1536, height: 864 }, limit: 6 };

describe("sizeClass", () => {
  it("buckets by the shorter side", () => {
    expect(sizeClass({ width: 200, height: 20 })).toBe("small");
    expect(sizeClass({ width: 20, height: 200 })).toBe("small");
    expect(sizeClass({ width: 100, height: 40 })).toBe("medium");
    expect(sizeClass({ width: 300, height: 90 })).toBe("large");
  });
});

describe("selectTargets", () => {
  it("converts physical pixels to device-independent pixels", () => {
    const [target] = selectTargets([element("Save", 250, 125, 100, 50)], options);
    expect(target.rect).toEqual({ x: 200, y: 100, width: 80, height: 40 });
    expect(target.question).toBe('Where is "Save"?');
  });

  it("drops names that appear more than once, since they have two right answers", () => {
    const targets = selectTargets([element("Close", 10, 10, 40, 40), element("close", 100, 10, 40, 40), element("Open", 200, 10, 40, 40)], options);
    expect(targets.map((target) => target.id)).toEqual(["Notepad:Open"]);
  });

  it("drops unreadable, empty, over-long and quote-containing names", () => {
    const names = ["", "   ", "x", "", "y".repeat(41), 'say "hi"', "line\nbreak ok?", "Fine name"];
    const targets = selectTargets(names.map((name, index) => element(name, 10 + index * 60, 10, 40, 40)), options);
    expect(targets.map((target) => target.id)).toEqual(["Notepad:line break ok?", "Notepad:Fine name"]);
  });

  it("drops controls that are tiny, off the display, or fill most of it", () => {
    const targets = selectTargets(
      [
        element("Tiny", 10, 10, 5, 5),
        element("Off right", 1900, 10, 100, 40),
        element("Off left", -50, 10, 100, 40),
        element("Whole", 0, 0, 1900, 1000),
        element("Good", 100, 100, 100, 40),
      ],
      options,
    );
    expect(targets.map((target) => target.id)).toEqual(["Notepad:Good"]);
  });

  it("covers all three size classes and respects the limit", () => {
    const elements: UiaElement[] = [];
    for (let index = 0; index < 20; index++) elements.push(element(`small ${index}`, 10 + index * 5, 10 + index * 12, 60, 25));
    for (let index = 0; index < 20; index++) elements.push(element(`medium ${index}`, 300, 10 + index * 14, 120, 60));
    for (let index = 0; index < 20; index++) elements.push(element(`large ${index}`, 600, 10 + index * 14, 300, 140));
    const targets = selectTargets(elements, { ...options, limit: 9 });
    expect(targets).toHaveLength(9);
    for (const cls of ["small", "medium", "large"]) expect(targets.filter((target) => target.group === `Notepad/${cls}`)).toHaveLength(3);
    expect(new Set(targets.map((target) => target.id)).size).toBe(9);
  });

  it("fills up from the other classes when one class has few members", () => {
    const elements = [element("only small", 10, 10, 60, 20), ...Array.from({ length: 10 }, (_, index) => element(`medium ${index}`, 300, 10 + index * 50, 120, 60))];
    const targets = selectTargets(elements, { ...options, limit: 6 });
    expect(targets).toHaveLength(6);
    expect(targets.filter((target) => target.group.endsWith("small"))).toHaveLength(1);
  });

  it("honours a display that does not start at the origin", () => {
    const [target] = selectTargets([element("Right", 3000, 100, 100, 50)], { ...options, scaleFactor: 1, displayOrigin: { x: 1920, y: 0 }, displaySize: { width: 1280, height: 720 } });
    expect(target.rect.x).toBe(1080);
  });

  it("returns nothing when nothing qualifies", () => {
    expect(selectTargets([], options)).toEqual([]);
  });
});

describe("stableTargets", () => {
  const before = selectTargets([element("Save", 250, 125, 100, 50), element("Open", 500, 125, 100, 50)], options);

  it("keeps controls that did not move and drops ones that moved or vanished", () => {
    const after = [element("Save", 250, 125, 100, 50), element("Open", 560, 125, 100, 50)];
    expect(stableTargets(before, after, 1.25).map((target) => target.id)).toEqual(["Notepad:Save"]);
    expect(stableTargets(before, [element("Save", 250, 125, 100, 50)], 1.25).map((target) => target.id)).toEqual(["Notepad:Save"]);
  });

  it("tolerates a pixel or two of jitter", () => {
    expect(stableTargets(before, [element("Save", 252, 126, 100, 50), element("Open", 500, 125, 100, 50)], 1.25)).toHaveLength(2);
  });
});
