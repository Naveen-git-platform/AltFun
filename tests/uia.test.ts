import { describe, expect, it } from "vitest";
import { chooseElements, decodeRects, decodeSnapshot, type PixelRect } from "../src/main/pointing/uiaProtocol";
import { UIA_SERVICE_SCRIPT } from "../src/main/pointing/uiaScript";
import { UiaService, type HelperProcess } from "../src/main/pointing/uiaService";

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const WINDOW: PixelRect = { x: 0, y: 0, width: 1000, height: 800 };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function snapshotPayload(items: Array<{ n: string; t: string; x: number; y: number; w: number; h: number }>, id = "1") {
  return {
    id,
    window: { b: b64("Notepad"), x: 0, y: 0, w: 1000, h: 800 },
    elements: items.map(({ n, ...rest }) => ({ b: b64(n), ...rest })),
  };
}

describe("decodeSnapshot / chooseElements", () => {
  it("decodes names (any character), numbers elements in reading order, keeps types and physical rects", () => {
    const snapshot = decodeSnapshot(
      snapshotPayload([
        { n: "Save", t: "Button", x: 200, y: 20, w: 60, h: 24 },
        { n: 'File • éè "quoted"', t: "MenuItem", x: 10, y: 20, w: 40, h: 24 },
        { n: "Zoom", t: "Button", x: 10, y: 400, w: 60, h: 24 },
      ]),
    );
    expect(snapshot?.window.title).toBe("Notepad");
    expect(snapshot?.elements.map((element) => [element.id, element.name])).toEqual([
      [1, 'File • éè "quoted"'],
      [2, "Save"],
      [3, "Zoom"],
    ]);
    expect(snapshot?.elements[1].rect).toEqual({ x: 200, y: 20, width: 60, height: 24 });
  });

  it("accepts the PowerShell quirk of turning a one-item array into a bare object", () => {
    const payload = { id: "1", window: { b: b64("W"), x: 0, y: 0, w: 1000, h: 800 }, elements: { b: b64("OK"), t: "Button", x: 5, y: 5, w: 50, h: 20 } };
    expect(decodeSnapshot(payload)?.elements).toHaveLength(1);
  });

  it("returns null for errors, missing windows and garbage", () => {
    expect(decodeSnapshot({ error: "boom" })).toBeNull();
    expect(decodeSnapshot({ id: "1", window: null, elements: [] })).toBeNull();
    expect(decodeSnapshot(null)).toBeNull();
    expect(decodeSnapshot("x")).toBeNull();
    expect(decodeSnapshot({ window: { x: "a" } })).toBeNull();
  });

  it("drops repeats, slivers and containers as big as the window", () => {
    const kept = chooseElements(
      [
        { name: "Save", type: "Button", rect: { x: 10, y: 10, width: 50, height: 20 } },
        { name: "Save", type: "Button", rect: { x: 11, y: 11, width: 50, height: 20 } }, // same spot (within 4 px)
        { name: "Line", type: "Text", rect: { x: 10, y: 100, width: 2, height: 300 } }, // sliver
        { name: "Pane", type: "Text", rect: { x: 0, y: 0, width: 990, height: 790 } }, // container
      ],
      WINDOW,
      50,
    );
    expect(kept.map((element) => element.name)).toEqual(["Save"]);
  });

  it("when there are too many, interactive controls beat plain text, and the result is still in reading order", () => {
    const candidates = [
      ...Array.from({ length: 10 }, (_, index) => ({ name: `Label ${index}`, type: "Text", rect: { x: 10, y: 10 + index * 30, width: 200, height: 20 } })),
      { name: "Save", type: "Button", rect: { x: 300, y: 500, width: 60, height: 24 } },
      { name: "Cancel", type: "Button", rect: { x: 400, y: 500, width: 60, height: 24 } },
    ];
    const kept = chooseElements(candidates, WINDOW, 4);
    expect(kept).toHaveLength(4);
    expect(kept.filter((element) => element.type === "Button").map((element) => element.name)).toEqual(["Save", "Cancel"]);
    expect(kept.map((element) => element.id)).toEqual([1, 2, 3, 4]);
    expect(kept.every((element, index) => index === 0 || kept[index - 1].rect.y <= element.rect.y)).toBe(true);
  });

  it("long names are cut so one paragraph cannot flood the prompt", () => {
    const [element] = chooseElements([{ name: "x".repeat(500), type: "Text", rect: { x: 0, y: 0, width: 50, height: 20 } }], WINDOW, 5);
    expect(element.name.length).toBe(120);
  });
});

