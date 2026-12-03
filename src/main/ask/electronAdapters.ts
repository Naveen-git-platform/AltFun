import { desktopCapturer, nativeImage, screen } from "electron";
import { sizeForUpload } from "./bitmap";
import type { SelectionDependencies } from "./selectionService";

/**
 * The real-screen side of "circle to ask". Everything here stays in memory: the
 * capture is read as raw pixels (`toBitmap`), the JPEG is produced in memory, and
 * nothing is ever written to a file.
 */
export function createSelectionDependencies(): SelectionDependencies {
  return {
    getCursor: () => screen.getCursorScreenPoint(),

    displayAt(point) {
      const display = screen.getDisplayNearestPoint(point);
      return { id: display.id, bounds: { ...display.bounds } };
    },

    async grabDisplay(displayId) {
      const displays = screen.getAllDisplays();
      const display = displays.find((candidate) => candidate.id === displayId) ?? screen.getPrimaryDisplay();
      // Full physical resolution (not the 1280 px size used for the buddy), so small text stays legible in the crop.
      const width = Math.round(display.bounds.width * display.scaleFactor);
      const height = Math.round(display.bounds.height * display.scaleFactor);

      const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width, height } });
      const source =
        sources.find((candidate) => candidate.display_id === String(display.id)) ??
        sources[displays.findIndex((candidate) => candidate.id === display.id)];
      if (!source) throw new Error("No capture source for the display.");

      const size = source.thumbnail.getSize();
      return { bitmap: source.thumbnail.toBitmap(), width: size.width, height: size.height };
    },

    encodeJpeg(bitmap, size, maxEdge) {
      let image = nativeImage.createFromBitmap(bitmap, size); // Windows captures are BGRA
      const target = sizeForUpload(size, maxEdge);
      if (target.width !== size.width || target.height !== size.height) {
        image = image.resize({ width: target.width, height: target.height, quality: "good" });
      }
      const finalSize = image.getSize();
      return { jpeg: image.toJPEG(85), width: finalSize.width, height: finalSize.height };
    },
  };
}
