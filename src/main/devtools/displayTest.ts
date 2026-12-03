import { screen } from "electron";
import { captureAllScreens } from "../capture";
import type { OverlayManager } from "../overlays";
import { wipeCapturePixels } from "../pointing/zoomRefine";

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * `npm run displaytest`: the hardware half of the multi-monitor check.
 *
 * The unit tests prove the arithmetic and numbering for many layouts, but only a real second
 * monitor can show that Windows reports it the way the tests assume. This prints what Windows
 * reports and what the capture produced, flags anything inconsistent, then flies the arrow to
 * the centre and two corners of EVERY display, labelled with its number, so you can watch it land
 * on the right screen. It sends nothing anywhere and saves nothing (the capture only measures how
 * much of each screen is non-black, then is zeroed).
 */
export async function runDisplayTest(overlays: OverlayManager): Promise<boolean> {
  const displays = screen.getAllDisplays();
  const cursor = screen.getCursorScreenPoint();
  const problems: string[] = [];

  console.log(`DISPLAYTEST ${displays.length} display(s) reported by Windows:`);
  for (const display of displays) {
    const { x, y, width, height } = display.bounds;
    const physical = `${Math.round(width * display.scaleFactor)}x${Math.round(height * display.scaleFactor)}`;
    console.log(
      `  id ${display.id}: ${width}x${height} DIP at (${x},${y}), scale ${display.scaleFactor} (physical ${physical}), rotation ${display.rotation}${display.id === screen.getPrimaryDisplay().id ? ", primary" : ""}`,
    );
  }
  console.log(`  cursor at (${cursor.x},${cursor.y}) on display ${screen.getDisplayNearestPoint(cursor).id}`);

  const captures = await captureAllScreens({ retainPixels: true });
  try {
    if (captures.length !== displays.length) problems.push(`${displays.length} displays but ${captures.length} captures`);
    if (captures[0] && !captures[0].isCursorScreen) problems.push("the first capture is not the cursor's display");
    if (new Set(captures.map((capture) => capture.display.id)).size !== captures.length) problems.push("two captures belong to the same display");

    console.log("DISPLAYTEST captures, in the order the model is told (screen 1 first):");
    for (const [index, capture] of captures.entries()) {
      const pixels = capture.pixels;
      let litShare = "n/a";
      if (pixels) {
        let lit = 0;
        let sampled = 0;
        for (let offset = 0; offset < pixels.bitmap.length; offset += 4 * 97) {
          sampled++;
          if (pixels.bitmap[offset] + pixels.bitmap[offset + 1] + pixels.bitmap[offset + 2] > 12) lit++;
        }
        litShare = `${Math.round((100 * lit) / sampled)}%`;
        if (lit === 0) problems.push(`screen ${index + 1} (display ${capture.display.id}) captured as completely black`);
        const expectedScale = pixels.width / capture.displayBounds.width;
        if (Math.abs(expectedScale - capture.display.scaleFactor) > 0.05 * capture.display.scaleFactor) {
          console.log(`  note: screen ${index + 1}'s pixels are ${pixels.width}x${pixels.height}, not ${capture.display.scaleFactor}x its size; the close-up uses the real ratio, so this is fine`);
        }
      }
      console.log(
        `  screen ${index + 1}: display ${capture.display.id} | "${capture.label}" | model sees ${capture.screenshotWidth}x${capture.screenshotHeight} | full-resolution ${pixels ? `${pixels.width}x${pixels.height}` : "none"} | non-black ${litShare}`,
      );
    }

    console.log("DISPLAYTEST arrow tour: watch each screen. The arrow should appear on the screen named in its label.");
    for (const [index, capture] of captures.entries()) {
      const { width, height } = capture.displayBounds;
      const spots = [
        { name: "centre", x: width / 2, y: height / 2 },
        { name: "near top-left", x: Math.min(120, width / 4), y: Math.min(120, height / 4) },
        { name: "near bottom-right", x: width - Math.min(120, width / 4), y: height - Math.min(120, height / 4) },
      ];
      for (const spot of spots) {
        const shown = overlays.pointAt(capture.display.id, { x: spot.x, y: spot.y, label: `screen ${index + 1}: ${spot.name}` });
        if (!shown) problems.push(`no overlay window for display ${capture.display.id}`);
        console.log(`  screen ${index + 1} (display ${capture.display.id}) ${spot.name}: arrow sent to (${Math.round(spot.x)},${Math.round(spot.y)}) on that display`);
        await sleep(3000);
      }
    }
  } finally {
    wipeCapturePixels(captures);
  }

  console.log(problems.length === 0 ? "DISPLAYTEST consistent: no problems found (the arrow positions still need your eyes)." : `DISPLAYTEST PROBLEMS:\n  - ${problems.join("\n  - ")}`);
  return problems.length === 0;
}
