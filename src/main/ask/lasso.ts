import type { Point, Rectangle, Size } from "../../shared/geometry";

/**
 * Turns the path the cursor drew while the user "circled" something into the
 * rectangle to cut out. Pure maths, all in display-local device-independent pixels.
 *
 * The user does not need to draw a perfect circle: we take the bounding box of the
 * whole path (so a circle, a rectangle, a squiggle or an underline all work), add a
 * little margin so the circle's own edge and nearby context are included, and make
 * sure the result is neither microscopic nor off-screen.
 */
export interface SelectionOptions {
  /** Margin around the path, as a fraction of its size (never less than minMarginPx). */
  marginFraction: number;
  minMarginPx: number;
  /** A selection smaller than this on either side is grown to it (a model can't read a 10 px crop). */
  minSidePx: number;
  /** A path smaller than this on BOTH sides is "no real circle": use a default crop around the cursor. */
  tinyPathPx: number;
  /** Size of the default crop used when no real circle was drawn. */
  fallbackSize: Size;
}

export const DEFAULT_SELECTION_OPTIONS: SelectionOptions = {
  marginFraction: 0.08,
  minMarginPx: 12,
  minSidePx: 96,
  tinyPathPx: 24,
  fallbackSize: { width: 480, height: 320 },
};

export interface Selection {
  /** The area to cut out, display-local, inside the display. */
  rect: Rectangle;
  /** True when the path was too small to be a circle, so a default area around the cursor was used. */
  isFallback: boolean;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/** Moves/shrinks a rectangle so it lies fully inside [0,width] x [0,height]. */
export function fitInside(rect: Rectangle, bounds: Size): Rectangle {
  const width = Math.min(rect.width, bounds.width);
  const height = Math.min(rect.height, bounds.height);
  return {
    x: clamp(rect.x, 0, bounds.width - width),
    y: clamp(rect.y, 0, bounds.height - height),
    width,
    height,
  };
}

export function selectionFromTrail(
  trail: readonly Point[],
  displaySize: Size,
  options: SelectionOptions = DEFAULT_SELECTION_OPTIONS,
): Selection | null {
  const points = trail.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (points.length === 0) return null;

  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const point of points) {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  const pathWidth = right - left;
  const pathHeight = bottom - top;

  // No real loop (a tap, or barely any movement): cut a default area centred on where the cursor is.
  if (pathWidth < options.tinyPathPx && pathHeight < options.tinyPathPx) {
    const last = points[points.length - 1];
    return {
      isFallback: true,
      rect: fitInside(
        {
          x: last.x - options.fallbackSize.width / 2,
          y: last.y - options.fallbackSize.height / 2,
          width: options.fallbackSize.width,
          height: options.fallbackSize.height,
        },
        displaySize,
      ),
    };
  }

  const marginX = Math.max(options.minMarginPx, pathWidth * options.marginFraction);
  const marginY = Math.max(options.minMarginPx, pathHeight * options.marginFraction);
  let rect: Rectangle = {
    x: left - marginX,
    y: top - marginY,
    width: pathWidth + 2 * marginX,
    height: pathHeight + 2 * marginY,
  };

  // Grow (around the centre) a too-thin selection, e.g. a straight underline.
  if (rect.width < options.minSidePx) {
    rect = { ...rect, x: rect.x - (options.minSidePx - rect.width) / 2, width: options.minSidePx };
  }
  if (rect.height < options.minSidePx) {
    rect = { ...rect, y: rect.y - (options.minSidePx - rect.height) / 2, height: options.minSidePx };
  }

  return { isFallback: false, rect: fitInside(rect, displaySize) };
}

/** Scales a display-local DIP rectangle to integer pixels of the full-resolution capture. */
export function toPixelRect(rect: Rectangle, scaleFactor: number, pixelSize: Size): Rectangle {
  const x = clamp(Math.floor(rect.x * scaleFactor), 0, pixelSize.width - 1);
  const y = clamp(Math.floor(rect.y * scaleFactor), 0, pixelSize.height - 1);
  const right = clamp(Math.ceil((rect.x + rect.width) * scaleFactor), x + 1, pixelSize.width);
  const bottom = clamp(Math.ceil((rect.y + rect.height) * scaleFactor), y + 1, pixelSize.height);
  return { x, y, width: right - x, height: bottom - y };
}
