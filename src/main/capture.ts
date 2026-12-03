import { desktopCapturer, screen, type Display } from "electron";
import { SCREENSHOT_MAX_EDGE_PIXELS, fitLongestEdge, type Rectangle } from "../shared/geometry";
import { captureLabel, matchSources, orderCursorFirst, thumbnailBoxEdge } from "./displayPlan";
import type { PixelFrame } from "./pointing/zoomRefine";

/** JPEG quality for the screenshot sent to the model. */
const JPEG_QUALITY = 80;

export interface ScreenCapture {
  display: Display;
  jpegBase64: string;
  /** Pixel size of the JPEG: the coordinate space the model answers in. */
  screenshotWidth: number;
  screenshotHeight: number;
  /** Display bounds in device-independent pixels (what overlay windows use). */
  displayBounds: Rectangle;
  isCursorScreen: boolean;
  /** Text label shown to the model beside the image. */
  label: string;
  /**
   * Full-resolution pixels of this display, kept in memory ONLY when asked for (retainPixels), so
   * the arrow can be placed precisely from a close-up. The caller must zero them when done
   * (see wipeCapturePixels). Never written anywhere.
   */
  pixels?: PixelFrame;
}

/**
 * Captures every display, cursor display first, so the model's "screen N" and
 * our `captures[N - 1]` always agree.
 *
 * Our own windows are invisible to the capture because they enable content
 * protection (WDA_EXCLUDEFROMCAPTURE on Windows 10 2004+), the equivalent of
 * excluding the app's windows from the capture filter.
 */
export async function captureAllScreens(
  options: { maxEdgePixels?: number; retainPixels?: boolean } = {},
): Promise<ScreenCapture[]> {
  const maxEdge = options.maxEdgePixels ?? SCREENSHOT_MAX_EDGE_PIXELS;
  const cursorPoint = screen.getCursorScreenPoint();
  const cursorDisplay = screen.getDisplayNearestPoint(cursorPoint);

  const displays = orderCursorFirst(screen.getAllDisplays(), cursorDisplay.id);

  if (displays.length === 0) throw new Error("No display available for capture");

  // Ask for a square thumbnail box; Electron scales the screen to fit inside
  // it, preserving aspect ratio, so the long edge ends up at the box size. When full-resolution
  // pixels are wanted the box is the largest physical display edge, and the model's smaller
  // screenshot is derived from that one capture (one grab instead of two).
  const boxEdge = thumbnailBoxEdge(displays, maxEdge, Boolean(options.retainPixels));
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: boxEdge, height: boxEdge },
  });

  // Match every display to its capture source FIRST. A display with no source is dropped
  // here, before labels are numbered, so "screen N" always equals captures[N - 1]; numbering
  // before dropping would let the model's :screen2 resolve to the wrong monitor.
  const matched = matchSources(displays, screen.getAllDisplays(), sources);

  const captures: ScreenCapture[] = matched.map(({ display, source }, matchedIndex) => {
    // Normalise to exactly the size we advertise, in case the OS handed back a
    // thumbnail at a slightly different scale.
    const targetSize = fitLongestEdge(display.bounds, maxEdge);
    let thumbnail = source.thumbnail;
    const actualSize = thumbnail.getSize();
    const pixels: PixelFrame | undefined = options.retainPixels
      ? { bitmap: thumbnail.toBitmap(), width: actualSize.width, height: actualSize.height }
      : undefined;
    if (actualSize.width !== targetSize.width || actualSize.height !== targetSize.height) {
      thumbnail = thumbnail.resize({ ...targetSize, quality: "best" });
    }

    const isCursorScreen = display.id === cursorDisplay.id;
    const label = captureLabel(matchedIndex, matched.length, isCursorScreen);

    return {
      display,
      jpegBase64: thumbnail.toJPEG(JPEG_QUALITY).toString("base64"),
      screenshotWidth: targetSize.width,
      screenshotHeight: targetSize.height,
      displayBounds: { ...display.bounds },
      isCursorScreen,
      label,
      ...(pixels ? { pixels } : {}),
    };
  });

  if (captures.length === 0) throw new Error("Failed to capture any screen");
  return captures;
}