describe("decodeRects", () => {
  it("reads rectangles, ignores malformed ones, caps the count", () => {
    const rects = decodeRects({ rects: [{ x: 1, y: 2, w: 30, h: 10 }, { x: "no" }, { x: 5, y: 5, w: 5, h: 5 }] });
    expect(rects).toEqual([
      { x: 1, y: 2, width: 30, height: 10 },
      { x: 5, y: 5, width: 5, height: 5 },
    ]);
    expect(decodeRects({ rects: Array.from({ length: 20 }, () => ({ x: 1, y: 1, w: 1, h: 1 })) })).toHaveLength(8);
    expect(decodeRects({ error: "x" })).toEqual([]);
    expect(decodeRects({ rects: { x: 1, y: 2, w: 3, h: 4 } })).toHaveLength(1);
  });
});

/** A scripted stand-in for the PowerShell helper. */
function fakeHelper(options: { neverReady?: boolean } = {}) {
  const sent: string[] = [];
  let lineHandler: (line: string) => void = () => {};
  let exitHandler: () => void = () => {};
  let killed = false;
  const helper: HelperProcess = {
    write: (line) => {
      sent.push(line);
    },
    onLine: (handler) => {
      lineHandler = handler;
      // the real helper prints READY once it has started, which is after the service is listening
      if (!options.neverReady) setTimeout(() => lineHandler("READY"), 0);
    },
    onExit: (handler) => {
      exitHandler = handler;
    },
    kill: () => {
      killed = true;
    },
  };
  return {
    helper,
    sent,
    reply: (payload: unknown) => lineHandler("RESULT " + JSON.stringify(payload)),
    crash: () => exitHandler(),
    get killed() {
      return killed;
    },
    lastId: () => sent[sent.length - 1].split(" ")[1],
  };
}

