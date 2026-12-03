import { BrowserWindow, screen, type Display } from "electron";
import path from "node:path";
import {
  Channels,
  type OverlayCursorUpdate,
  type OverlayHighlightCommand,
  type OverlayPointCommand,
  type PointCommand,
  type VoiceState,
} from "../shared/ipc";

const CURSOR_POLL_INTERVAL_MS = 16;

/**
 * One transparent, click-through, always-on-top window per display. The buddy
 * is drawn inside whichever overlay belongs to the display the cursor is on.
 *
 * Overlays are click-through, so the renderer never receives mouse events;
 * instead the main process polls the real cursor position and pushes it.
 */
export class OverlayManager {
  private readonly overlayWindowsByDisplayId = new Map<number, BrowserWindow>();
  private cursorPollTimer: NodeJS.Timeout | null = null;
  private lastSentCursorKey = "";
  /** While pointing, the buddy is pinned to the target's display. */
  private pointingDisplayId: number | null = null;
  private pointSequence = 0;
  private isBuddyVisible = false;
  private latestState: VoiceState = "idle";
  private readonly readyDisplayIds = new Set<number>();
  private readonly callbacksWaitingForDisplay = new Map<number, Array<() => void>>();

  constructor(private readonly preloadScriptPath: string, private readonly overlayHtmlPath: string) {}

  /** (Re)creates overlays to match the current display layout. */
  rebuildForCurrentDisplays(): void {
    for (const window of this.overlayWindowsByDisplayId.values()) window.destroy();
    this.overlayWindowsByDisplayId.clear();
    this.readyDisplayIds.clear();
    this.callbacksWaitingForDisplay.clear();
    // The windows that would have reported "point finished" no longer exist; without
    // this the buddy would stay pinned to a dead display and never hide.
    this.pointingDisplayId = null;

    for (const display of screen.getAllDisplays()) {
      this.overlayWindowsByDisplayId.set(display.id, this.createOverlayWindow(display));
    }
    this.lastSentCursorKey = "";
  }

  /** Runs `callback` once that display's overlay page has loaded (now, if it already has). */
  private whenOverlayReady(displayId: number, callback: () => void): void {
    if (this.readyDisplayIds.has(displayId)) {
      callback();
      return;
    }
    const waiting = this.callbacksWaitingForDisplay.get(displayId) ?? [];
    waiting.push(callback);
    this.callbacksWaitingForDisplay.set(displayId, waiting);
  }

  private createOverlayWindow(display: Display): BrowserWindow {
    const window = new BrowserWindow({
      ...display.bounds,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      alwaysOnTop: true,
      webPreferences: {
        preload: this.preloadScriptPath,
        contextIsolation: true,
        sandbox: true,
      },
    });

    window.setAlwaysOnTop(true, "screen-saver");
    window.setIgnoreMouseEvents(true);
    // Hide from screen capture so the model sees the user's content, not us.
    window.setContentProtection(true);
    void window.loadFile(this.overlayHtmlPath);

    // IPC sent before the page finishes loading is silently dropped, so replay
    // the current state the moment the renderer can hear us.
    window.webContents.once("did-finish-load", () => {
      this.readyDisplayIds.add(display.id);
      window.webContents.send(Channels.overlayVisible, this.isBuddyVisible);
      window.webContents.send(Channels.overlayState, this.latestState);
      this.lastSentCursorKey = "";
      for (const callback of this.callbacksWaitingForDisplay.get(display.id) ?? []) callback();
      this.callbacksWaitingForDisplay.delete(display.id);
    });

    window.once("ready-to-show", () => {
      window.showInactive();
      // On mixed-DPI setups the initial bounds can land on the wrong scale
      // factor; applying them again once visible corrects it.
      window.setBounds(display.bounds);
    });
    return window;
  }

  setBuddyVisible(isVisible: boolean): void {
    this.isBuddyVisible = isVisible;
    this.sendToAll(Channels.overlayVisible, isVisible);
    if (isVisible) this.startCursorPolling();
    else this.stopCursorPolling();
  }

  setVoiceState(state: VoiceState): void {
    this.latestState = state;
    this.sendToAll(Channels.overlayState, state);
  }

  /** Glows around exact controls or words on one display (and clears any highlight on another). */
  highlight(displayId: number, rects: OverlayHighlightCommand["rects"]): void {
    const overlayWindow = this.overlayWindowsByDisplayId.get(displayId);
    if (!overlayWindow || rects.length === 0) return;
    for (const [otherId, other] of this.overlayWindowsByDisplayId) {
      if (otherId !== displayId && !other.isDestroyed()) other.webContents.send(Channels.overlayClearHighlight);
    }
    this.whenOverlayReady(displayId, () => {
      const payload: OverlayHighlightCommand = { rects };
      if (!overlayWindow.isDestroyed()) overlayWindow.webContents.send(Channels.overlayHighlight, payload);
    });
  }

  clearHighlight(): void {
    this.sendToAll(Channels.overlayClearHighlight, undefined);
  }

