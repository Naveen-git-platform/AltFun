import { describe, expect, it } from "vitest";
import {
  bezierHeadingDegrees,
  bezierPosition,
  fitLongestEdge,
  planFlight,
  screenshotPointToDisplayLocal, boxCentreInPixels } from "../src/shared/geometry";

describe("fitLongestEdge", () => {
  it("scales a landscape display so the width is 1280", () => {
    expect(fitLongestEdge({ width: 2560, height: 1440 })).toEqual({ width: 1280, height: 720 });
    expect(fitLongestEdge({ width: 1920, height: 1080 })).toEqual({ width: 1280, height: 720 });
  });

  it("scales a portrait display so the height is 1280", () => {
    expect(fitLongestEdge({ width: 1080, height: 1920 })).toEqual({ width: 720, height: 1280 });
  });
});

describe("screenshotPointToDisplayLocal", () => {
  const screenshot = { width: 1280, height: 720 };
  const display = { width: 1920, height: 1080 };

  it("scales screenshot pixels to display pixels with no Y flip", () => {
    expect(screenshotPointToDisplayLocal({ x: 640, y: 360 }, screenshot, display)).toEqual({ x: 960, y: 540 });
    expect(screenshotPointToDisplayLocal({ x: 0, y: 0 }, screenshot, display)).toEqual({ x: 0, y: 0 });
  });

  it("clamps coordinates that fall outside the screenshot", () => {
    expect(screenshotPointToDisplayLocal({ x: 5000, y: -20 }, screenshot, display)).toEqual({ x: 1920, y: 0 });
  });
});

describe("planFlight", () => {
  it("clamps duration between 0.6s and 1.4s", () => {
    expect(planFlight({ x: 0, y: 0 }, { x: 10, y: 0 }).durationSeconds).toBe(0.6);
    expect(planFlight({ x: 0, y: 0 }, { x: 4000, y: 0 }).durationSeconds).toBe(1.4);
    expect(planFlight({ x: 0, y: 0 }, { x: 800, y: 0 }).durationSeconds).toBeCloseTo(1.0);
  });

  it("lifts the control point above the midpoint, capped at 80px", () => {
    const shortFlight = planFlight({ x: 0, y: 100 }, { x: 100, y: 100 });
    expect(shortFlight.controlPoint).toEqual({ x: 50, y: 100 - 20 });
    const longFlight = planFlight({ x: 0, y: 500 }, { x: 2000, y: 500 });
    expect(longFlight.controlPoint.y).toBe(500 - 80);
  });
});

describe("bezier helpers", () => {
  const start = { x: 0, y: 0 };
  const control = { x: 50, y: -40 };
  const end = { x: 100, y: 0 };

  it("starts and ends exactly on the endpoints", () => {
    expect(bezierPosition(start, control, end, 0)).toEqual(start);
    expect(bezierPosition(start, control, end, 1)).toEqual(end);
  });

  it("peaks at the apex halfway through", () => {
    expect(bezierPosition(start, control, end, 0.5)).toEqual({ x: 50, y: -20 });
  });

  it("faces right (90deg for an upward-pointing triangle) on a flat horizontal flight", () => {
    const flat = { x: 50, y: 0 };
    expect(bezierHeadingDegrees(start, flat, end, 0.5)).toBeCloseTo(90);
  });
});

describe("boxCentreInPixels", () => {
  it("converts a normalised 0-1000 box to its centre in screenshot pixels", () => {
    expect(boxCentreInPixels({ ymin: 400, xmin: 100, ymax: 600, xmax: 300 }, { width: 1280, height: 720 })).toEqual({ x: 256, y: 360 });
  });
  it("the corners of the screenshot map to the corners", () => {
    expect(boxCentreInPixels({ ymin: 0, xmin: 0, ymax: 0, xmax: 0 }, { width: 1280, height: 720 })).toEqual({ x: 0, y: 0 });
    expect(boxCentreInPixels({ ymin: 1000, xmin: 1000, ymax: 1000, xmax: 1000 }, { width: 1280, height: 720 })).toEqual({ x: 1280, y: 720 });
  });
});
