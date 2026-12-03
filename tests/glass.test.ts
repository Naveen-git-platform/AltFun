import { describe, expect, it } from "vitest";
import { glassWindowOptions, SOLID_BACKGROUND, supportsAcrylic, windowsBuild } from "../src/main/glass";

describe("glass window decision", () => {
  it("reads the build number from the Windows version", () => {
    expect(windowsBuild("10.0.26300")).toBe(26300);
    expect(windowsBuild("10.0.19045")).toBe(19045);
    expect(windowsBuild("nonsense")).toBe(0);
    expect(windowsBuild("")).toBe(0);
  });

  it("acrylic from Windows 11 22H2 (build 22621) on, never before, never off Windows", () => {
    expect(supportsAcrylic("10.0.22621", "win32")).toBe(true);
    expect(supportsAcrylic("10.0.26300", "win32")).toBe(true);
    expect(supportsAcrylic("10.0.22000", "win32")).toBe(false); // Windows 11 21H2
    expect(supportsAcrylic("10.0.19045", "win32")).toBe(false); // Windows 10
    expect(supportsAcrylic("10.0.26300", "darwin")).toBe(false);
    expect(supportsAcrylic("garbage", "win32")).toBe(false);
  });

  it("glass windows are transparent with the acrylic material; the fallback keeps the solid dark background", () => {
    expect(glassWindowOptions(true)).toEqual({ backgroundColor: "#00000000", backgroundMaterial: "acrylic" });
    expect(glassWindowOptions(false)).toEqual({ backgroundColor: SOLID_BACKGROUND });
    expect(glassWindowOptions(false)).not.toHaveProperty("backgroundMaterial");
  });
});
