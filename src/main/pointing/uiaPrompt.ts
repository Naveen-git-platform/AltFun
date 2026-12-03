import type { UiaSnapshot } from "./uiaProtocol";

/** About 2,000 words of list at most: enough for a busy window, never enough to drown the question. */
const MAX_LIST_CHARACTERS = 7000;

const oneLine = (text: string) => text.replace(/[\r\n\t]+/g, " ").replace(/"/g, "'").trim();

/**
 * The numbered list of controls and text that goes in front of the user's question, so the model can answer
 * "[TARGET:7:save]" and the arrow lands exactly on control number 7 as Windows reports it.
 * Returns null when there is nothing useful to list.
 */
export function elementListBlock(snapshot: UiaSnapshot | null, maxCharacters: number = MAX_LIST_CHARACTERS): string | null {
  if (!snapshot || snapshot.elements.length === 0) return null;
  const lines: string[] = [];
  const title = oneLine(snapshot.window.title).slice(0, 100);
  lines.push(`the front window is "${title}". its controls and text, read from windows (use these numbers in [TARGET:number], never invent one):`);
  let used = lines[0].length;
  for (const element of snapshot.elements) {
    const line = `${element.id}. ${element.type}: ${oneLine(element.name)}`;
    if (used + line.length + 1 > maxCharacters) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}