describe("UiaService", () => {
  it("starts the helper once, sends the command with its own pid, and returns the decoded snapshot", async () => {
    const fake = fakeHelper();
    let launches = 0;
    const service = new UiaService(() => (launches++, fake.helper), 4242, "win32");
    const pending = service.snapshot(1000);
    await wait(20);
    expect(fake.sent[0]).toMatch(/^snapshot \d+ 4242 150$/);
    fake.reply(snapshotPayload([{ n: "Save", t: "Button", x: 10, y: 10, w: 50, h: 20 }], fake.lastId()));
    expect((await pending)?.elements[0].name).toBe("Save");
    void service.snapshot(1000);
    await wait(20);
    expect(launches).toBe(1);
    service.dispose();
  });

  it("a slow helper means no element map, never a hang, and its late answer is ignored", async () => {
    const fake = fakeHelper();
    const service = new UiaService(() => fake.helper, 1, "win32");
    expect(await service.snapshot(120)).toBeNull();
    // arrives after the timeout: must not throw
    fake.reply(snapshotPayload([{ n: "Late", t: "Button", x: 1, y: 1, w: 50, h: 20 }], fake.lastId()));
    service.dispose();
  });

  it("a helper that never becomes ready returns null within the time limit", async () => {
    const fake = fakeHelper({ neverReady: true });
    const service = new UiaService(() => fake.helper, 1, "win32");
    const started = Date.now();
    expect(await service.snapshot(150)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
    service.dispose();
  });

  it("an answer for another request id is ignored", async () => {
    const fake = fakeHelper();
    const service = new UiaService(() => fake.helper, 1, "win32");
    const pending = service.snapshot(150);
    await wait(20);
    fake.reply(snapshotPayload([{ n: "Wrong", t: "Button", x: 1, y: 1, w: 50, h: 20 }], "999"));
    expect(await pending).toBeNull();
    service.dispose();
  });

  it("a crashed helper fails the waiting request and the next request starts a fresh helper", async () => {
    const first = fakeHelper();
    const second = fakeHelper();
    const helpers = [first, second];
    const service = new UiaService(() => helpers.shift()!.helper, 1, "win32");
    const pending = service.snapshot(1000);
    await wait(20);
    first.crash();
    expect(await pending).toBeNull();
    const again = service.snapshot(1000);
    await wait(20);
    second.reply(snapshotPayload([{ n: "Back", t: "Button", x: 1, y: 1, w: 50, h: 20 }], second.lastId()));
    expect((await again)?.elements[0].name).toBe("Back");
    service.dispose();
  });

  it("gives up after repeated crashes instead of restarting forever", async () => {
    let launches = 0;
    const service = new UiaService(
      () => {
        launches++;
        const fake = fakeHelper();
        setTimeout(() => fake.crash(), 5);
        return fake.helper;
      },
      1,
      "win32",
    );
    for (let attempt = 0; attempt < 8; attempt++) {
      await service.snapshot(80);
      await wait(15);
    }
    expect(launches).toBeLessThanOrEqual(5);
    expect(service.isAvailable).toBe(false);
    service.dispose();
  });

  it("findText sends the phrase base64-encoded (any characters, no line break possible) and returns rectangles", async () => {
    const fake = fakeHelper();
    const service = new UiaService(() => fake.helper, 7, "win32");
    const pending = service.findText('say "hi"\nnow', 1000);
    await wait(20);
    const [command, , pid, encoded] = fake.sent[0].split(" ");
    expect(command).toBe("find");
    expect(pid).toBe("7");
    expect(Buffer.from(encoded, "base64").toString("utf8")).toBe('say "hi"\nnow');
    expect(fake.sent[0]).not.toContain("\n");
    fake.reply({ id: fake.lastId(), rects: [{ x: 10, y: 20, w: 100, h: 18 }] });
    expect(await pending).toEqual([{ x: 10, y: 20, width: 100, height: 18 }]);
    service.dispose();
  });

  it("an empty phrase is never sent", async () => {
    const fake = fakeHelper();
    const service = new UiaService(() => fake.helper, 1, "win32");
    expect(await service.findText("   ")).toEqual([]);
    expect(fake.sent).toEqual([]);
    service.dispose();
  });

  it("is unavailable off Windows and after dispose, and says quit to the helper", async () => {
    expect(await new UiaService(() => fakeHelper().helper, 1, "linux").snapshot(50)).toBeNull();
    const fake = fakeHelper();
    const service = new UiaService(() => fake.helper, 1, "win32");
    void service.snapshot(500);
    await wait(20);
    service.dispose();
    expect(fake.sent).toContain("quit");
    expect(fake.killed).toBe(true);
    expect(await service.snapshot(50)).toBeNull();
  });

  it("a launcher that throws is survivable", async () => {
    const service = new UiaService(
      () => {
        throw new Error("no powershell");
      },
      1,
      "win32",
    );
    expect(await service.snapshot(100)).toBeNull();
    service.dispose();
  });
});

describe("the embedded helper script", () => {
  it("only reads: no file writes, no clipboard, no network, no process launching", () => {
    expect(UIA_SERVICE_SCRIPT).not.toMatch(/Set-Content|Out-File|Add-Content|New-Item|WriteAllText|Invoke-WebRequest|Invoke-RestMethod|Start-Process|Set-Clipboard/i);
  });

  it("never asks for the Value of a control (what is typed into fields stays unread)", () => {
    expect(UIA_SERVICE_SCRIPT).not.toMatch(/ValuePattern|ValueProperty/);
  });

  it("answers the three commands the service sends", () => {
    for (const command of ['"snapshot"', '"find"', '"quit"']) expect(UIA_SERVICE_SCRIPT).toContain(command);
  });
});
