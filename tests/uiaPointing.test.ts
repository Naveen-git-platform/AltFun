import { describe, expect, it } from "vitest";
import { parsePointTag } from "../src/shared/pointTag";
import { COMPANION_SYSTEM_PROMPT } from "../src/shared/prompt";
import type { UiaMapPort } from "../src/main/companion";
import { elementListBlock } from "../src/main/pointing/uiaPrompt";
import type { PixelRect, UiaSnapshot } from "../src/main/pointing/uiaProtocol";
import { capture, makeHarness } from "./helpers/companionHarness";

const SNAPSHOT: UiaSnapshot = {
  window: { title: 'Notes "draft"', rect: { x: 0, y: 0, width: 1000, height: 800 } },
  elements: [
    { id: 1, name: "File", type: "MenuItem", rect: { x: 10, y: 10, width: 40, height: 20 } },
    { id: 2, name: "Save", type: "Button", rect: { x: 100, y: 10, width: 60, height: 24 } },
    { id: 3, name: "Zoom in", type: "Button", rect: { x: 200, y: 400, width: 60, height: 24 } },
  ],
};

describe("parsePointTag: [TARGET] and [HIGHLIGHT]", () => {
  it("reads a control number and a label", () => {
    const parsed = parsePointTag("it's the save button at the top. [TARGET:2:save]");
    expect(parsed).toMatchObject({ spokenText: "it's the save button at the top.", elementId: 2, label: "save", box: null, coordinate: null, phrase: null });
  });

  it("reads exact words to highlight", () => {
    const parsed = parsePointTag('that is this sentence. [HIGHLIGHT:"quarterly revenue":the phrase]');
    expect(parsed).toMatchObject({ spokenText: "that is this sentence.", phrase: "quarterly revenue", label: "the phrase", elementId: null });
  });

  it("a malformed or zero tag is never read aloud and never points", () => {
    for (const reply of ["here [TARGET:0:x]", "here [TARGET:abc]", 'here [HIGHLIGHT:"":x]', "mid [TARGET:3:x] sentence continues"]) {
      const parsed = parsePointTag(reply);
      expect(parsed.spokenText).not.toMatch(/TARGET|HIGHLIGHT/);
      expect(parsed.elementId).toBeNull();
      expect(parsed.phrase).toBeNull();
    }
  });

  it("the older tags still work", () => {
    expect(parsePointTag("x [BOX:10,20,30,40:a]").box).toEqual({ ymin: 10, xmin: 20, ymax: 30, xmax: 40 });
    expect(parsePointTag("x [POINT:5,6]").coordinate).toEqual({ x: 5, y: 6 });
    expect(parsePointTag("x [POINT:none]").label).toBe("none");
  });

  it("the system prompt teaches the model both new tags", () => {
    expect(COMPANION_SYSTEM_PROMPT).toContain("[TARGET:number:label]");
    expect(COMPANION_SYSTEM_PROMPT).toContain('[HIGHLIGHT:"the exact words":label]');
  });
});

describe("elementListBlock", () => {
  it("numbers the controls with their type and name, and names the window (quotes made safe)", () => {
    const block = elementListBlock(SNAPSHOT)!;
    expect(block).toContain("2. Button: Save");
    expect(block).toContain("1. MenuItem: File");
    expect(block).toContain("Notes 'draft'");
    expect(block).toContain("[TARGET:number]");
  });

  it("nothing to list means no block at all", () => {
    expect(elementListBlock(null)).toBeNull();
    expect(elementListBlock({ ...SNAPSHOT, elements: [] })).toBeNull();
  });

  it("stops at the size limit instead of flooding the prompt", () => {
    const many: UiaSnapshot = {
      ...SNAPSHOT,
      elements: Array.from({ length: 500 }, (_, index) => ({ id: index + 1, name: `Item number ${index}`, type: "Button", rect: { x: 0, y: index, width: 50, height: 20 } })),
    };
    const block = elementListBlock(many, 1000)!;
    expect(block.length).toBeLessThanOrEqual(1000);
    expect(block).toContain("1. Button");
  });
});

/** A fake of the Windows side: control list, text search, and physical->display conversion (a plain 1.5x scale on display 1). */
function fakeUia(options: { snapshot?: UiaSnapshot | null; found?: PixelRect[]; throwSnapshot?: boolean } = {}) {
  const calls = { snapshots: 0, finds: [] as string[] };
  const port: UiaMapPort = {
    snapshot: async () => {
      calls.snapshots++;
      if (options.throwSnapshot) throw new Error("helper died");
      return options.snapshot === undefined ? SNAPSHOT : options.snapshot;
    },
    findText: async (phrase) => {
      calls.finds.push(phrase);
      return options.found ?? [];
    },
    toDisplayLocal: (rect) => ({
      displayId: 1,
      rect: { x: rect.x / 1.5, y: rect.y / 1.5, width: rect.width / 1.5, height: rect.height / 1.5 },
    }),
  };
  return { port, calls };
}

