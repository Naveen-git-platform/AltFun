import type { Rectangle } from "../../shared/geometry";
import type { Target } from "./pointScoring";

/**
 * A synthetic "app screen" with elements at KNOWN positions, for measuring pointing accuracy
 * without touching anything of the user's. The page is laid out by the browser; truth comes
 * from the DOM (`getBoundingClientRect`) after layout, so it is exact by construction.
 *
 * Elements deliberately span the sizes that matter: tiny icons, menu words, list rows,
 * buttons from large to very small, and single words in 12/16/24 px text.
 */
export interface PageTarget {
  id: string;
  group: string;
  question: string;
}

const ICONS: Array<{ id: string; glyph: string; name: string }> = [
  { id: "icon-gear", glyph: "⚙️", name: "gear" },
  { id: "icon-heart", glyph: "❤️", name: "heart" },
  { id: "icon-star", glyph: "⭐", name: "star" },
  { id: "icon-trash", glyph: "\u{1F5D1}️", name: "trash can" },
  { id: "icon-home", glyph: "\u{1F3E0}", name: "house" },
  { id: "icon-search", glyph: "\u{1F50D}", name: "magnifying glass" },
  { id: "icon-bell", glyph: "\u{1F514}", name: "bell" },
  { id: "icon-mail", glyph: "✉️", name: "envelope" },
];

const MENU = ["File", "Edit", "View", "Insert", "Format", "Tools", "Window", "Help"];
const SIDEBAR = ["Dashboard", "Inbox", "Projects", "Calendar", "Reports", "Invoices", "Archive"];

/** id, label, width, height, left %, top px */
const BUTTONS: Array<[string, string, number, number, number, number]> = [
  ["btn-export", "Export", 140, 44, 78, 130],
  ["btn-publish", "Publish", 120, 40, 44, 150],
  ["btn-share", "Share", 100, 36, 60, 300],
  ["btn-duplicate", "Duplicate", 100, 36, 30, 330],
  ["btn-undo", "Undo", 72, 28, 84, 420],
  ["btn-redo", "Redo", 72, 28, 48, 450],
  ["btn-apply", "Apply", 64, 26, 70, 560],
  ["btn-reset", "Reset", 64, 26, 36, 600],
];

/** font px, left %, top px, target words (each unique in the whole page) */
const PARAGRAPHS: Array<[number, number, number, string[]]> = [
  [12, 26, 680, ["quartz", "lantern", "marble"]],
  [16, 58, 640, ["harbor", "velvet", "copper", "meadow"]],
  [24, 26, 500, ["glacier", "ember", "orchard"]],
];

const FILLER = [
  "the", "report", "was", "written", "by", "a", "small", "team", "while", "they", "waited", "for", "new", "results", "from",
  "the", "field", "and", "each", "person", "added", "notes", "about", "what", "they", "had", "seen", "during", "the", "week",
];

function paragraphHtml(fontPx: number, words: string[]): string {
  // Interleave filler and target words so each target sits mid-sentence at a different place.
  const tokens: string[] = [];
  words.forEach((word, index) => {
    for (let i = 0; i < 7; i++) tokens.push(FILLER[(index * 7 + i) % FILLER.length]);
    tokens.push(`<span class="w" id="word-${word}">${word}</span>`);
  });
  for (let i = 0; i < 6; i++) tokens.push(FILLER[(i * 5) % FILLER.length]);
  return `<p style="font-size:${fontPx}px">${tokens.join(" ")}.</p>`;
}

