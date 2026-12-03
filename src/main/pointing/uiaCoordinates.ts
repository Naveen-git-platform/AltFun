import type { PixelRect } from "./uiaProtocol";

/** The slice of Electron's `screen` this needs; a fake in tests. */
export interface ScreenLike {
  /** Physical screen pixels to device-independent pixels (Windows only; handles mixed-DPI monitors). */
  screenToDipPoint(point: { x: number; y: number }): { x: number; y: number };
  getDisplayNearestPoint(point: { x: number; y: number }): { id: number; bounds: { x: number; y: number; width: number; height: number } };
}

export interface DisplayLocalRect {
  displayId: number;
  /** In that display's own device-independent pixels (what the overlay window uses). */
  rect: PixelRect;
}

/**
 * UI Automation reports PHYSICAL pixels over the whole virtual desktop; the overlay draws in each display's
 * own DIPs. This converts a rectangle by converting its two corners (so a display with a different scale
 * factor is handled by Windows itself) and picks the display that holds the centre.
 */
export function physicalRectToDisplayLocal(screen: ScreenLike, rect: PixelRect): DisplayLocalRect {
  const topLeft = screen.screenToDipPoint({ x: rect.x, y: rect.y });
  const bottomRight = screen.screenToDipPoint({ x: rect.x + rect.width, y: rect.y + rect.height });
  const dip = { x: topLeft.x, y: topLeft.y, width: bottomRight.x - topLeft.x, height: bottomRight.y - topLeft.y };
  const display = screen.getDisplayNearestPoint({ x: dip.x + dip.width / 2, y: dip.y + dip.height / 2 });
  return {
    displayId: display.id,
    rect: { x: dip.x - display.bounds.x, y: dip.y - display.bounds.y, width: dip.width, height: dip.height },
  };
}
