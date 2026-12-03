import type { Point, Rectangle, Size } from "../../shared/geometry";
import { CUTOUT_MAX_EDGE_PIXELS, cropBitmap } from "./bitmap";
import { selectionFromTrail, toPixelRect } from "./lasso";
import { TemporaryImages } from "./temporaryImages";

/** What Companion needs from the "circle something" machinery. */
export interface SelectionPort {
  /** The hotkey went down: start following the cursor and grab the screen (temporarily). */
  begin(): void;
  /** The hotkey came up: produce the cutout of what was circled. Caller MUST call result.release(). */
  finish(): Promise<SelectionResult | null>;
  /** Abandon everything held, immediately. */
  discard(): void;
}

export interface SelectionResult {
  jpegBase64: string;
  width: number;
  height: number;
  /** The circled area in global screen coordinates (DIP): where to put the pop-up next to. */
  anchor: Rectangle;
  /** No real circle was drawn, so a default area around the cursor was used. */
  isFallback: boolean;
  /** Zeroes the cutout. Call as soon as the answer has been produced (or failed). */
  release(): void;
}

export interface DisplayInfo {
  id: number;
  /** Global position and size in device-independent pixels. */
  bounds: Rectangle;
}

/** Everything that touches the real screen, injected so the logic can be tested with fakes. */
export interface SelectionDependencies {
  getCursor(): Point;
  displayAt(point: Point): DisplayInfo;
  /** Full-resolution BGRA capture of one display. */
  grabDisplay(displayId: number): Promise<{ bitmap: Buffer; width: number; height: number }>;
  /** BGRA -> JPEG, scaled so the longest edge is at most `maxEdge`. */
  encodeJpeg(bitmap: Buffer, size: Size, maxEdge: number): { jpeg: Buffer; width: number; height: number };
  sampleIntervalMs?: number;
  /** Safety net: wipe everything this long after begin()/finish() if the flow is abandoned. */
  expiryMs?: number;
}

const DEFAULT_SAMPLE_INTERVAL_MS = 16;
const DEFAULT_EXPIRY_MS = 120_000;
/** A trail never needs more points than this (about 30 s at 60 Hz); stops runaway memory use. */
const MAX_TRAIL_POINTS = 2000;

/**
 * Follows the cursor while the hotkey is held, grabs the screen once at the start,
 * and on release cuts out the circled area. Everything image-like lives in
 * TemporaryImages and is zeroed as soon as it has served its purpose; nothing is
 * ever written to a file.
 */
export class SelectionService implements SelectionPort {
  /** Full-screen pixels and the crop: only needed until the JPEG exists. */
  private working = new TemporaryImages();
  private capture: Promise<{ bitmap: Buffer; width: number; height: number } | null> | null = null;
  private display: DisplayInfo | null = null;
  private trail: Point[] = [];
  private sampler: NodeJS.Timeout | null = null;

  constructor(private readonly deps: SelectionDependencies) {}

  begin(): void {
    this.discard();
    const startPoint = this.deps.getCursor();
    const display = this.deps.displayAt(startPoint);
    this.display = display;
    this.trail = [startPoint];

    // Grab the screen NOW, before the user's hand covers things, in parallel with the drawing.
    this.working.wipeAfter(this.deps.expiryMs ?? DEFAULT_EXPIRY_MS);
    this.capture = this.deps
      .grabDisplay(display.id)
      .then((grabbed) => {
        this.working.hold(grabbed.bitmap);
        return grabbed;
      })
      .catch((error) => {
        console.warn(`[ask] screen grab failed: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      });

    this.sampler = setInterval(() => {
      if (this.trail.length < MAX_TRAIL_POINTS) this.trail.push(this.deps.getCursor());
    }, this.deps.sampleIntervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS);
  }

  async finish(): Promise<SelectionResult | null> {
    this.stopSampling();
    const display = this.display;
    const capturePromise = this.capture;
    if (!display || !capturePromise) return null;
    this.trail.push(this.deps.getCursor()); // include the final position

    const grabbed = await capturePromise;
    if (!grabbed || this.display !== display) {
      this.discard();
      return null;
    }

    const output = new TemporaryImages();
    try {
      const localTrail = this.trail.map((point) => ({ x: point.x - display.bounds.x, y: point.y - display.bounds.y }));
      const selection = selectionFromTrail(localTrail, { width: display.bounds.width, height: display.bounds.height });
      if (!selection) return null;

      // Use the real pixel/DIP ratio of this capture rather than assuming a scale factor.
      const scaleFactor = grabbed.width / display.bounds.width;
      const pixelRect = toPixelRect(selection.rect, scaleFactor, { width: grabbed.width, height: grabbed.height });
      const cropped = this.working.hold(cropBitmap(grabbed.bitmap, grabbed, pixelRect));

      const encoded = this.deps.encodeJpeg(cropped, { width: pixelRect.width, height: pixelRect.height }, CUTOUT_MAX_EDGE_PIXELS);
      output.hold(encoded.jpeg);
      output.wipeAfter(this.deps.expiryMs ?? DEFAULT_EXPIRY_MS);

      return {
        jpegBase64: encoded.jpeg.toString("base64"),
        width: encoded.width,
        height: encoded.height,
        anchor: {
          x: display.bounds.x + selection.rect.x,
          y: display.bounds.y + selection.rect.y,
          width: selection.rect.width,
          height: selection.rect.height,
        },
        isFallback: selection.isFallback,
        release: () => output.wipe(),
      };
    } catch (error) {
      output.wipe();
      throw error;
    } finally {
      // The full-screen pixels and the crop are no longer needed, whatever happened.
      this.working.wipe();
      this.capture = null;
      this.display = null;
      this.trail = [];
    }
  }

  discard(): void {
    this.stopSampling();
    this.working.wipe();
    this.capture = null;
    this.display = null;
    this.trail = [];
  }

  /** For tests/diagnostics: how many buffers are currently held. */
  get heldBufferCount(): number {
    return this.working.heldCount;
  }

  private stopSampling(): void {
    if (this.sampler) clearInterval(this.sampler);
    this.sampler = null;
  }
}
