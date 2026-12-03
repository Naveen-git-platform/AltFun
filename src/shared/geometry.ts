/**
 * Pure geometry used by both the main process (mapping the model's pixel
 * coordinates onto a real display) and the overlay renderer (flight animation).
 * Nothing here touches Electron so it can be unit tested directly.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rectangle extends Point, Size {}

/** Longest edge of the screenshot we send to the model, in pixels. */
export const SCREENSHOT_MAX_EDGE_PIXELS = 1280;

/**
 * Scales a display down so its longest edge is `maxEdge`, preserving aspect
 * ratio. Displays already smaller than `maxEdge` are scaled up to it, matching
 * the reference product's behaviour (it always renders the long edge at 1280).
 */
export function fitLongestEdge(size: Size, maxEdge: number = SCREENSHOT_MAX_EDGE_PIXELS): Size {
  const aspectRatio = size.width / size.height;
  if (size.width >= size.height) {
    return { width: maxEdge, height: Math.round(maxEdge / aspectRatio) };
  }
  return { width: Math.round(maxEdge * aspectRatio), height: maxEdge };
}

/**
 * Converts a coordinate in screenshot pixel space (top-left origin) to the
 * display-local coordinate in device-independent pixels (also top-left origin,
 * so unlike macOS there is no Y flip on Windows).
 *
 * The input is clamped to the screenshot first: models occasionally return a
 * coordinate a few pixels outside the image.
 */
export function screenshotPointToDisplayLocal(
  screenshotPoint: Point,
  screenshotSize: Size,
  displayBounds: Size,
): Point {
  const clampedX = Math.max(0, Math.min(screenshotPoint.x, screenshotSize.width));
  const clampedY = Math.max(0, Math.min(screenshotPoint.y, screenshotSize.height));
  return {
    x: clampedX * (displayBounds.width / screenshotSize.width),
    y: clampedY * (displayBounds.height / screenshotSize.height),
  };
}

export interface FlightPlan {
  durationSeconds: number;
  controlPoint: Point;
}

/**
 * Plans the arc the buddy flies along: a quadratic bezier whose control point
 * is the midpoint lifted upward. Longer flights take longer (0.6s to 1.4s) and
 * arc higher (capped at 80px).
 */
export function planFlight(start: Point, end: Point): FlightPlan {
  const distance = Math.hypot(end.x - start.x, end.y - start.y);
  const durationSeconds = Math.min(Math.max(distance / 800, 0.6), 1.4);
  const arcHeight = Math.min(distance * 0.2, 80);
  return {
    durationSeconds,
    controlPoint: {
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2 - arcHeight,
    },
  };
}

/** Position on the quadratic bezier at progress `t` in [0, 1]. */
export function bezierPosition(start: Point, control: Point, end: Point, t: number): Point {
  const inverse = 1 - t;
  return {
    x: inverse * inverse * start.x + 2 * inverse * t * control.x + t * t * end.x,
    y: inverse * inverse * start.y + 2 * inverse * t * control.y + t * t * end.y,
  };
}

/**
 * Rotation in degrees that makes an upward-pointing triangle face along the
 * bezier's direction of travel at progress `t`.
 */
export function bezierHeadingDegrees(start: Point, control: Point, end: Point, t: number): number {
  const inverse = 1 - t;
  const tangentX = 2 * inverse * (control.x - start.x) + 2 * t * (end.x - control.x);
  const tangentY = 2 * inverse * (control.y - start.y) + 2 * t * (end.y - control.y);
  // atan2 is 0deg for rightward motion; the triangle's tip points up at 0deg.
  return (Math.atan2(tangentY, tangentX) * 180) / Math.PI + 90;
}

/** Centre of a 0-1000 normalised box, in the pixels of a screenshot of the given size. */
export function boxCentreInPixels(
  box: { ymin: number; xmin: number; ymax: number; xmax: number },
  screenshot: Size,
): Point {
  return {
    x: (((box.xmin + box.xmax) / 2) / 1000) * screenshot.width,
    y: (((box.ymin + box.ymax) / 2) / 1000) * screenshot.height,
  };
}
