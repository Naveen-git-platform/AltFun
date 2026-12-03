import { BrowserWindow, clipboard, screen } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { Companion } from "../companion";
import type { AnswerPopup } from "../ask/answerPopup";
import type { OverlayManager } from "../overlays";
import type { SelectionService } from "../ask/selectionService";

/**
 * `npm run asktest`: drives the REAL "circle something and ask" feature end to end, on this
 * PC, with a made-up email in a test window (so none of your own content is involved):
 *
 *   real Alt+Space key events -> the real keyboard hook swallows Space -> hold detected ->
 *   real cursor movement draws the circle -> real screen capture and crop -> real model call ->
 *   answer shows in the real pop-up -> Copy puts it on the clipboard -> Close hides it.
 *
 * It moves your mouse and presses Alt+Space for about ten seconds; leave the mouse alone.
 * The clipboard and cursor position are saved and restored.
 */
interface AskTestContext {
  companion: Companion;
  answerPopup: AnswerPopup;
  selection: SelectionService;
  overlays: OverlayManager;
  snapshotDirectory: string;
}

const EMAIL_TEXT = "Hi Alex, can we move our meeting from Thursday to Friday at 3pm? Let me know if that works. Thanks, Sam";

export async function runAskTest(context: AskTestContext): Promise<boolean> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require("koffi");
  const user32 = koffi.load("user32.dll");
  const keybdEvent = user32.func("void __stdcall keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, uintptr dwExtraInfo)");
  const setCursorPos = user32.func("bool __stdcall SetCursorPos(int x, int y)");
  const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const VK_MENU = 0x12;
  const VK_SPACE = 0x20;
  const keyDown = (code: number) => keybdEvent(code, 0, 0, 0);
  const keyUp = (code: number) => keybdEvent(code, 0, 2, 0);

  const report: Record<string, unknown> = {};
  const display = screen.getPrimaryDisplay();
  const savedCursor = screen.getCursorScreenPoint();
  const savedClipboard = await clipboard.readText();

  // 1) A test window with a made-up email, big and readable, in the middle of the screen.
  const width = 700;
  const height = 240;
  const testWindow = new BrowserWindow({
    x: display.bounds.x + Math.round((display.bounds.width - width) / 2),
    y: display.bounds.y + Math.round((display.bounds.height - height) / 2),
    width,
    height,
    frame: false,
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    backgroundColor: "#ffffff",
  });
  testWindow.setAlwaysOnTop(true, "pop-up-menu");
  await testWindow.loadURL(
    "data:text/html;charset=utf-8," +
      encodeURIComponent(
        `<body style="margin:0;padding:28px;font:26px/1.45 Segoe UI,Arial;color:#111;background:#fff">
         <div style="color:#555;font-size:18px">From: Sam &nbsp;|&nbsp; Subject: Meeting</div><p>${EMAIL_TEXT}</p></body>`,
      ),
  );
  testWindow.showInactive();
  await sleep(900);

  try {
    // 2) Hold Alt+Space (real key events).
    keyDown(VK_MENU);
    await sleep(40);
    keyDown(VK_SPACE);
    await sleep(350);
    report.stateWhileHolding = context.companion.currentState;
    report.listeningMode = context.companion.getStatus().listeningMode;

    // 3) Circle the email with the real cursor: an ellipse around the test window.
    const bounds = testWindow.getBounds();
    const centreX = bounds.x + bounds.width / 2;
    const centreY = bounds.y + bounds.height / 2;
    const radiusX = bounds.width / 2 + 30;
    const radiusY = bounds.height / 2 + 30;
    const steps = 32;
    for (let step = 0; step <= steps; step++) {
      const angle = (step / steps) * Math.PI * 2 - Math.PI / 2;
      const physical = screen.dipToScreenPoint({
        x: Math.round(centreX + Math.cos(angle) * radiusX),
        y: Math.round(centreY + Math.sin(angle) * radiusY),
      });
      setCursorPos(physical.x, physical.y);
      if (step === Math.floor(steps * 0.7)) {
        const trailImage = await context.overlays.snapshotOverlay(display.id);
        if (trailImage) fs.writeFileSync(path.join(context.snapshotDirectory, "asktest-trail.png"), trailImage);
      }
      await sleep(28);
    }

    // 4) Release.
    keyUp(VK_SPACE);
    await sleep(30);
    keyUp(VK_MENU);

    // 5) Wait for the answer to be complete in the pop-up.
    const popupView = async () => {
      const contents = context.answerPopup.webContents;
      if (!contents) return null;
      return (await contents.executeJavaScript(
        `({ cls: document.getElementById('answer').className, text: document.getElementById('answer').textContent,
            copyDisabled: document.getElementById('copy').disabled, question: document.getElementById('question').textContent })`,
      )) as { cls: string; text: string; copyDisabled: boolean; question: string };
    };
    let view = await popupView();
    const deadline = Date.now() + 70_000;
    while (Date.now() < deadline && !(view && view.cls === "" && view.text.length > 0) && !(view && view.cls === "error")) {
      await sleep(400);
      view = await popupView();
    }
    report.popupClass = view?.cls === "" ? "answer" : view?.cls;
    report.answer = view?.text;
    report.copyEnabled = view ? !view.copyDisabled : null;
    report.stateAfter = context.companion.currentState;
    report.bufferedImagesHeldAfter = context.selection.heldBufferCount;

    // 6) Copy puts the answer on the clipboard; Close hides the pop-up.
    if (view && view.cls === "") {
      await clipboard.writeText("");
      await context.answerPopup.webContents!.executeJavaScript("document.getElementById('copy').click()");
      await sleep(300);
      report.clipboardMatchesAnswer = (await clipboard.readText()) === view.text;

      const popupShot = await context.answerPopup.webContents!.capturePage();
      fs.writeFileSync(path.join(context.snapshotDirectory, "asktest-popup.png"), popupShot.toPNG());

      await context.answerPopup.webContents!.executeJavaScript("document.getElementById('done').click()");
      await sleep(300);
      report.copyAfterClose = context.answerPopup.textToCopy === "";
    }

    const lower = String(report.answer ?? "").toLowerCase();
    const passed =
      report.stateWhileHolding === "listening" &&
      report.listeningMode === "ask" &&
      report.popupClass === "answer" &&
      /friday|works|thursday|meeting|3/.test(lower) &&
      report.clipboardMatchesAnswer === true &&
      report.bufferedImagesHeldAfter === 0 &&
      report.copyAfterClose === true;
    report.passed = passed;
    console.log(`ASKTEST ${JSON.stringify(report)}`);
    return passed;
  } finally {
    keyUp(VK_SPACE);
    keyUp(VK_MENU);
    testWindow.destroy();
    const restored = screen.dipToScreenPoint(savedCursor);
    setCursorPos(restored.x, restored.y);
    await clipboard.writeText(savedClipboard);
  }
}
