import type { UiaSnapshot } from "../pointing/uiaProtocol";

/**
 * Where a [TARGET:n] answer lands: the centre of control n in physical screen pixels, or null when the
 * number is not in the list (the app then points nowhere rather than at a wrong control). Pure, so the
 * measurement harness and its tests use the same rule as the app.
 */
export function targetCentre(controls: UiaSnapshot | null, elementId: number | null): { x: number; y: number } | null {
  if (!controls || elementId === null) return null;
  const control = controls.elements.find((element) => element.id === elementId);
  if (!control) return null;
  return { x: control.rect.x + control.rect.width / 2, y: control.rect.y + control.rect.height / 2 };
}

/** How the model answered in the measurement, counted so the report can say how often it used the exact route. */
export interface ControlAnswerStats {
  asked: number;
  usedTarget: number;
  usedBox: number;
  inventedNumber: number;
  noAnswer: number;
}

export const emptyControlAnswerStats = (): ControlAnswerStats => ({ asked: 0, usedTarget: 0, usedBox: 0, inventedNumber: 0, noAnswer: 0 });
