/**
 * Pure geometry for the on-screen highlight: given the rectangles Windows reported for a control or for words,
 * decide what is drawn. Kept free of the DOM so it is unit tested.
 */
export interface HighlightRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Grows a rectangle by `padding` on every side and keeps it inside the viewport; null when nothing of it is visible. */
export function padAndClamp(rect: HighlightRect, padding: number, viewport: { width: number; height: number }): HighlightRect | null {
  const left = Math.max(0, rect.x - padding);
  const top = Math.max(0, rect.y - padding);
  const right = Math.min(viewport.width, rect.x + rect.width + padding);
  const bottom = Math.min(viewport.height, rect.y + rect.height + padding);
  if (right - left < 2 || bottom - top < 2) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * What to draw for a list of rectangles: finite numbers only, padded, clipped to the viewport, and at most
 * `max` of them (a phrase wrapping across many lines is still a handful of rectangles, never hundreds).
 */
export function highlightRects(rects: HighlightRect[], viewport: { width: number; height: number }, padding = 4, max = 8): HighlightRect[] {
  const drawn: HighlightRect[] = [];
  for (const rect of rects) {
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) continue;
    const padded = padAndClamp(rect, padding, viewport);
    if (padded) drawn.push(padded);
    if (drawn.length >= max) break;
  }
  return drawn;
}
