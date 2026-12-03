import { BrowserWindow, screen } from "electron";
import fs from "node:fs";
import path from "node:path";
import { captureAllScreens, type ScreenCapture } from "../capture";
import { wipeCapturePixels, refineByZoom, shouldRefine } from "../pointing/zoomRefine";
import { createSelectionDependencies } from "../ask/electronAdapters";
import type { AppConfig } from "../config";
import { createProviders } from "../providers/registry";
import type { ChatProvider } from "../providers/types";
import { boxCentreInPixels, screenshotPointToDisplayLocal, type Point } from "../../shared/geometry";
import { COMPANION_SYSTEM_PROMPT } from "../../shared/prompt";
import { parsePointTag } from "../../shared/pointTag";
import { elementListBlock } from "../pointing/uiaPrompt";
import type { UiaSnapshot } from "../pointing/uiaProtocol";
import { targetCentre, type ControlAnswerStats } from "./uiaPrediction";
import { formatSummary, summarize, type Attempt, type Target } from "./pointScoring";
import { READ_TARGET_RECTS_SCRIPT, attachTruth, buildTestPageHtml } from "./testPage";

/**
 * `npm run pointtest`: measures how close the arrow lands, using the REAL capture, the REAL
 * model and the code AltFun really runs, against a page whose element positions are known exactly.
 *
 *   box      the first answer only: a 0-1000 box on the 1280 px screenshot, aimed at its centre
 *   shipped  the box, then a close-up second look at full resolution (the screenshot-only route)
 *   uia      what the app does with Windows' control list (real-app test only): the model may name a
 *            control number and the arrow lands on that control exactly; box + close-up are the fallback
 *
 * (The earlier comparison of pixel coordinates, bigger screenshots and zoom sizes is kept as
 * numbers in docs/measurements; those variants were removed once the winner shipped.)
 *
 * Only AltFun's own made-up test page is shown and sent to the model.
 */
export interface Variant {
  id: string;
  description: string;
  /** Also run the close-up second look, exactly as the app does. */
  refine: boolean;
  /** Send Windows' numbered control list with the question (needs a control snapshot; real-app test only). */
  useControls?: boolean;
}

export const VARIANTS: Record<string, Variant> = {
  box: { id: "box", description: "first answer only: box centre on the 1280 px screenshot", refine: false },
  shipped: { id: "shipped", description: "screenshot only: box, then close-up at full resolution", refine: true },
  uia: { id: "uia", description: "with Windows' control list: exact control if named, else box + close-up", refine: true, useControls: true },
};

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Retries transient provider trouble (overload, rate limit) with growing waits; other errors fail fast. */
export async function askWithRetry<T>(call: () => Promise<T>, label: string): Promise<T> {
  let wait = 4000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const transient = /429|503|overload|high demand|rate limit|timed out|timeout/i.test(message);
      if (!transient || attempt >= 4) throw error;
      console.log(`  (${label}: ${message.slice(0, 80)} - retrying in ${wait / 1000}s)`);
      await sleep(wait);
      wait *= 2;
    }
  }
}

export interface PointTestOptions {
  variantIds: string[];
  models: string[];
  /** Adds this many px to every prediction: a negative control that MUST lower the scores. */
  offsetPx: number;
  limit: number | null;
  reportDirectory: string;
}

export async function runPointTestOnTestPage(config: AppConfig, options: PointTestOptions): Promise<void> {
  const display = screen.getPrimaryDisplay();
  const { html, targets: pageTargets } = buildTestPageHtml();

  // 1) The made-up page, covering the whole display, NOT hidden from capture (we want it captured).
  const pageWindow = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    backgroundColor: "#ffffff",
  });
  pageWindow.setAlwaysOnTop(true, "pop-up-menu");
  await pageWindow.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  pageWindow.showInactive();
  await sleep(1200);

  try {
    const rects = (await pageWindow.webContents.executeJavaScript(READ_TARGET_RECTS_SCRIPT)) as Record<string, never>;
    let targets: Target[] = attachTruth(pageTargets, rects, pageWindow.getBounds());
    if (options.limit) targets = targets.filter((_, index) => index % Math.ceil(targets.length / options.limit!) === 0).slice(0, options.limit);
    console.log(`POINTTEST page ready: ${targets.length} targets on a ${display.bounds.width}x${display.bounds.height} display (scale ${display.scaleFactor}).`);

    const report: Record<string, unknown> = { measuredAt: new Date().toISOString(), display: { ...display.bounds, scaleFactor: display.scaleFactor }, offsetPx: options.offsetPx, runs: [] };

    for (const model of options.models) {
      const providers = createProviders({ ...config, geminiChatModel: model });
      for (const variantId of options.variantIds) {
        const variant = VARIANTS[variantId];
        const attempts = await measureVariant(providers.chat, variant, targets, options.offsetPx);
        const rows = summarize(attempts);
        const failures = attempts.filter((attempt) => attempt.failure).length;
        console.log("\n" + formatSummary(`Variant ${variant.id} (${variant.description}) / ${model}`, rows, failures));
        (report.runs as unknown[]).push({ model, variant: variant.id, description: variant.description, summary: rows, failures });
      }
    }

    fs.mkdirSync(options.reportDirectory, { recursive: true });
    const reportPath = path.join(options.reportDirectory, options.offsetPx ? "pointtest-NEGATIVE-CONTROL.json" : "pointtest-latest.json");
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2)); // numbers only: no screenshots are saved
    console.log(`\nPOINTTEST report written: ${reportPath}`);
  } finally {
    pageWindow.destroy();
  }
}

