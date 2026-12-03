import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SpaceSwallowTracker, chordNeedsSystemMenuBlock } from "../src/main/keys/blocker";
import { parseChord } from "../src/main/keys/virtualKeys";

/**
 * "Screenshots are temporary: never stored." A promise like that needs a guard that fails if
 * someone later adds a file write next to the image code. This test reads the source of every
 * module that touches screenshots or cutouts and fails if any of them can write a file.
 */
const root = path.join(__dirname, "..", "src", "main");

function sourceFilesIn(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFilesIn(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

const FORBIDDEN = [
  /from\s+["']node:fs/,
  /from\s+["']fs["']/,
  /require\(\s*["'](node:)?fs/,
  /\bwriteFile(Sync)?\b/,
  /\bappendFile(Sync)?\b/,
  /\bcreateWriteStream\b/,
  /\bcopyFile(Sync)?\b/,
  /\bsavePage\b/,
  /\bdownloadURL\b/,
  /\bshowSaveDialog\b/,
  /\bdesktopCapturer\b[\s\S]{0,200}\bwrite/i,
];

describe("privacy: screenshot code cannot write files", () => {
  const imageModules = [
    ...sourceFilesIn(path.join(root, "ask")),
    path.join(root, "capture.ts"),
    path.join(root, "companion.ts"),
    path.join(root, "overlays.ts"),
    path.join(root, "engine.ts"),
    ...sourceFilesIn(path.join(root, "providers")),
  ];

  it("scans the expected modules (guards against the scan silently covering nothing)", () => {
    const names = imageModules.map((file) => path.basename(file));
    for (const expected of ["selectionService.ts", "bitmap.ts", "temporaryImages.ts", "capture.ts", "companion.ts", "answerPopup.ts"]) {
      expect(names).toContain(expected);
    }
  });

  it.each(imageModules.map((file) => [path.relative(root, file), file]))("%s has no file-writing code", (_name, file) => {
    const source = fs.readFileSync(file, "utf8");
    // ignore comments: a comment may legitimately say "never written to a file"
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const pattern of FORBIDDEN) expect(code, String(pattern)).not.toMatch(pattern);
  });

  it("the only places that use the fs module at all are settings/config and the developer self-tests", () => {
    const usesFs = sourceFilesIn(root)
      .filter((file) => /from\s+["']node:fs|require\(\s*["']fs/.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(root, file).replace(/\\/g, "/"))
      .sort();
    // devtools/askTest.ts saves PNGs of AltFun's OWN windows (a made-up test email), only behind --asktest.
    // devtools/realAppTest.ts writes sample files for the apps it opens and a numbers-only report; see the next test.
    expect(usesFs).toEqual(["config.ts", "devtools/askTest.ts", "devtools/pointTest.ts", "devtools/realAppTest.ts", "devtools/voiceTest.ts", "index.ts"]);
  });

  it("the real-app test writes only sample content and numbers, never anything from a screenshot", () => {
    const source = fs.readFileSync(path.join(root, "devtools", "realAppTest.ts"), "utf8");
    const writes = [...source.matchAll(/fs.writeFileSync(([^;]*));/g)].map((match) => match[1]);
    expect(writes.length).toBeGreaterThan(0);
    for (const call of writes) expect(call).not.toMatch(/jpeg|bitmap|pixels|png|capture|screenshot/i);
    expect(source).not.toMatch(/toPNG|toJPEG|toBitmap/);
  });

  it("the voice test saves no audio: it writes only its numbers report", () => {
    const source = fs.readFileSync(path.join(root, "devtools", "voiceTest.ts"), "utf8");
    const writes = [...source.matchAll(/fs\.writeFileSync\(([^;]*)\);/g)].map((match) => match[1]);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/voicetest-latest\.json/);
    expect(writes[0]).not.toMatch(/wav|audio|recording/i);
  });

  it("the self-test (the one place that saves PNGs) only runs behind the --selftest flag", () => {
    const index = fs.readFileSync(path.join(root, "index.ts"), "utf8");
    const writes = [...index.matchAll(/fs\.writeFileSync\(([^)]*)\)/g)].map((match) => match[1]);
    expect(writes.length).toBeGreaterThan(0);
    // every PNG write is inside runSelfTest/selfTestPanel (their snapshots are of AltFun's OWN windows, not the user's screen)
    const selfTestStart = index.indexOf("async function runSelfTest");
    for (const match of index.matchAll(/fs\.writeFileSync\(/g)) expect(match.index!).toBeGreaterThan(selfTestStart);
  });
});

describe("Alt+Space system-menu blocker (pure decision logic)", () => {
  const DOWN = false;
  const UP = true;

  it("swallows Space only while Alt is held, and nothing else", () => {
    const tracker = new SpaceSwallowTracker();
    expect(tracker.process(0x20, DOWN, true)).toBe(true);
    tracker.reset();
    expect(tracker.process(0x20, DOWN, false)).toBe(false); // a plain Space always passes through
    expect(tracker.process(0x41, DOWN, true)).toBe(false); // Alt+A passes through
    expect(tracker.process(0x09, DOWN, true)).toBe(false); // Alt+Tab passes through
    expect(tracker.process(0x73, DOWN, true)).toBe(false); // Alt+F4 passes through
    expect(tracker.spaceHeld).toBe(false);
  });

  it("REGRESSION: reports the swallowed Space as held, because Windows never records it (the key reader must still see Alt+Space)", () => {
    const tracker = new SpaceSwallowTracker();
    expect(tracker.spaceHeld).toBe(false);
    tracker.process(0x20, DOWN, true);
    expect(tracker.spaceHeld).toBe(true);
    tracker.process(0x20, DOWN, true); // auto-repeat while held
    expect(tracker.spaceHeld).toBe(true);
    tracker.process(0x20, UP, true);
    expect(tracker.spaceHeld).toBe(false);
  });

  it("keeps swallowing Space until it is released even if Alt came up first, so the app never sees half a key press", () => {
    const tracker = new SpaceSwallowTracker();
    expect(tracker.process(0x20, DOWN, true)).toBe(true);
    expect(tracker.process(0x20, DOWN, false)).toBe(true); // Alt released, Space still down (auto-repeat)
    expect(tracker.process(0x20, UP, false)).toBe(true); // the release is swallowed too...
    expect(tracker.process(0x20, DOWN, false)).toBe(false); // ...and the NEXT plain Space is untouched
    expect(tracker.spaceHeld).toBe(false);
  });

  it("other keys never change the held state", () => {
    const tracker = new SpaceSwallowTracker();
    tracker.process(0x20, DOWN, true);
    tracker.process(0x41, DOWN, true);
    tracker.process(0x41, UP, true);
    expect(tracker.spaceHeld).toBe(true);
  });

  it("is only needed for chords that contain both Alt and Space", () => {
    expect(chordNeedsSystemMenuBlock(parseChord("Alt+Space"))).toBe(true);
    expect(chordNeedsSystemMenuBlock(parseChord("Alt+Q"))).toBe(false);
    expect(chordNeedsSystemMenuBlock(parseChord("Ctrl+Space"))).toBe(false);
    expect(chordNeedsSystemMenuBlock(parseChord("Space"))).toBe(false);
  });
});
