import { describe, expect, it } from "vitest";
import {
  LENIENT_MARGIN_PX,
  formatSummary,
  percentile,
  scoreAttempt,
  summarize,
  type Attempt,
  type Target,
} from "../src/main/devtools/pointScoring";

const target = (overrides: Partial<Target> = {}): Target => ({
  id: "t",
  group: "button",
  question: "where?",
  rect: { x: 100, y: 200, width: 80, height: 40 },
  ...overrides,
});
const attempt = (predicted: { x: number; y: number } | null, overrides: Partial<Attempt> = {}): Attempt => ({
  target: target(),
  predicted,
  latencyMs: 1000,
  ...overrides,
});

describe("scoreAttempt", () => {
  it("a point inside the box is a hit; the distance is measured from the centre", () => {
    const score = scoreAttempt(attempt({ x: 140, y: 220 })); // dead centre
    expect(score).toMatchObject({ answered: true, hit: true, lenientHit: true, distancePx: 0 });
    const edge = scoreAttempt(attempt({ x: 100, y: 200 })); // top-left corner counts as inside
    expect(edge.hit).toBe(true);
    expect(edge.distancePx).toBeCloseTo(Math.hypot(40, 20));
  });

  it("just outside the box is a lenient hit but not a hit; far outside is neither", () => {
    const near = scoreAttempt(attempt({ x: 100 - LENIENT_MARGIN_PX, y: 220 }));
    expect(near).toMatchObject({ hit: false, lenientHit: true });
    const far = scoreAttempt(attempt({ x: 100 - LENIENT_MARGIN_PX - 1, y: 220 }));
    expect(far).toMatchObject({ hit: false, lenientHit: false });
    expect(scoreAttempt(attempt({ x: 900, y: 900 })).lenientHit).toBe(false);
  });

  it("no usable point is 'not answered', never a hit", () => {
    expect(scoreAttempt(attempt(null))).toEqual({ answered: false, hit: false, lenientHit: false, distancePx: null, distanceInTargetRadii: null });
  });

  it("expresses the error in target radii (1.0 = on the edge of the shorter side)", () => {
    // shorter side 40 -> radius 20; 20 px from centre = 1.0
    expect(scoreAttempt(attempt({ x: 140, y: 240 })).distanceInTargetRadii).toBeCloseTo(1);
  });
});

describe("percentile", () => {
  it("interpolates, handles one value, and returns null for none", () => {
    expect(percentile([10, 20, 30, 40], 50)).toBe(25);
    expect(percentile([5], 90)).toBe(5);
    expect(percentile([], 50)).toBeNull();
    expect(percentile([1, 2, 3, 4, 5], 0)).toBe(1);
    expect(percentile([1, 2, 3, 4, 5], 100)).toBe(5);
  });
});

describe("summarize", () => {
  it("groups by bucket, adds an ALL row, and excludes failed calls from the rates", () => {
    const attempts: Attempt[] = [
      attempt({ x: 140, y: 220 }), // hit
      attempt({ x: 500, y: 500 }), // miss
      attempt(null), // not answered
      attempt({ x: 140, y: 220 }, { failure: "HTTP 429" }), // excluded entirely
      attempt({ x: 140, y: 220 }, { target: target({ group: "icon" }) }), // other group, hit
    ];
    const rows = summarize(attempts);
    const button = rows.find((row) => row.group === "button")!;
    expect(button.attempts).toBe(3);
    expect(button.hitRate).toBeCloseTo(1 / 3);
    expect(button.answeredRate).toBeCloseTo(2 / 3);
    const all = rows.find((row) => row.group === "ALL")!;
    expect(all.attempts).toBe(4);
    expect(all.hitRate).toBeCloseTo(2 / 4);
    expect(rows.find((row) => row.group === "icon")!.hitRate).toBe(1);
  });

  it("formats a readable table and mentions excluded failures", () => {
    const text = formatSummary("A / model", summarize([attempt({ x: 140, y: 220 })]), 2);
    expect(text).toContain("A / model");
    expect(text).toContain("button");
    expect(text).toContain("100%");
    expect(text).toContain("2 call(s) failed");
  });
});
