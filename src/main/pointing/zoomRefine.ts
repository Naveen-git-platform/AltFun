import { CUTOUT_MAX_EDGE_PIXELS, cropBitmap } from "../ask/bitmap";
import { fitInside, toPixelRect } from "../ask/lasso";
import type { SelectionDependencies } from "../ask/selectionService";
import type { ChatProvider } from "../providers/types";
import { boxCentreInPixels, type Point, type Rectangle, type Size } from "../../shared/geometry";
import { parsePointTag, type NormalisedBox } from "../../shared/pointTag";
import { ZOOM_LOCATE_PROMPT } from "../../shared/prompt";

/**
 * Second look for the arrow.
 *
 * MEASURED (see docs/measurements): asking for a box on the whole 1280 px screenshot puts the
 * arrow on the target about 59% of the time; asking AGAIN about a close-up crop of the area
 * around that first answer, taken at the screen's full resolution, raises it to about 90%
 * with a median error of 1 px. So a pointing reply is answered in two passes: a quick coarse
 * box, then a precise one from the zoomed crop.
 *
 * The full-resolution pixels exist only in memory and the crop is zeroed here as soon as the
 * model has answered; the caller zeroes the full frame.
 */
export interface PixelFrame {
  /** BGRA pixels of a whole display at full resolution. */
  bitmap: Buffer;
  width: number;
  height: number;
}

/** How much of the screen the close-up covers, in device-independent pixels. Measured best of those tried. */
export const ZOOM_REGION_DIP: Size = { width: 520, height: 340 };

/** A target already this big needs no close-up: the coarse answer is inside it. */
const LARGE_TARGET_DIP = { width: 400, height: 200 };

export function shouldRefine(box: NormalisedBox, displaySize: Size): boolean {
  const widthDip = ((box.xmax - box.xmin) / 1000) * displaySize.width;
  const heightDip = ((box.ymax - box.ymin) / 1000) * displaySize.height;
  return !(widthDip >= LARGE_TARGET_DIP.width && heightDip >= LARGE_TARGET_DIP.height);
}

export interface ZoomRefineInput {
  chat: ChatProvider;
  frame: PixelFrame;
  displayBounds: Rectangle;
  /** The first (coarse) answer in global screen coordinates (DIP). */
  coarse: Point;
  /** What the user asked for, so the close-up question matches. */
  question: string;
  encodeJpeg: SelectionDependencies["encodeJpeg"];
  signal?: AbortSignal;
}

/** Returns the refined point in global screen coordinates (DIP), or null if the close-up found nothing. */
export async function refineByZoom(input: ZoomRefineInput): Promise<Point | null> {
  const { frame, displayBounds } = input;
  const local = { x: input.coarse.x - displayBounds.x, y: input.coarse.y - displayBounds.y };
  const region = fitInside(
    { x: local.x - ZOOM_REGION_DIP.width / 2, y: local.y - ZOOM_REGION_DIP.height / 2, ...ZOOM_REGION_DIP },
    { width: displayBounds.width, height: displayBounds.height },
  );
  const pixelRect = toPixelRect(region, frame.width / displayBounds.width, { width: frame.width, height: frame.height });

  const cropped = cropBitmap(frame.bitmap, frame, pixelRect);
  const encoded = input.encodeJpeg(cropped, { width: pixelRect.width, height: pixelRect.height }, CUTOUT_MAX_EDGE_PIXELS);
  cropped.fill(0);

  let reply: string;
  try {
    reply = await input.chat.streamChat({
      images: [
        {
          jpegBase64: encoded.jpeg.toString("base64"),
          label: "a crop of the screen (image dimensions: " + encoded.width + "x" + encoded.height + " pixels)",
        },
      ],
      systemPrompt: ZOOM_LOCATE_PROMPT,
      history: [],
      userPrompt: input.question,
      signal: input.signal,
    });
  } finally {
    encoded.jpeg.fill(0);
  }

  const box = parsePointTag(reply).box;
  if (!box) return null;
  const centre = boxCentreInPixels(box, { width: region.width, height: region.height }); // crop-local DIP
  return { x: displayBounds.x + region.x + centre.x, y: displayBounds.y + region.y + centre.y };
}

/** Zeroes and drops any full-resolution pixels held by these captures. Safe to call repeatedly. */
export function wipeCapturePixels(captures: ReadonlyArray<{ pixels?: PixelFrame }>): void {
  for (const capture of captures) {
    capture.pixels?.bitmap.fill(0);
    delete capture.pixels;
  }
}
