import { BrowserWindow, screen } from "electron";
import { glassWindowOptions, supportsAcrylic } from "../glass";
import type { Rectangle } from "../../shared/geometry";
import { Channels, type AnswerPopupState } from "../../shared/ipc";
import type { AnswerPopupPort } from "./answerPort";
import { placePopup } from "./placement";

const POPUP_WIDTH = 420;
const POPUP_HEIGHT = 320;

/**
 * The small answer window that appears next to the circled area. It is a dumb view:
 * main owns the text (so a copy button never trusts a window to say what to copy),
 * and closing it forgets the text.
 */
export class AnswerPopup implements AnswerPopupPort {
  private window: BrowserWindow | null = null;
  private pageReady: Promise<void> | null = null;
  private currentText = "";

  constructor(private readonly preloadScriptPath: string, private readonly answerHtmlPath: string) {}

  /** The text a "Copy" click should put on the clipboard. */
  get textToCopy(): string {
    return this.currentText;
  }

  /** The window's web contents, so the IPC handlers can check who is calling. */
  get webContents() {
    return this.window && !this.window.isDestroyed() ? this.window.webContents : null;
  }

  show(anchor: Rectangle | null, state: AnswerPopupState): void {
    const window = this.ensureWindow();
    const display = anchor
      ? screen.getDisplayMatching({ x: anchor.x, y: anchor.y, width: anchor.width, height: anchor.height })
      : screen.getPrimaryDisplay();
    const position = placePopup(anchor, { width: POPUP_WIDTH, height: POPUP_HEIGHT }, display.workArea);
    window.setBounds({ ...position, width: POPUP_WIDTH, height: POPUP_HEIGHT });
    this.currentText = state.text;
    void this.pageReady?.then(() => {
      if (window.isDestroyed()) return;
      window.webContents.send(Channels.answerState, state);
      // Don't steal keyboard focus from the mail/app the user is working in.
      window.showInactive();
    });
  }

  update(state: AnswerPopupState): void {
    this.currentText = state.text;
    const window = this.window;
    if (window && !window.isDestroyed()) window.webContents.send(Channels.answerState, state);
  }

  hide(): void {
    this.currentText = "";
    const window = this.window;
    if (!window || window.isDestroyed()) return;
    // Clear the page first so the text isn't sitting in a hidden window.
    window.webContents.send(Channels.answerState, { phase: "done", question: null, text: "" } satisfies AnswerPopupState);
    window.hide();
  }

  destroy(): void {
    this.window?.destroy();
    this.window = null;
  }

  private ensureWindow(): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) return this.window;
    const glass = supportsAcrylic(process.getSystemVersion());
    const window = new BrowserWindow({
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
      show: false,
      frame: false,
      resizable: true,
      minWidth: 300,
      minHeight: 160,
      skipTaskbar: true,
      alwaysOnTop: true,
      fullscreenable: false,
      ...glassWindowOptions(glass),
      webPreferences: { preload: this.preloadScriptPath, contextIsolation: true, sandbox: true },
    });
    window.setAlwaysOnTop(true, "screen-saver");
    // Keep the pop-up out of any later screenshot (the model should never see the assistant).
    window.setContentProtection(true);
    window.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.key === "Escape") {
        event.preventDefault();
        this.hide();
      }
    });
    window.on("closed", () => {
      this.window = null;
      this.pageReady = null;
    });
    this.pageReady = window.loadFile(this.answerHtmlPath, glass ? { query: { glass: "1" } } : undefined).then(() => {});
    this.window = window;
    return window;
  }
}
