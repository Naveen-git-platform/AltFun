import { describe, expect, it } from "vitest";
import { auraTarget, easeToward } from "../src/shared/aura";

describe("auraTarget", () => {
  it("is off when idle, and off whenever it should not be shown on this display (paused, other monitor)", () => {
    expect(auraTarget("idle", 1, true)).toBe(0);
    for (const state of ["listening", "processing", "responding"] as const) expect(auraTarget(state, 1, false)).toBe(0);
  });

  it("listening follows the voice: a calm glow when quiet, full when loud, never outside 0..1", () => {
    expect(auraTarget("listening", 0, true)).toBe(0.5);
    expect(auraTarget("listening", 1, true)).toBe(1);
    expect(auraTarget("listening", 0.5, true)).toBeCloseTo(0.75, 5);
    expect(auraTarget("listening", 7, true)).toBe(1);
    expect(auraTarget("listening", -3, true)).toBe(0.5);
    expect(auraTarget("listening", Number.NaN, true)).toBe(0.5);
  });

  it("thinking and speaking are steady, and speaking is gentler than thinking", () => {
    expect(auraTarget("processing", 0, true)).toBe(0.7);
    expect(auraTarget("responding", 0, true)).toBe(0.55);
    expect(auraTarget("responding", 1, true)).toBe(0.55);
  });
});

describe("easeToward", () => {
  it("moves a fraction of the way and settles exactly on the target (no endless tiny steps)", () => {
    expect(easeToward(0, 1)).toBeCloseTo(0.12, 5);
    let value = 0;
    for (let step = 0; step < 200; step++) value = easeToward(value, 1);
    expect(value).toBe(1);
    let falling = 1;
    for (let step = 0; step < 200; step++) falling = easeToward(falling, 0);
    expect(falling).toBe(0);
  });
});
