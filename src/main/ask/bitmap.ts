import type { Rectangle, Size } from "../../shared/geometry";

/**
 * Raw-pixel helpers for the cutout. Windows screen captures are BGRA, 4 bytes per
 * pixel, rows top to bottom with no padding. Working on plain Buffers (not opaque
 * image objects) is what lets us zero the pixels when we are done with them.
 */
export const BYTES_PER_PIXEL = 4;

/** Copies `rect` out of a full BGRA bitmap into a NEW buffer. The source is not modified. */
export function cropBitmap(source: Buffer, sourceSize: Size, rect: Rectangle): Buffer {
  if (source.length < sourceSize.width * sourceSize.height * BYTES_PER_PIXEL) {
    throw new Error("Bitmap is smaller than its stated size.");
  }
  if (
    rect.x < 0 || rect.y < 0 || rect.width < 1 || rect.height < 1 ||
    rect.x + rect.width > sourceSize.width || rect.y + rect.height > sourceSize.height
  ) {
    throw new Error("Crop rectangle is outside the bitmap.");
  }

  const cropped = Buffer.allocUnsafe(rect.width * rect.height * BYTES_PER_PIXEL);
  const sourceRowBytes = sourceSize.width * BYTES_PER_PIXEL;
  const croppedRowBytes = rect.width * BYTES_PER_PIXEL;
  for (let row = 0; row < rect.height; row++) {
    const from = (rect.y + row) * sourceRowBytes + rect.x * BYTES_PER_PIXEL;
    source.copy(cropped, row * croppedRowBytes, from, from + croppedRowBytes);
  }
  return cropped;
}

/** Longest edge sent to the model: keeps the upload small without making text unreadable. */
export const CUTOUT_MAX_EDGE_PIXELS = 1280;

/** Size to scale a cutout to so its longest edge is at most `maxEdge` (never upscales). */
export function sizeForUpload(size: Size, maxEdge: number = CUTOUT_MAX_EDGE_PIXELS): Size {
  const longest = Math.max(size.width, size.height);
  if (longest <= maxEdge) return size;
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) };
}
