import type { Rectangle } from "../shared/geometry";

/**
 * The multi-monitor decisions behind a screen capture, as pure functions so every layout
 * (a second monitor to the left with negative coordinates, stacked, portrait, mixed scaling)
 * can be tested without owning that hardware. capture.ts feeds them Electron's displays.
 *
 * The rule they protect: the model is told "screen N", and `captures[N - 1]` must be exactly that
 * screen, otherwise the arrow lands on the wrong monitor.
 */
export interface DisplayLike {
  id: number;
  bounds: Rectangle;
  scaleFactor: number;
}

/** Cursor display first, the rest in the operating system's order. */
export function orderCursorFirst<D extends { id: number }>(displays: readonly D[], cursorDisplayId: number): D[] {
  return [...displays].sort((a, b) => {
    if (a.id === cursorDisplayId) return -1;
    if (b.id === cursorDisplayId) return 1;
    return 0;
  });
}

/**
 * Pairs every display with its capture source. A display with no source is dropped HERE, before
 * anything is numbered, so numbering never skips or shifts.
 *
 * Some Windows GPU/driver combinations return an EMPTY display_id; for those the source order
 * matches the operating system's display order (`allDisplays`). The order fallback applies only to
 * such sources: if a display's capture is simply missing, falling back by position would hand it a
 * DIFFERENT display's screenshot and put the arrow on the wrong monitor.
 */
export function matchSources<D extends { id: number }, S extends { display_id: string }>(
  ordered: readonly D[],
  allDisplays: readonly D[],
  sources: readonly S[],
): Array<{ display: D; source: S }> {
  return ordered.flatMap((display) => {
    const byId = sources.find((candidate) => candidate.display_id === String(display.id));
    const byPosition = sources[allDisplays.findIndex((candidate) => candidate.id === display.id)];
    const source = byId ?? (byPosition && byPosition.display_id === "" ? byPosition : undefined);
    return source ? [{ display, source }] : [];
  });
}

/** What the model is told about each screenshot. `index` is 0-based, `total` the number of screens sent. */
export function captureLabel(index: number, total: number, isCursorScreen: boolean): string {
  const screenNumber = index + 1;
  if (total === 1 && isCursorScreen) return "user's screen (cursor is here)";
  return isCursorScreen
    ? `screen ${screenNumber} of ${total} - cursor is on this screen (primary focus)`
    : `screen ${screenNumber} of ${total} - secondary screen`;
}

/**
 * Size of the square box asked of the screen grabber. When full-resolution pixels are wanted it
 * must reach the largest PHYSICAL edge of any display (DIP size times scaling), so a 4K display
 * next to a small one is not downscaled.
 */
export function thumbnailBoxEdge(displays: readonly DisplayLike[], maxEdge: number, retainPixels: boolean): number {
  if (!retainPixels) return maxEdge;
  const physicalEdges = displays.map((display) => Math.round(Math.max(display.bounds.width, display.bounds.height) * display.scaleFactor));
  return Math.max(maxEdge, ...physicalEdges);
}
