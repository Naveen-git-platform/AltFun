import type { Rectangle } from "../../shared/geometry";
import type { Target } from "./pointScoring";

/**
 * Turns what Windows UI Automation reports about a real app window into measurement targets.
 * Pure (no Electron, no PowerShell) so the selection rules are unit tested.
 *
 * Fairness rules: a target must be unambiguous (its name appears once in the window), readable
 * (a short, printable name), visible, and big enough to be a real control. Without them the
 * measurement would blame the model for questions no person could answer either.
 */

/** One control as UI Automation reports it, in PHYSICAL pixels. */
export interface UiaElement {
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type SizeClass = "small" | "medium" | "large";

/** By the shorter side of the control in device-independent pixels: small is icon / menu-word sized. */
export function sizeClass(rect: Pick<Rectangle, "width" | "height">): SizeClass {
  const shorter = Math.min(rect.width, rect.height);
  if (shorter < 32) return "small";
  if (shorter < 64) return "medium";
  return "large";
}

const MIN_NAME = 2;
const MAX_NAME = 40;
const MIN_SIDE_PX = 8;

function usableName(name: string): string | null {
  const clean = name.replace(/\s+/g, " ").trim();
  if (clean.length < MIN_NAME || clean.length > MAX_NAME) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f"]/.test(clean)) return null; // control characters and quotes break the question
  if (!/[\p{L}\p{N}]/u.test(clean)) return null; // glyph-only names (icon fonts) are not something a person would ask for
  return clean;
}

export interface SelectOptions {
  app: string;
  /** Physical pixels per device-independent pixel (Windows display scaling, 1.25 = 125%). */
  scaleFactor: number;
  /** Where the display starts in device-independent pixels (0,0 for the main one). */
  displayOrigin?: { x: number; y: number };
  displaySize: { width: number; height: number };
  limit: number;
}

/** Picks up to `limit` fair targets, spread evenly over the three size classes and over the window. */
export function selectTargets(elements: UiaElement[], options: SelectOptions): Target[] {
  const origin = options.displayOrigin ?? { x: 0, y: 0 };

  // Names must be unique in the window, or "where is X?" has two right answers.
  const counts = new Map<string, number>();
  for (const element of elements) {
    const name = usableName(element.name);
    if (name) counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);
  }

  const candidates: Array<{ name: string; type: string; rect: Rectangle; sizeClass: SizeClass }> = [];
  for (const element of elements) {
    const name = usableName(element.name);
    if (!name || counts.get(name.toLowerCase()) !== 1) continue;
    const rect: Rectangle = {
      x: element.x / options.scaleFactor - origin.x,
      y: element.y / options.scaleFactor - origin.y,
      width: element.width / options.scaleFactor,
      height: element.height / options.scaleFactor,
    };
    if (element.width < MIN_SIDE_PX || element.height < MIN_SIDE_PX) continue;
    // Entirely on this display, and not a container that fills most of it.
    if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > options.displaySize.width || rect.y + rect.height > options.displaySize.height) continue;
    if (rect.width * rect.height > 0.4 * options.displaySize.width * options.displaySize.height) continue;
    candidates.push({ name, type: element.type, rect, sizeClass: sizeClass(rect) });
  }

  const byClass: Record<SizeClass, typeof candidates> = { small: [], medium: [], large: [] };
  for (const candidate of candidates) byClass[candidate.sizeClass].push(candidate);
  for (const list of Object.values(byClass)) list.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);

  // Evenly spaced picks from each class, taking turns so a class with few members is still represented.
  const picks = new Map<SizeClass, typeof candidates>();
  const perClass = Math.ceil(options.limit / 3);
  for (const [cls, list] of Object.entries(byClass) as Array<[SizeClass, typeof candidates]>) {
    const take = Math.min(perClass, list.length);
    const chosen: typeof candidates = [];
    for (let index = 0; index < take; index++) chosen.push(list[Math.floor(((index + 0.5) * list.length) / take)]);
    picks.set(cls, chosen);
  }

  const result: Target[] = [];
  for (let round = 0; result.length < options.limit; round++) {
    let added = false;
    for (const cls of ["small", "medium", "large"] as SizeClass[]) {
      const next = picks.get(cls)?.[round];
      if (next && result.length < options.limit) {
        result.push({
          id: `${options.app}:${next.name}`,
          group: `${options.app}/${next.sizeClass}`,
          question: `Where is "${next.name}"?`,
          rect: next.rect,
        });
        added = true;
      }
    }
    if (!added) break;
  }

  // A class with few members leaves room: top up from what is left, evenly spaced through the window.
  if (result.length < options.limit) {
    const used = new Set(result.map((target) => target.id));
    const leftover = candidates
      .filter((candidate) => !used.has(`${options.app}:${candidate.name}`))
      .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
    const take = Math.min(options.limit - result.length, leftover.length);
    for (let index = 0; index < take; index++) {
      const next = leftover[Math.floor(((index + 0.5) * leftover.length) / take)];
      result.push({ id: `${options.app}:${next.name}`, group: `${options.app}/${next.sizeClass}`, question: `Where is "${next.name}"?`, rect: next.rect });
    }
  }
  return result;
}

/** Keeps only the targets whose control did not move between two readings (the screen was steady while it was captured). */
export function stableTargets(targets: Target[], after: UiaElement[], scaleFactor: number, displayOrigin = { x: 0, y: 0 }, tolerancePx = 3): Target[] {
  return targets.filter((target) => {
    const name = target.question.slice('Where is "'.length, -'"?'.length);
    const match = after.find((element) => (usableName(element.name) ?? "") === name);
    if (!match) return false;
    const x = match.x / scaleFactor - displayOrigin.x;
    const y = match.y / scaleFactor - displayOrigin.y;
    return (
      Math.abs(x - target.rect.x) <= tolerancePx &&
      Math.abs(y - target.rect.y) <= tolerancePx &&
      Math.abs(match.width / scaleFactor - target.rect.width) <= tolerancePx &&
      Math.abs(match.height / scaleFactor - target.rect.height) <= tolerancePx
    );
  });
}
