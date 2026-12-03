import { nativeImage } from "electron";
import type { AppConfig } from "../config";
import { createEngineWindow } from "../engine";
import { OverlayManager } from "../overlays";
import { createProviders } from "../providers/registry";
import {
  askKeysCheck,
  audioPlaybackCheck,
  captureExcludesOwnWindowsCheck,
  hotkeyCheck,
  microphoneCheck,
  overlayCheck,
  pushToTalkKeysCheck,
  uiAutomationCheck,
  recordingPipelineCheck,
  screenCaptureCheck,
  systemVoiceCheck,
} from "./desktopChecks";
import {
  type Check,
  type CheckReport,
  createRedactor,
  exitCodeFor,
  formatReport,
  formatReportLine,
  runChecks,
} from "./framework";
import {
  geminiKeyCheck,
  liveChatCheck,
  liveVoiceRoundTripCheck,
  openRouterKeyCheck,
  openRouterModelCheck,
} from "./liveChecks";
import {
  geminiReachabilityCheck,
  keyPresenceChecks,
  openRouterCatalogCheck,
  openRouterReachabilityCheck,
} from "./networkChecks";
import type { DoctorOptions } from "./options";

/** A small solid-colour JPEG, made at runtime so we never ship a possibly-invalid hard-coded blob. */
function makeTinyJpegBase64(): string {
  const width = 64;
  const height = 64;
  const bitmap = Buffer.alloc(width * height * 4, 0xc8); // mid-grey, opaque enough for JPEG
  return nativeImage.createFromBitmap(bitmap, { width, height }).toJPEG(80).toString("base64");
}

/**
 * Runs the whole preflight and returns the process exit code.
 * Order: config -> network -> desktop -> live. Desktop checks open real
 * windows (a magenta square flashes for about a second during the capture-
 * exclusion test), so nothing here should be run while recording the screen.
 */
export async function runDoctor(args: {
  config: AppConfig;
  options: DoctorOptions;
  preloadScriptPath: string;
  rendererFile: (name: string) => string;
}): Promise<number> {
  const { config, options } = args;
  const log = (text: string) => console.log(text);

  const overlays = new OverlayManager(args.preloadScriptPath, args.rendererFile("overlay.html"));
  const audioWindow = createEngineWindow(args.preloadScriptPath);

  try {
    await audioWindow.loadFile(args.rendererFile("engine.html"));
    overlays.rebuildForCurrentDisplays();

    const checks: Check[] = [
      ...keyPresenceChecks(config),
      geminiReachabilityCheck(),
      openRouterReachabilityCheck(),
      openRouterCatalogCheck(),
      screenCaptureCheck(),
      captureExcludesOwnWindowsCheck(),
      overlayCheck(overlays),
      uiAutomationCheck(),
      pushToTalkKeysCheck(config.holdKeys),
      askKeysCheck(config.askKeys),
      hotkeyCheck(config.hotkey),
      microphoneCheck(audioWindow),
      recordingPipelineCheck(audioWindow),
      audioPlaybackCheck(audioWindow),
      systemVoiceCheck(audioWindow),
    ];

    if (options.live) {
      if (!config.geminiApiKey && !config.openRouterApiKey) {
        checks.push({
          id: "live-needs-key",
          title: "Live checks need an API key",
          group: "live",
          run: async () => ({
            status: "fail",
            detail: "--live was requested but neither GEMINI_API_KEY nor OPENROUTER_API_KEY is set",
            fix: "Add a key to .env (see .env.example), then re-run.",
          }),
        });
      }
      checks.push(geminiKeyCheck(config), openRouterKeyCheck(config), openRouterModelCheck(config));
      if (options.spend) {
        const providers = createProviders(config);
        checks.push(liveChatCheck(providers, makeTinyJpegBase64), liveVoiceRoundTripCheck(providers));
      }
    }

    if (!options.json) {
      log("AltFun preflight - checking that the tools work" + (options.live ? " (live)" : " (no API key needed)"));
      log("");
    }

    const reports: CheckReport[] = await runChecks(checks, {
      redact: createRedactor([config.geminiApiKey, config.openRouterApiKey]),
      onResult: (report) => {
        if (!options.json) log(formatReportLine(report));
      },
    });

    if (options.json) log(JSON.stringify(reports, null, 2));
    else log("\n" + formatReport(reports).split("\n").slice(-3).join("\n"));
    return exitCodeFor(reports);
  } finally {
    overlays.destroy();
    audioWindow.destroy();
  }
}