  /** While on, every overlay draws the path the cursor takes (the "circle" the user is drawing). */
  setTrailMode(isOn: boolean): void {
    this.sendToAll(Channels.overlayTrailMode, isOn);
  }

  setAudioLevel(level: number): void {
    this.sendToAll(Channels.overlayAudioLevel, level);
  }

  /** Sends the buddy flying to a display-local point on the given display. */
  pointAt(displayId: number, command: PointCommand): boolean {
    const overlayWindow = this.overlayWindowsByDisplayId.get(displayId);
    if (!overlayWindow) return false;

    // A previous point on a DIFFERENT display must stop, or two buddies would be on screen.
    const previousDisplayId = this.pointingDisplayId;
    if (previousDisplayId !== null && previousDisplayId !== displayId) {
      this.overlayWindowsByDisplayId.get(previousDisplayId)?.webContents.send(Channels.overlayCancelPoint);
    }

    const sequence = ++this.pointSequence;
    this.pointingDisplayId = displayId;
    this.setBuddyVisible(true);
    this.lastSentCursorKey = "";
    this.whenOverlayReady(displayId, () => {
      const payload: OverlayPointCommand = { ...command, sequence };
      if (!overlayWindow.isDestroyed()) overlayWindow.webContents.send(Channels.overlayPoint, payload);
    });
    return true;
  }

  /**
   * Called when an overlay reports its flight, hold and return finished. Only the
   * NEWEST point may clear the pinned state: a stale one finishing late must not
   * make a still-flying buddy look idle (which would let it be hidden mid-flight).
   */
  notifyPointFinished(sequence: number): void {
    if (sequence !== this.pointSequence) return;
    this.pointingDisplayId = null;
    this.lastSentCursorKey = "";
  }

  get isPointing(): boolean {
    return this.pointingDisplayId !== null;
  }

  private startCursorPolling(): void {
    if (this.cursorPollTimer) return;
    this.cursorPollTimer = setInterval(() => this.pushCursorPosition(), CURSOR_POLL_INTERVAL_MS);
  }

  private stopCursorPolling(): void {
    if (!this.cursorPollTimer) return;
    clearInterval(this.cursorPollTimer);
    this.cursorPollTimer = null;
  }

  private pushCursorPosition(): void {
    const cursorPoint = screen.getCursorScreenPoint();
    const cursorDisplay = screen.getDisplayNearestPoint(cursorPoint);
    const activeDisplayId = this.pointingDisplayId ?? cursorDisplay.id;

    const cursorKey = `${cursorPoint.x},${cursorPoint.y},${activeDisplayId}`;
    if (cursorKey === this.lastSentCursorKey) return;
    this.lastSentCursorKey = cursorKey;

    for (const [displayId, window] of this.overlayWindowsByDisplayId) {
      if (window.isDestroyed()) continue;
      const display = screen.getAllDisplays().find((candidate) => candidate.id === displayId);
      if (!display) continue;
      const update: OverlayCursorUpdate = {
        x: cursorPoint.x - display.bounds.x,
        y: cursorPoint.y - display.bounds.y,
        isActiveDisplay: displayId === activeDisplayId,
      };
      window.webContents.send(Channels.overlayCursor, update);
    }
  }

  private sendToAll(channel: string, payload: unknown): void {
    for (const window of this.overlayWindowsByDisplayId.values()) {
      if (!window.isDestroyed()) window.webContents.send(channel, payload);
    }
  }

  destroy(): void {
    this.stopCursorPolling();
    for (const window of this.overlayWindowsByDisplayId.values()) window.destroy();
    this.overlayWindowsByDisplayId.clear();
  }

  /** Renders one overlay's own contents (not the desktop behind it) to PNG. For diagnostics. */
  async snapshotOverlay(displayId: number): Promise<Buffer | null> {
    const window = this.overlayWindowsByDisplayId.get(displayId);
    if (!window || window.isDestroyed()) return null;
    return (await window.webContents.capturePage()).toPNG();
  }

  /** Reads the buddy's live DOM state from one overlay. For diagnostics. */
  async inspectOverlay(displayId: number): Promise<string | null> {
    const window = this.overlayWindowsByDisplayId.get(displayId);
    if (!window || window.isDestroyed()) return null;
    return window.webContents.executeJavaScript(`(() => {
      const buddy = document.getElementById('buddy');
      const bubble = document.getElementById('bubble');
      const rect = document.getElementById('triangle').getBoundingClientRect();
      return JSON.stringify({
        classes: buddy.className, state: buddy.dataset.state, transform: buddy.style.transform,
        opacity: getComputedStyle(buddy).opacity, bubbleText: bubble.textContent,
        triangleRect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
        viewport: { w: innerWidth, h: innerHeight },
      });
    })()`);
  }

  /** For tests/diagnostics. */
  get overlayCount(): number {
    return this.overlayWindowsByDisplayId.size;
  }
}

export function preloadPathFor(distRoot: string): string {
  return path.join(distRoot, "preload", "preload.js");
}
