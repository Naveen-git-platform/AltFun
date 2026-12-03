import { describe, expect, it } from "vitest";
import { SpeechEndDetector, editDistance, median, normaliseWords, scoreUtterance, summarizeVoice } from "../src/main/devtools/voiceScoring";

describe("normaliseWords", () => {
  it("lower-cases, drops punctuation and apostrophes, and writes small numbers as digits", () => {
    expect(normaliseWords("Where's the Save button?")).toEqual(["wheres", "the", "save", "button"]);
    expect(normaliseWords("Turn it up by two, please!")).toEqual(["turn", "it", "up", "by", "2", "please"]);
    expect(normaliseWords("turn it up by 2")).toEqual(["turn", "it", "up", "by", "2"]);
  });
  it("handles empty and punctuation-only text", () => {
    expect(normaliseWords("")).toEqual([]);
    expect(normaliseWords(" ... ")).toEqual([]);
  });
});

describe("editDistance", () => {
  it("counts substitutions, insertions and deletions", () => {
    expect(editDistance(["a", "b", "c"], ["a", "b", "c"])).toBe(0);
    expect(editDistance(["a", "b", "c"], ["a", "x", "c"])).toBe(1);
    expect(editDistance(["a", "b", "c"], ["a", "c"])).toBe(1);
    expect(editDistance(["a", "c"], ["a", "b", "c"])).toBe(1);
    expect(editDistance(["a", "b"], [])).toBe(2);
    expect(editDistance([], ["a", "b"])).toBe(2);
    expect(editDistance(["a", "b", "c", "d"], ["d", "c", "b", "a"])).toBe(4);
  });
});

describe("scoreUtterance", () => {
  it("a perfect transcript, ignoring case and punctuation", () => {
    const score = scoreUtterance("where is the save button", "Where is the save button?");
    expect(score).toEqual({ wer: 0, exact: true, firstWordHeard: true, lastWordHeard: true });
  });
  it("one wrong word out of five is a WER of 0.2", () => {
    expect(scoreUtterance("open the settings menu please", "open the setting menu please").wer).toBeCloseTo(0.2);
  });
  it("detects a lost first word (the start of the clip was cut)", () => {
    const score = scoreUtterance("where is the save button", "is the save button");
    expect(score.firstWordHeard).toBe(false);
    expect(score.lastWordHeard).toBe(true);
    expect(score.wer).toBeCloseTo(0.2);
  });
  it("detects a lost last word (the end was cut on release)", () => {
    const score = scoreUtterance("where is the save button", "where is the save");
    expect(score.lastWordHeard).toBe(false);
    expect(score.firstWordHeard).toBe(true);
  });
  it("nothing heard is a WER of 1 and nothing found", () => {
    expect(scoreUtterance("hello there", null)).toEqual({ wer: 1, exact: false, firstWordHeard: false, lastWordHeard: false });
    expect(scoreUtterance("hello there", "")).toMatchObject({ wer: 1 });
  });
  it("extra words count as errors, so WER can exceed 1", () => {
    expect(scoreUtterance("hi", "oh hi there my friend").wer).toBe(4);
  });
  it("refuses an empty reference rather than dividing by zero", () => {
    expect(() => scoreUtterance("  ", "x")).toThrow();
  });
});

describe("summarizeVoice", () => {
  it("averages, takes the median, and counts shares", () => {
    const summary = summarizeVoice([
      scoreUtterance("one two three four", "one two three four"),
      scoreUtterance("one two three four", "one two three"),
      scoreUtterance("one two three four", "two three four"),
    ])!;
    expect(summary.phrases).toBe(3);
    expect(summary.meanWer).toBeCloseTo((0 + 0.25 + 0.25) / 3);
    expect(summary.medianWer).toBeCloseTo(0.25);
    expect(summary.exactShare).toBeCloseTo(1 / 3);
    expect(summary.firstWordShare).toBeCloseTo(2 / 3);
    expect(summary.lastWordShare).toBeCloseTo(2 / 3);
  });
  it("is null for no data", () => {
    expect(summarizeVoice([])).toBeNull();
    expect(median([])).toBeNull();
  });
  it("median of an even count is the middle pair's mean", () => {
    expect(median([1, 4, 2, 3])).toBe(2.5);
  });
});

describe("SpeechEndDetector", () => {
  const feed = (detector: SpeechEndDetector, readings: Array<[number, number]>) => readings.map(([level, at]) => detector.update(level, at));

  it("never fires before any speech, however long the silence", () => {
    const detector = new SpeechEndDetector();
    expect(feed(detector, [[0.01, 0], [0.01, 500], [0.01, 5000]]).some(Boolean)).toBe(false);
    expect(detector.hasHeardSpeech).toBe(false);
  });
  it("fires after speech followed by enough quiet", () => {
    const detector = new SpeechEndDetector();
    const fired = feed(detector, [[0.4, 0], [0.5, 100], [0.02, 200], [0.02, 300], [0.02, 400], [0.02, 600]]);
    expect(fired).toEqual([false, false, false, false, false, true]);
  });
  it("a pause shorter than the quiet time does not end it, and speech resets the clock", () => {
    const detector = new SpeechEndDetector();
    const fired = feed(detector, [[0.4, 0], [0.02, 100], [0.02, 300], [0.4, 350], [0.02, 450], [0.02, 600]]);
    expect(fired.some(Boolean)).toBe(false);
  });
  it("a soft tail between the two thresholds is not counted as silence", () => {
    const detector = new SpeechEndDetector();
    const fired = feed(detector, [[0.4, 0], [0.08, 100], [0.08, 600], [0.08, 1200]]);
    expect(fired.some(Boolean)).toBe(false);
  });
});