export function buildTestPageHtml(): { html: string; targets: PageTarget[] } {
  const targets: PageTarget[] = [];

  const toolbar = ICONS.map((icon, index) => {
    targets.push({ id: icon.id, group: "icon-28px", question: `Where is the ${icon.name} icon in the toolbar at the top?` });
    return `<div class="icon" id="${icon.id}" style="left:${16 + index * 44}px">${icon.glyph}</div>`;
  }).join("");

  const menu = MENU.map((label, index) => {
    targets.push({ id: `menu-${label}`, group: "menu-14px", question: `Where is the "${label}" menu in the menu bar?` });
    return `<span class="menu" id="menu-${label}" style="left:${16 + index * 70}px">${label}</span>`;
  }).join("");

  const sidebar = SIDEBAR.map((label, index) => {
    targets.push({ id: `side-${label}`, group: "sidebar-row", question: `Where is the "${label}" item in the left sidebar?` });
    return `<div class="side" id="side-${label}" style="top:${100 + index * 30}px">${label}</div>`;
  }).join("");

  const buttons = BUTTONS.map(([id, label, width, height, leftPercent, top]) => {
    const group = height >= 40 ? "button-large" : height >= 34 ? "button-medium" : "button-small";
    targets.push({ id, group, question: `Where is the "${label}" button?` });
    return `<div class="btn" id="${id}" style="width:${width}px;height:${height}px;left:${leftPercent}%;top:${top}px;line-height:${height}px">${label}</div>`;
  }).join("");

  const paragraphs = PARAGRAPHS.map(([fontPx, leftPercent, top, words]) => {
    words.forEach((word) => targets.push({ id: `word-${word}`, group: `word-${fontPx}px`, question: `Where is the word "${word}" in the text?` }));
    return `<div class="para" style="left:${leftPercent}%;top:${top}px;width:${fontPx >= 24 ? 520 : 420}px">${paragraphHtml(fontPx, words)}</div>`;
  }).join("");

  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#ffffff;font-family:'Segoe UI',Arial,sans-serif;color:#1f2937;overflow:hidden">
<style>
  .bar { position:absolute; left:0; top:0; right:0; height:48px; background:#f3f4f6; border-bottom:1px solid #d1d5db }
  .icon { position:absolute; top:10px; width:28px; height:28px; text-align:center; line-height:28px; font-size:18px; border:1px solid #d1d5db; border-radius:6px; background:#fff }
  .menubar { position:absolute; left:0; top:52px; right:0; height:30px; background:#fafafa; border-bottom:1px solid #e5e7eb }
  .menu { position:absolute; top:57px; font-size:14px }
  .sidebar { position:absolute; left:0; top:92px; width:220px; bottom:0; background:#f9fafb; border-right:1px solid #e5e7eb }
  .side { position:absolute; left:0; width:219px; height:30px; line-height:30px; padding-left:16px; box-sizing:border-box; font-size:13px; border-bottom:1px solid #f0f0f0 }
  .btn { position:absolute; text-align:center; background:#2563eb; color:#fff; border-radius:6px; font-size:13px; box-sizing:border-box }
  .para { position:absolute; line-height:1.5 }
  .para p { margin:0 }
</style>
<div class="bar"></div>${toolbar}<div class="menubar"></div>${menu}<div class="sidebar"></div>${sidebar}${buttons}${paragraphs}
</body>`;
  return { html, targets };
}

/** Script run INSIDE the page: returns each target's box in page (= window DIP) coordinates. */
export const READ_TARGET_RECTS_SCRIPT = `(() => {
  const out = {};
  for (const element of document.querySelectorAll('[id]')) {
    const r = element.getBoundingClientRect();
    out[element.id] = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  return out;
})()`;

export function attachTruth(
  pageTargets: PageTarget[],
  rectsInPage: Record<string, Rectangle>,
  windowBounds: Rectangle,
): Target[] {
  return pageTargets.map((pageTarget) => {
    const rect = rectsInPage[pageTarget.id];
    if (!rect || rect.width <= 0 || rect.height <= 0) throw new Error(`Target ${pageTarget.id} has no measurable box.`);
    return {
      ...pageTarget,
      rect: { x: windowBounds.x + rect.x, y: windowBounds.y + rect.y, width: rect.width, height: rect.height },
    };
  });
}
