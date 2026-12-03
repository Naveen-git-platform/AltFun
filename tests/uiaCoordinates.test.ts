import { describe, expect, it } from "vitest";
import { physicalRectToDisplayLocal, type ScreenLike } from "../src/main/pointing/uiaCoordinates";

interface FakeDisplay {
  id: number;
  /** DIP bounds. */
  bounds: { x: number; y: number; width: number; height: number };
  scale: number;
  /** Physical pixel origin of this display. */
  physicalOrigin: { x: number; y: number };
}

/** A fake Windows desktop: each display has its own scale factor and a physical origin. */
function fakeScreen(displays: FakeDisplay[]): ScreenLike {
  const displayOfPhysical = (point: { x: number; y: number }) =>
    displays.find((display) => point.x >= display.physicalOrigin.x && point.x < display.physicalOrigin.x + display.bounds.width * display.scale && point.y >= display.physicalOrigin.y && point.y < display.physicalOrigin.y + display.bounds.height * display.scale) ?? displays[0];
  return {
    screenToDipPoint: (point) => {
      const display = displayOfPhysical(point);
      return {
        x: display.bounds.x + (point.x - display.physicalOrigin.x) / display.scale,
        y: display.bounds.y + (point.y - display.physicalOrigin.y) / display.scale,
      };
    },
    getDisplayNearestPoint: (point) =>
      displays.find((display) => point.x >= display.bounds.x && point.x < display.bounds.x + display.bounds.width && point.y >= display.bounds.y && point.y < display.bounds.y + display.bounds.height) ?? displays[0],
  };
}

describe("physicalRectToDisplayLocal", () => {
  it("one display at 125%: physical pixels become DIPs", () => {
    const screen = fakeScreen([{ id: 1, bounds: { x: 0, y: 0, width: 1536, height: 864 }, scale: 1.25, physicalOrigin: { x: 0, y: 0 } }]);
    expect(physicalRectToDisplayLocal(screen, { x: 250, y: 125, width: 125, height: 50 })).toEqual({
      displayId: 1,
      rect: { x: 200, y: 100, width: 100, height: 40 },
    });
  });

  it("a second display to the right (different scale, own origin) is found and made display-local", () => {
    const screen = fakeScreen([
      { id: 1, bounds: { x: 0, y: 0, width: 1536, height: 864 }, scale: 1.25, physicalOrigin: { x: 0, y: 0 } },
      { id: 2, bounds: { x: 1536, y: 0, width: 1920, height: 1080 }, scale: 1, physicalOrigin: { x: 1920, y: 0 } },
    ]);
    const result = physicalRectToDisplayLocal(screen, { x: 1920 + 100, y: 50, width: 80, height: 30 });
    expect(result.displayId).toBe(2);
    expect(result.rect).toEqual({ x: 100, y: 50, width: 80, height: 30 }); // 100 px into display 2
  });

  it("a monitor to the LEFT (negative origin) still gives non-negative display-local coordinates", () => {
    const screen = fakeScreen([
      { id: 5, bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, scale: 1, physicalOrigin: { x: -1920, y: 0 } },
      { id: 1, bounds: { x: 0, y: 0, width: 1536, height: 864 }, scale: 1.25, physicalOrigin: { x: 0, y: 0 } },
    ]);
    const result = physicalRectToDisplayLocal(screen, { x: -1000, y: 200, width: 100, height: 20 });
    expect(result.displayId).toBe(5);
    expect(result.rect).toEqual({ x: 920, y: 200, width: 100, height: 20 });
  });

  it("the display is chosen by the centre of the rectangle, not its corner", () => {
    const screen = fakeScreen([
      { id: 1, bounds: { x: 0, y: 0, width: 1000, height: 800 }, scale: 1, physicalOrigin: { x: 0, y: 0 } },
      { id: 2, bounds: { x: 1000, y: 0, width: 1000, height: 800 }, scale: 1, physicalOrigin: { x: 1000, y: 0 } },
    ]);
    expect(physicalRectToDisplayLocal(screen, { x: 950, y: 10, width: 200, height: 20 }).displayId).toBe(2); // centre at 1050
    expect(physicalRectToDisplayLocal(screen, { x: 850, y: 10, width: 200, height: 20 }).displayId).toBe(1); // centre at 950
  });
});
