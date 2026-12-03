import { BrowserWindow, screen, type Tray } from "electron";
import { glassWindowOptions, supportsAcrylic } from "./glass";

const PANEL_WIDTH = 340;
const PANEL_HEIGHT = 640;
const EDGE_MARGIN = 8;

/**
 * The tray dropdown: a frameless always-on-top window that dismisses itself
 * when it loses focus, positioned just above the tray icon.
 */
export class PanelWindow {
  private readonly window: BrowserWindow;
  private lastHiddenAt = 0;

  constructor(preloadScriptPath: string, panelHtmlPath: string, private readonly tray: Tray) {
    const glass = supportsAcrylic(process.getSystemVersion());
    this.window = new BrowserWindow({
      width: PANEL_WIDTH,
      height: PANEL_HEIGHT,
      show: false,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      fullscreenable: false,
      ...glassWindowOptions(glass),
      webPreferences: { preload: preloadScriptPath, contextIsolation: true, sandbox: true },
    });
    this.window.setContentProtection(true);
    void this.window.loadFile(panelHtmlPath, glass ? { query: { glass: "1" } } : undefined);
    this.window.on("blur", () => this.hide());
  }

  get webContents() {
    return this.window.webContents;
  }

  toggle(): void {
    if (this.window.isVisible()) {
      this.hide();
      return;
    }
    // The tray click that dismissed us (via blur) fires before this toggle;
    // without this guard the panel would immediately re-open.
    if (Date.now() - this.lastHiddenAt < 250) return;
    this.positionAboveTray();
    this.window.show();
    this.window.focus();
  }

  private hide(): void {
    if (!this.window.isVisible()) return;
    this.window.hide();
    this.lastHiddenAt = Date.now();
  }

  private positionAboveTray(): void {
    const trayBounds = this.tray.getBounds();
    const display = screen.getDisplayNearestPoint({ x: trayBounds.x, y: trayBounds.y });
    const workArea = display.workArea;

    const desiredX = Math.round(trayBounds.x + trayBounds.width / 2 - PANEL_WIDTH / 2);
    const x = Math.max(workArea.x + EDGE_MARGIN, Math.min(desiredX, workArea.x + workArea.width - PANEL_WIDTH - EDGE_MARGIN));
    const y = workArea.y + workArea.height - PANEL_HEIGHT - EDGE_MARGIN;
    this.window.setPosition(x, y);
  }

  destroy(): void {
    this.window.destroy();
  }
}
