import type { Point, Rectangle, Size } from "../../shared/geometry";

/**
 * Where the answer pop-up should appear: next to the circled area, never on top of it
 * (the user wants to see both), and always fully inside the screen's usable area.
 * Preference order: to the right, to the left, below, above; if none fits, the best
 * fit is clamped into the work area.
 */
const GAP_PX = 12;

export function placePopup(anchor: Rectangle | null, popup: Size, workArea: Rectangle): Point {
  const clampX = (x: number) => Math.min(Math.max(x, workArea.x), workArea.x + workArea.width - popup.width);
  const clampY = (y: number) => Math.min(Math.max(y, workArea.y), workArea.y + workArea.height - popup.height);

  if (!anchor) {
    // No known target: bottom-right corner, where notifications live.
    return { x: clampX(workArea.x + workArea.width - popup.width - 24), y: clampY(workArea.y + workArea.height - popup.height - 24) };
  }

  const rightOfAnchor = anchor.x + anchor.width + GAP_PX;
  if (rightOfAnchor + popup.width <= workArea.x + workArea.width) {
    return { x: rightOfAnchor, y: clampY(anchor.y) };
  }
  const leftOfAnchor = anchor.x - GAP_PX - popup.width;
  if (leftOfAnchor >= workArea.x) {
    return { x: leftOfAnchor, y: clampY(anchor.y) };
  }
  const belowAnchor = anchor.y + anchor.height + GAP_PX;
  if (belowAnchor + popup.height <= workArea.y + workArea.height) {
    return { x: clampX(anchor.x), y: belowAnchor };
  }
  const aboveAnchor = anchor.y - GAP_PX - popup.height;
  if (aboveAnchor >= workArea.y) {
    return { x: clampX(anchor.x), y: aboveAnchor };
  }
  return { x: clampX(rightOfAnchor), y: clampY(anchor.y) };
}
