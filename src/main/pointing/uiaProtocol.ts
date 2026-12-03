/**
 * Pure helpers for the UI Automation element map: decode what the helper printed, and choose which
 * elements are worth showing the model. No Electron, no processes, so everything here is unit tested.
 */
export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UiaElement {
  /** 1-based, in reading order; the model refers to elements by this number. */
  id: number;
  name: string;
  /** UI Automation control type: Button, MenuItem, Text, ... */
  type: string;
  /** Physical screen pixels (what UI Automation reports for a DPI-aware process). */
  rect: PixelRect;
}

export interface UiaSnapshot {
  /** Title and rectangle of the window the elements belong to. */
  window: { title: string; rect: PixelRect };
  elements: UiaElement[];
}

/** Control types a person can click or read; interactive ones come first when the list must be cut. */
const INTERACTIVE_TYPES = new Set(["Button", "MenuItem", "TabItem", "ListItem", "Hyperlink", "CheckBox", "RadioButton", "ComboBox", "TreeItem", "SplitButton", "Edit"]);

const fromBase64 = (text: unknown): string => (typeof text === "string" ? Buffer.from(text, "base64").toString("utf8") : "");

interface RawElement {
  b?: unknown;
  t?: unknown;
  x?: unknown;
  y?: unknown;
  w?: unknown;
  h?: unknown;
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Turns one helper "RESULT {...}" payload into a snapshot, or null when it is an error or has no window. */
export function decodeSnapshot(payload: unknown, maxElements = 150): UiaSnapshot | null {
  if (!payload || typeof payload !== "object") return null;
  const raw = payload as { window?: unknown; elements?: unknown; error?: unknown };
  if (raw.error || !raw.window || typeof raw.window !== "object") return null;
  const window = raw.window as { b?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown };
  if (![window.x, window.y, window.w, window.h].every(isNumber)) return null;
  const windowRect: PixelRect = { x: window.x as number, y: window.y as number, width: window.w as number, height: window.h as number };

  // PowerShell turns a one-item array into a bare object; accept both.
  const list: RawElement[] = Array.isArray(raw.elements) ? (raw.elements as RawElement[]) : raw.elements ? [raw.elements as RawElement] : [];
  const decoded: Array<Omit<UiaElement, "id">> = [];
  for (const item of list) {
    if (![item.x, item.y, item.w, item.h].every(isNumber)) continue;
    const name = fromBase64(item.b).replace(/\s+/g, " ").trim();
    if (!name || typeof item.t !== "string") continue;
    decoded.push({ name, type: item.t, rect: { x: item.x as number, y: item.y as number, width: item.w as number, height: item.h as number } });
  }
  return { window: { title: fromBase64(window.b), rect: windowRect }, elements: chooseElements(decoded, windowRect, maxElements) };
}

/**
 * Keeps the elements worth showing and numbers them in reading order (top to bottom, then left to right).
 *  - drops repeats (same name at the same place), things as big as the whole window, and sliver-sized things;
 *  - when there are more than `max`, interactive controls are kept before plain text, larger before smaller.
 */
export function chooseElements(candidates: Array<Omit<UiaElement, "id">>, windowRect: PixelRect, max: number): UiaElement[] {
  const windowArea = Math.max(1, windowRect.width * windowRect.height);
  const seen = new Set<string>();
  const kept: Array<Omit<UiaElement, "id">> = [];
  for (const candidate of candidates) {
    const { rect } = candidate;
    if (rect.width < 4 || rect.height < 4) continue;
    if ((rect.width * rect.height) / windowArea > 0.6) continue; // a container, not a target
    const key = `${candidate.name}|${candidate.type}|${Math.round(rect.x / 4)}|${Math.round(rect.y / 4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(candidate);
  }

  const priority = (element: Omit<UiaElement, "id">) => (INTERACTIVE_TYPES.has(element.type) ? 1 : 0);
  const chosen =
    kept.length <= max
      ? kept
      : [...kept]
          .sort((a, b) => priority(b) - priority(a) || b.rect.width * b.rect.height - a.rect.width * a.rect.height)
          .slice(0, max);

  return chosen
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)
    .map((element, index) => ({ ...element, name: element.name.slice(0, 120), id: index + 1 }));
}

/** Physical-pixel rectangles from a `find` result; anything malformed is ignored. */
export function decodeRects(payload: unknown, max = 8): PixelRect[] {
  if (!payload || typeof payload !== "object") return [];
  const raw = payload as { rects?: unknown; error?: unknown };
  if (raw.error) return [];
  const list = Array.isArray(raw.rects) ? raw.rects : raw.rects ? [raw.rects] : [];
  const rects: PixelRect[] = [];
  for (const item of list as Array<{ x?: unknown; y?: unknown; w?: unknown; h?: unknown }>) {
    if (![item?.x, item?.y, item?.w, item?.h].every(isNumber)) continue;
    rects.push({ x: item.x as number, y: item.y as number, width: item.w as number, height: item.h as number });
    if (rects.length >= max) break;
  }
  return rects;
}
