/**
 * Parsing for the tag the model appends to a reply when it wants the arrow to point.
 *
 * This is the one non-obvious protocol in the whole product: instead of tool calls or
 * structured output, the model is told (via the system prompt) to end its spoken reply
 * with a tag, and the app strips the tag before text-to-speech. Two forms are accepted:
 *
 *   [BOX:ymin,xmin,ymax,xmax:label:screenN]   preferred: the element's bounding box,
 *                                              normalised 0-1000 over the whole screenshot
 *                                              (Gemini's native format; measured far more
 *                                              accurate than pixel coordinates)
 *   [POINT:x,y:label:screenN]                  older form: a pixel coordinate in the screenshot
 *   [POINT:none]                               explicitly nothing to point at
 *
 * The tag must be the very last thing in the reply (trailing whitespace allowed).
 */

/** Bounding box normalised to 0-1000 across a screenshot. (0,0) is top-left, (1000,1000) bottom-right. */
export interface NormalisedBox {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export interface PointParseResult {
  /** The reply with the tag removed. This is what gets spoken. */
  spokenText: string;
  /** Pixel coordinate in the screenshot's own coordinate space (old [POINT] form), or null. */
  coordinate: { x: number; y: number } | null;
  /** The element's bounding box (new [BOX] form), or null. */
  box: NormalisedBox | null;
  /** Short label for the element, "none" for an explicit [POINT:none], or null. */
  label: string | null;
  /** 1-based screen index, or null meaning "the screen the cursor is on". */
  screenNumber: number | null;
}

const POINT_TAG_AT_END_OF_REPLY =
  /\[POINT:(?:none|(\d+)\s*,\s*(\d+)(?::([^\]:\s][^\]:]*?))?(?::screen(\d+))?)\]\s*$/;

const BOX_TAG_AT_END_OF_REPLY =
  /\[BOX:\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?::([^\]:\s][^\]:]*?))?(?::screen(\d+))?\]\s*$/;

const ANY_POINTING_TAG = /\[(?:POINT|BOX):[^\]]*\]/g;

/** Removes every [POINT:...] / [BOX:...] fragment (well-formed or not) and tidies the leftover spacing. */
function stripStrayPointTags(replyText: string): string {
  if (!/\[(?:POINT|BOX):/.test(replyText)) return replyText;
  return replyText
    .replace(ANY_POINTING_TAG, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1") // "here [POINT:..]." must not become "here ."
    .trim();
}

const NOTHING = { coordinate: null, box: null, label: null, screenNumber: null } as const;

export function parsePointTag(replyText: string): PointParseResult {
  const boxMatch = BOX_TAG_AT_END_OF_REPLY.exec(replyText);
  if (boxMatch) {
    const [ymin, xmin, ymax, xmax] = boxMatch.slice(1, 5).map(Number);
    const isSane = ymax >= ymin && xmax >= xmin && Math.max(ymin, xmin, ymax, xmax) <= 1000;
    if (isSane) {
      return {
        spokenText: replyText.slice(0, boxMatch.index).trim(),
        coordinate: null,
        box: { ymin, xmin, ymax, xmax },
        label: boxMatch[5] === undefined ? null : boxMatch[5].trim(),
        screenNumber: boxMatch[6] === undefined ? null : Number(boxMatch[6]),
      };
    }
    // An inverted or out-of-range box is not pointed at, but it must never be read aloud.
    return { spokenText: stripStrayPointTags(replyText), ...NOTHING };
  }

  const match = POINT_TAG_AT_END_OF_REPLY.exec(replyText);

  if (!match) {
    // No well-formed trailing tag, so we don't point. But a malformed or misplaced tag
    // ("[POINT:-5,10:x]", "...[POINT:1,2:a]." ) must never be read aloud by text-to-speech.
    return { spokenText: stripStrayPointTags(replyText), ...NOTHING };
  }

  const spokenText = replyText.slice(0, match.index).trim();
  const [, xText, yText, labelText, screenText] = match;

  if (xText === undefined || yText === undefined) {
    // "[POINT:none]"
    return { spokenText, coordinate: null, box: null, label: "none", screenNumber: null };
  }

  return {
    spokenText,
    coordinate: { x: Number(xText), y: Number(yText) },
    box: null,
    label: labelText === undefined ? null : labelText.trim(),
    screenNumber: screenText === undefined ? null : Number(screenText),
  };
}
