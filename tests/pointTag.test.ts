import { describe, expect, it } from "vitest";
import { parsePointTag } from "../src/shared/pointTag";

describe("parsePointTag", () => {
  it("returns the text untouched when there is no tag", () => {
    const result = parsePointTag("just an answer.");
    expect(result).toEqual({ spokenText: "just an answer.", coordinate: null, box: null, elementId: null, phrase: null, label: null, screenNumber: null });
  });

  it("parses [POINT:none] and strips it", () => {
    const result = parsePointTag("html is the skeleton of a page. [POINT:none]");
    expect(result.spokenText).toBe("html is the skeleton of a page.");
    expect(result.coordinate).toBeNull();
    expect(result.label).toBe("none");
  });

  it("parses coordinates with a label", () => {
    const result = parsePointTag("click the save button. [POINT:640,360:save button]");
    expect(result.spokenText).toBe("click the save button.");
    expect(result.coordinate).toEqual({ x: 640, y: 360 });
    expect(result.label).toBe("save button");
    expect(result.screenNumber).toBeNull();
  });

  it("parses a screen number", () => {
    const result = parsePointTag("over on your other monitor. [POINT:400,300:terminal:screen2]");
    expect(result.coordinate).toEqual({ x: 400, y: 300 });
    expect(result.label).toBe("terminal");
    expect(result.screenNumber).toBe(2);
  });

  it("allows whitespace around the comma and trailing whitespace", () => {
    const result = parsePointTag("here. [POINT:10 , 20:menu]  \n");
    expect(result.coordinate).toEqual({ x: 10, y: 20 });
    expect(result.spokenText).toBe("here.");
  });

  it("allows a coordinate with no label", () => {
    const result = parsePointTag("there. [POINT:5,6]");
    expect(result.coordinate).toEqual({ x: 5, y: 6 });
    expect(result.label).toBeNull();
  });

  it("does not point for a tag that is not at the very end, but never leaves it to be read aloud", () => {
    const result = parsePointTag("see [POINT:1,2:x] and then keep talking");
    expect(result.coordinate).toBeNull();
    expect(result.spokenText).toBe("see and then keep talking");
  });

  it("rejects negative or decimal coordinates rather than guessing, and strips the broken tag", () => {
    const negative = parsePointTag("x [POINT:-5,10:a]");
    expect(negative.coordinate).toBeNull();
    expect(negative.spokenText).toBe("x");
    const decimal = parsePointTag("x [POINT:5.5,10:a]");
    expect(decimal.coordinate).toBeNull();
    expect(decimal.spokenText).toBe("x");
  });

  it("a tag followed by punctuation is not pointed at, but is removed and the sentence stays tidy", () => {
    const result = parsePointTag("it is right here [POINT:10,20:menu].");
    expect(result.coordinate).toBeNull();
    expect(result.spokenText).toBe("it is right here.");
  });

  it("leaves text without any tag byte-for-byte unchanged", () => {
    const reply = "plain  text with   odd spacing . and a [bracket]";
    expect(parsePointTag(reply).spokenText).toBe(reply);
  });

  describe("[BOX] form", () => {
    it("parses a box with label and strips the tag", () => {
      const result = parsePointTag("open settings. [BOX:355,48,395,148:default apps]");
      expect(result.spokenText).toBe("open settings.");
      expect(result.box).toEqual({ ymin: 355, xmin: 48, ymax: 395, xmax: 148 });
      expect(result.label).toBe("default apps");
      expect(result.coordinate).toBeNull();
      expect(result.screenNumber).toBeNull();
    });

    it("parses a screen number and tolerates spaces and trailing whitespace", () => {
      const result = parsePointTag("over there. [BOX: 300, 200, 340, 320:terminal:screen2]  \n");
      expect(result.box).toEqual({ ymin: 300, xmin: 200, ymax: 340, xmax: 320 });
      expect(result.screenNumber).toBe(2);
      expect(result.spokenText).toBe("over there.");
    });

    it("accepts a box with no label", () => {
      expect(parsePointTag("here. [BOX:1,2,3,4]").box).toEqual({ ymin: 1, xmin: 2, ymax: 3, xmax: 4 });
    });

    it("an upside-down box is not pointed at and is never read aloud", () => {
      const result = parsePointTag("here. [BOX:600,100,400,200:x]");
      expect(result.box).toBeNull();
      expect(result.spokenText).toBe("here.");
    });

    it("a box outside 0-1000 is not pointed at and is never read aloud", () => {
      const result = parsePointTag("here. [BOX:10,10,1200,200:x]");
      expect(result.box).toBeNull();
      expect(result.spokenText).toBe("here.");
    });

    it("[BOX:none] and a box that is not at the very end are stripped and not pointed at", () => {
      expect(parsePointTag("nothing. [BOX:none]")).toMatchObject({ box: null, spokenText: "nothing." });
      const middle = parsePointTag("see [BOX:1,2,3,4:a] and keep talking");
      expect(middle.box).toBeNull();
      expect(middle.spokenText).toBe("see and keep talking");
    });
  });
});