describe("Companion: exact pointing with Windows UI Automation", () => {
  it("sends the numbered control list with the question, but never stores it in the history", async () => {
    const { port } = fakeUia();
    const harness = makeHarness({ uiaMap: port });
    harness.setChatReply("hello. [POINT:none]");
    await harness.companion.handleUserUtterance("where is save");
    expect(harness.chatCalls[0].userPrompt).toContain("where is save");
    expect(harness.chatCalls[0].userPrompt).toContain("2. Button: Save");

    await harness.companion.handleUserUtterance("and zoom");
    expect(harness.chatCalls[1].history.map((turn) => turn.userText)).toEqual(["where is save"]); // no list in history
  });

  it("[TARGET:n] lands on the centre of that control exactly, converted to the display's own coordinates", async () => {
    const { port } = fakeUia();
    const harness = makeHarness({ uiaMap: port });
    harness.setChatReply("it's right at the top. [TARGET:2:save]");
    await harness.companion.handleUserUtterance("where is save");
    // Save is x 100..160, y 10..34 physical; centre (130, 22); / 1.5 = (86.67, 14.67)
    expect(harness.points).toHaveLength(1);
    expect(harness.points[0].displayId).toBe(1);
    expect(harness.points[0].command.x).toBeCloseTo(130 / 1.5, 5);
    expect(harness.points[0].command.y).toBeCloseTo(22 / 1.5, 5);
    expect(harness.points[0].command.label).toBe("save");
    expect(harness.speakCalls[0].text).toBe("it's right at the top.");
  });

  it("an invented control number points nowhere (it never lands on a wrong control) and is not spoken", async () => {
    const { port } = fakeUia();
    const harness = makeHarness({ uiaMap: port });
    harness.setChatReply("over there. [TARGET:99:ghost]");
    await harness.companion.handleUserUtterance("where");
    expect(harness.points).toEqual([]);
    expect(harness.speakCalls[0].text).toBe("over there.");
  });

  it("[HIGHLIGHT] finds the words through UI Automation and points at the first match", async () => {
    const { port, calls } = fakeUia({ found: [{ x: 300, y: 150, width: 150, height: 30 }] });
    const harness = makeHarness({ uiaMap: port });
    harness.setChatReply('that sentence. [HIGHLIGHT:"quarterly revenue":the phrase]');
    await harness.companion.handleUserUtterance("where does it say revenue");
    expect(calls.finds).toEqual(["quarterly revenue"]);
    expect(harness.points[0].command.x).toBeCloseTo(375 / 1.5, 5);
    expect(harness.points[0].command.y).toBeCloseTo(165 / 1.5, 5);
  });

  it("words that Windows cannot find fall back to nothing rather than a wrong spot", async () => {
    const { port } = fakeUia({ found: [] });
    const harness = makeHarness({ uiaMap: port });
    harness.setChatReply('hm. [HIGHLIGHT:"not on screen":x]');
    await harness.companion.handleUserUtterance("where");
    expect(harness.points).toEqual([]);
  });

  it("when Windows fails, the question still works and the old [BOX] pointing is unchanged", async () => {
    const { port } = fakeUia({ throwSnapshot: true });
    const harness = makeHarness({ uiaMap: port });
    harness.setChatReply("it is there. [BOX:400,400,600,600:save button]");
    await harness.companion.handleUserUtterance("where is save");
    expect(harness.chatCalls[0].userPrompt).toBe("where is save"); // no list
    expect(harness.points).toEqual([{ displayId: 1, command: { x: 960, y: 540, label: "save button" } }]);
  });

  it("without any UI Automation support nothing changes at all", async () => {
    const harness = makeHarness();
    harness.setChatReply("it is there. [BOX:400,400,600,600:save button]");
    await harness.companion.handleUserUtterance("where is save");
    expect(harness.chatCalls[0].userPrompt).toBe("where is save");
    expect(harness.points).toHaveLength(1);
  });

  it("a spoken question asks Windows about the front window at release, in parallel with transcription", async () => {
    const { port, calls } = fakeUia();
    const harness = makeHarness({ uiaMap: port });
    harness.setTranscript("where is save");
    harness.setChatReply("ok [TARGET:2:save]");
    harness.companion.beginPushToTalk();
    harness.companion.endPushToTalk();
    expect(calls.snapshots).toBe(1); // asked at release, before the clip came back
    await harness.companion.handleRecording(harness.clip());
    expect(calls.snapshots).toBe(1); // reused, not asked again
    expect(harness.chatCalls[0].userPrompt).toContain("2. Button: Save");
    expect(harness.points).toHaveLength(1);
  });

  it("a silent recording zeroes the pre-captured screen pixels (nothing may keep them)", async () => {
    const pixelFrame = { width: 2, height: 2, bitmap: Buffer.alloc(16, 7) };
    const harness = makeHarness({ captures: [{ ...capture({ withPixels: true }), pixels: pixelFrame }] });
    harness.companion.beginPushToTalk();
    harness.companion.endPushToTalk();
    await harness.companion.handleRecording(harness.clip(undefined, { isSilentOrTooShort: true }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(Array.from(pixelFrame.bitmap).every((byte) => byte === 0)).toBe(true);
  });
});