/** A chat provider that retries transient overload/rate-limit trouble and gives every call a timeout. */
function withRetries(chat: ChatProvider): ChatProvider {
  return {
    id: chat.id,
    modelName: chat.modelName,
    isConfigured: () => chat.isConfigured(),
    streamChat: (request) =>
      askWithRetry(() => chat.streamChat({ ...request, signal: request.signal ?? AbortSignal.timeout(60_000) }), "model"),
  };
}

/** One capture for the variant, then one real model call (or two, for `shipped`) per target. */
async function measureVariant(rawChat: ChatProvider, variant: Variant, targets: Target[], offsetPx: number): Promise<Attempt[]> {
  const captures: ScreenCapture[] = await captureAllScreens({ retainPixels: variant.refine });
  try {
    return await measureOnCapture(rawChat, variant, captures[0], targets, offsetPx);
  } finally {
    wipeCapturePixels(captures);
  }
}

/**
 * Asks the model about each target on ONE already-taken capture, exactly as the app would, and
 * records where the arrow would land. The caller owns the capture and zeroes its pixels.
 */
export async function measureOnCapture(
  rawChat: ChatProvider,
  variant: Variant,
  shot: ScreenCapture,
  targets: Target[],
  offsetPx: number,
  /** The window's control list for the `uia` variant, and a tally of how the model answered. */
  controls: { snapshot: UiaSnapshot | null; stats: ControlAnswerStats } | null = null,
): Promise<Attempt[]> {
  const chat = withRetries(rawChat);
  const controlList = variant.useControls ? elementListBlock(controls?.snapshot ?? null) : null;
  const shotSize = { width: shot.screenshotWidth, height: shot.screenshotHeight };
  const label = `${shot.label} (image dimensions: ${shot.screenshotWidth}x${shot.screenshotHeight} pixels)`;
  const attempts: Attempt[] = [];
  const { encodeJpeg } = createSelectionDependencies();

  {
    for (const [index, target] of targets.entries()) {
      const startedAt = Date.now();
      try {
        const reply = await chat.streamChat({
          images: [{ jpegBase64: shot.jpegBase64, label }],
          systemPrompt: COMPANION_SYSTEM_PROMPT,
          history: [],
          userPrompt: controlList ? `${target.question}\n\n${controlList}` : target.question,
        });
        const parsed = parsePointTag(reply);
        let predicted: Point | null = null;
        const stats = controls?.stats;
        if (variant.useControls && stats) stats.asked++;
        const exact = variant.useControls ? targetCentre(controls?.snapshot ?? null, parsed.elementId) : null;
        if (exact) {
          // The SAME conversion the app uses for UI Automation answers: physical pixels to screen DIPs.
          const dip = screen.screenToDipPoint(exact);
          predicted = { x: dip.x + offsetPx, y: dip.y + offsetPx };
          if (stats) stats.usedTarget++;
        } else if (parsed.box) {
          if (variant.useControls && stats) {
            stats.usedBox++;
            if (parsed.elementId !== null) stats.inventedNumber++;
          }
          // The SAME mapping the app uses to place the arrow.
          const local = screenshotPointToDisplayLocal(boxCentreInPixels(parsed.box, shotSize), shotSize, shot.displayBounds);
          predicted = { x: shot.displayBounds.x + local.x, y: shot.displayBounds.y + local.y };
          if (variant.refine && shot.pixels && shouldRefine(parsed.box, shot.displayBounds)) {
            try {
              const refined = await refineByZoom({
                chat,
                frame: shot.pixels,
                displayBounds: shot.displayBounds,
                coarse: predicted,
                question: target.question,
                encodeJpeg,
              });
              if (refined) predicted = refined; // if the close-up finds nothing, keep the first answer
            } catch {
              // as in the app: a failed close-up keeps the first answer
            }
          }
          predicted = { x: predicted.x + offsetPx, y: predicted.y + offsetPx };
        } else if (variant.useControls && stats) {
          stats.noAnswer++;
          if (parsed.elementId !== null) stats.inventedNumber++;
        }
        attempts.push({ target, predicted, latencyMs: Date.now() - startedAt });
        if (process.argv.includes("--verbose")) {
          const centre = { x: target.rect.x + target.rect.width / 2, y: target.rect.y + target.rect.height / 2 };
          console.log(
            `  ${target.id.padEnd(16)} true centre (${centre.x.toFixed(0)},${centre.y.toFixed(0)}) size ${target.rect.width.toFixed(0)}x${target.rect.height.toFixed(0)} -> screen ${predicted ? `(${predicted.x.toFixed(0)},${predicted.y.toFixed(0)})` : "none"}`,
          );
        }
      } catch (error) {
        const failure = error instanceof Error ? error.message : String(error);
        if (attempts.filter((attempt) => attempt.failure).length < 3) console.log(`  FAILED ${target.id}: ${failure.slice(0, 300)}`);
        attempts.push({ target, predicted: null, latencyMs: Date.now() - startedAt, failure });
      }
      if ((index + 1) % 10 === 0) console.log(`  ... ${index + 1}/${targets.length} (${variant.id})`);
      await sleep(350); // be gentle with rate limits
    }
  }
  return attempts;
}
