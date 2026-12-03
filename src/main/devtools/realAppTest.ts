import { screen } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { captureAllScreens } from "../capture";
import type { AppConfig } from "../config";
import { wipeCapturePixels } from "../pointing/zoomRefine";
import { createProviders } from "../providers/registry";
import { formatSummary, scoreAttempt, summarize, type Attempt, type Target } from "./pointScoring";
import { UiaService, launchPowerShellHelper } from "../pointing/uiaService";
import { VARIANTS, measureOnCapture } from "./pointTest";
import { emptyControlAnswerStats, type ControlAnswerStats } from "./uiaPrediction";
import { selectTargets, stableTargets, type UiaElement } from "./realAppTargets";

/**
 * `npm run realapptest`: how close does the arrow land on REAL Windows apps?
 *
 * The test page used by `pointtest` is our own; this one opens File Explorer, Paint, Calculator,
 * Control Panel and a browser, maximised, and asks Windows UI Automation where each control
 * really is. That is the ground truth (it does not depend on any AI). Then it takes ONE
 * screenshot per app and asks the model "Where is <control>?" for a spread of controls, through
 * the same code the app runs, and compares where the arrow would land with where the control is.
 *
 * What leaves the computer: the screenshot of each maximised app window, plus the taskbar along
 * the bottom, is sent to Gemini, exactly as when you ask AltFun a question. The apps are chosen
 * and opened so no personal content is on screen: a sample folder, a blank Paint canvas, the
 * Calculator, Control Panel and a sample web page in a clean temporary browser profile. Notepad
 * and Settings are deliberately NOT in the default set: Notepad opens inside the person's own
 * session and shows their open tabs, and Settings shows their account name. Use --dry=1 first:
 * it reads the controls locally, prints every name, and captures and sends nothing.
 * Nothing is saved but numbers and control names.
 */
interface AppSpec {
  name: string;
  /** Not run unless asked for by name (--apps=...): its window can show personal details we cannot rule out. */
  optIn?: boolean;
  titleLike: string;
  launch: (workDirectory: string) => Promise<void>;
  settleMs: number;
}

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function run(file: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${path.basename(file)} failed: ${(stderr || error.message).toString().slice(0, 300)}`));
      else resolve(stdout.toString());
    });
  });
}

function startDetached(file: string, args: string[]): void {
  execFile(file, args, { windowsHide: false }, () => {});
}

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];

const SAMPLE_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>AltFun Sample Page</title>
<style>body{font:16px Segoe UI,sans-serif;margin:0}nav{background:#1f3a5f;padding:12px}nav a{color:#fff;margin-right:22px;text-decoration:none}
main{padding:24px;max-width:900px}h1{font-size:30px}form{margin:20px 0}label{display:block;margin:10px 0 4px}button{padding:8px 16px;margin-right:10px}
.cards a{display:inline-block;margin:6px 14px 6px 0}</style></head><body>
<nav><a href="#">Home</a><a href="#">Products</a><a href="#">Pricing</a><a href="#">Support</a><a href="#">Contact us</a></nav>
<main><h1>Welcome to the sample shop</h1><p>Browse the catalogue, read the guides, or sign in to see your orders.</p>
<div class="cards"><a href="#">Garden tools</a><a href="#">Kitchen supplies</a><a href="#">Reading lamps</a><a href="#">Storage boxes</a></div>
<form><label for="e">Email address</label><input id="e" type="text"><label for="p">Postcode</label><input id="p" type="text">
<label><input type="checkbox"> Send me the newsletter</label><br><br><button type="button">Subscribe</button><button type="button">Clear form</button><button type="button">Learn more</button></form>
<p><a href="#">Terms of service</a> &middot; <a href="#">Privacy notice</a> &middot; <a href="#">Return policy</a></p></main></body></html>`;

function buildApps(): AppSpec[] {
  const edge = EDGE_CANDIDATES.find((candidate) => fs.existsSync(candidate));
  const apps: AppSpec[] = [
    {
      name: "Explorer",
      optIn: true,
      titleLike: "^Sample Folder",
      launch: async (work) => {
        const folder = path.join(work, "Sample Folder");
        fs.mkdirSync(path.join(folder, "Receipts"), { recursive: true });
        fs.mkdirSync(path.join(folder, "Trip photos"), { recursive: true });
        for (const file of ["Meeting agenda.txt", "Shopping list.txt", "Project outline.docx", "Budget draft.xlsx"]) fs.writeFileSync(path.join(folder, file), "sample");
        startDetached("explorer.exe", [folder]);
      },
      settleMs: 3500,
    },
    { name: "Paint", titleLike: "Paint$", launch: async () => startDetached("mspaint.exe", []), settleMs: 4000 },
    { name: "Calculator", titleLike: "^Calculator$", launch: async () => startDetached("calc.exe", []), settleMs: 3500 },
    { name: "ControlPanel", titleLike: "Control Panel", launch: async () => startDetached("control.exe", []), settleMs: 3500 },
  ];
  if (edge) {
    apps.push({
      name: "Browser",
      titleLike: "AltFun Sample Page",
      launch: async (work) => {
        const page = path.join(work, "page.html");
        fs.writeFileSync(page, SAMPLE_PAGE);
        // A clean temporary profile: no signed-in account, bookmarks or history can appear in the screenshot.
        startDetached(edge, [`--user-data-dir=${path.join(work, "edge-profile")}`, "--no-first-run", "--no-default-browser-check", "--new-window", "file:///" + page.replace(/\\/g, "/")]);
      },
      settleMs: 5000,
    });
  }
  return apps;
}

interface UiaListing {
  window: { x: number; y: number; width: number; height: number };
  elements: UiaElement[];
}

function createUia(scriptPath: string) {
  const call = (action: "focus" | "list" | "close", titleLike: string) =>
    run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-Action", action, "-TitleLike", titleLike]);
  return {
    focus: async (titleLike: string) => JSON.parse(await call("focus", titleLike)) as { foreground: boolean; title: string },
    list: async (titleLike: string) => JSON.parse(await call("list", titleLike)) as UiaListing,
    close: async (titleLike: string) => {
      await call("close", titleLike).catch(() => {});
    },
  };
}

export interface RealAppTestOptions {
  variantIds: string[];
  models: string[];
  /** Controls to ask about in each app. */
  perApp: number;
  /** Only these apps (by name), or all when empty. */
  onlyApps: string[];
  offsetPx: number;
  /** Read the controls locally and print them; capture nothing and send nothing. */
  dry: boolean;
  reportDirectory: string;
  scriptPath: string;
}

export async function runRealAppTest(config: AppConfig, options: RealAppTestOptions): Promise<void> {
  const display = screen.getPrimaryDisplay();
  if (screen.getAllDisplays().length > 1) console.log("Note: more than one display found; only the main display is measured.");
  const scale = display.scaleFactor;
  const displaySize = { width: display.bounds.width, height: display.bounds.height };
  const uia = createUia(options.scriptPath);
  // Under C:\\Users\\Public, NOT the user's temp folder: file paths appear in Explorer's address bar and the
  // browser's URL bar, and the user's temp path contains their Windows account name.
  const work = fs.mkdtempSync(path.join(process.env.PUBLIC ?? "C:\\Users\\Public", "altfun-realapp-"));
  const apps = buildApps().filter((spec) => (options.onlyApps.length === 0 ? !spec.optIn : options.onlyApps.includes(spec.name)));
  console.log(`REALAPPTEST ${apps.length} app(s): ${apps.map((spec) => spec.name).join(", ")}. Display ${displaySize.width}x${displaySize.height} (scale ${scale}).`);
  console.log("Each app is maximised, then ONE screenshot of it (with the taskbar) is sent to Gemini per question, as when you ask AltFun.");

  const report: Record<string, unknown> = {
    measuredAt: new Date().toISOString(),
    display: { ...display.bounds, scaleFactor: scale },
    offsetPx: options.offsetPx,
    apps: [] as unknown[],
  };
  const allAttempts: Record<string, Attempt[]> = {};
  const controlStats: Record<string, ControlAnswerStats> = {};
  const perTarget: Array<Record<string, unknown>> = [];

  try {
    for (const spec of apps) {
      console.log(`\n=== ${spec.name} ===`);
      let opened = false;
      try {
        await spec.launch(work);
        opened = true;
        await sleep(spec.settleMs);

        // A freshly started app (a browser on a new profile especially) can take a while to show its window.
        let focus: Awaited<ReturnType<typeof uia.focus>> | null = null;
        for (let attempt = 0; attempt < 12 && !focus; attempt++) {
          try {
            focus = await uia.focus(spec.titleLike);
          } catch {
            await sleep(2000);
          }
        }
        if (!focus) throw new Error("the window never appeared");
        if (!focus.foreground) {
          console.log(`  SKIPPED: could not bring "${focus.title}" to the front, and a screenshot would then show other windows.`);
          (report.apps as unknown[]).push({ app: spec.name, skipped: "could not bring the window to the front" });
          continue;
        }
        await sleep(2000);
        await uia.list(spec.titleLike); // first read wakes up apps (browsers) that build their accessibility tree on demand
        await sleep(1500);
        const first = await uia.list(spec.titleLike);
        let targets = selectTargets(first.elements, { app: spec.name, scaleFactor: scale, displaySize, limit: options.perApp });
        console.log(`  UI Automation found ${first.elements.length} named controls; ${targets.length} fair targets chosen.`);
        if (options.dry) {
          console.log("  DRY RUN: nothing is captured or sent. Every named control on screen:");
          for (const element of first.elements) console.log(`    [${element.type}] ${element.name.replace(/\s+/g, " ").slice(0, 70)}`);
          console.log("  Chosen targets:", targets.map((target) => target.question).join(" | "));
          continue;
        }
        if (targets.length < 4) {
          console.log("  SKIPPED: too few fair targets to say anything.");
          (report.apps as unknown[]).push({ app: spec.name, skipped: `only ${targets.length} usable controls`, controlsFound: first.elements.length });
          continue;
        }

        // The control list AltFun itself would send for this window (the same helper, taken like at key release).
        const wantsControls = options.variantIds.some((id) => VARIANTS[id]?.useControls);
        const uiaService = new UiaService(launchPowerShellHelper, process.pid);
        const controls = wantsControls ? await uiaService.snapshot(8000) : null;
        uiaService.dispose();
        if (wantsControls) console.log(`  AltFun's control list for this window: ${controls ? controls.elements.length + " controls" : "none (the uia variant falls back to the screenshot)"}.`);

        const captures = await captureAllScreens({ retainPixels: true });
        try {
          const after = await uia.list(spec.titleLike);
          targets = stableTargets(targets, after.elements, scale);
          console.log(`  ${targets.length} targets were still in place after the capture.`);

          for (const model of options.models) {
            const providers = createProviders({ ...config, geminiChatModel: model });
            for (const variantId of options.variantIds) {
              const variant = VARIANTS[variantId];
              const stats = emptyControlAnswerStats();
              const attempts = await measureOnCapture(providers.chat, variant, captures[0], targets, options.offsetPx, variant.useControls ? { snapshot: controls, stats } : null);
              const key = `${model}|${variant.id}`;
              if (variant.useControls) {
                const total = (controlStats[key] ??= emptyControlAnswerStats());
                for (const name of Object.keys(stats) as Array<keyof ControlAnswerStats>) total[name] += stats[name];
              }
              (allAttempts[key] ??= []).push(...attempts);
              const failures = attempts.filter((attempt) => attempt.failure).length;
              console.log("\n" + formatSummary(`${spec.name} / ${variant.id} / ${model}`, summarize(attempts), failures));
              for (const attempt of attempts) {
                const score = scoreAttempt(attempt);
                perTarget.push({
                  app: spec.name, variant: variant.id, target: attempt.target.id, group: attempt.target.group,
                  size: [Math.round(attempt.target.rect.width), Math.round(attempt.target.rect.height)],
                  answered: score.answered, hit: score.hit, distancePx: score.distancePx === null ? null : Math.round(score.distancePx), failed: Boolean(attempt.failure),
                });
              }
            }
          }
          (report.apps as unknown[]).push({ app: spec.name, controlsFound: first.elements.length, targets: targets.length });
        } finally {
          wipeCapturePixels(captures);
        }
      } catch (error) {
        console.log(`  ${spec.name} failed: ${error instanceof Error ? error.message : String(error)}`);
        (report.apps as unknown[]).push({ app: spec.name, error: error instanceof Error ? error.message : String(error) });
      } finally {
        if (opened) {
          await uia.close(spec.titleLike);
          await sleep(1200);
        }
      }
    }

    // Totals across apps, by size class and in all.
    const totals: unknown[] = [];
    for (const [key, attempts] of Object.entries(allAttempts)) {
      const [model, variant] = key.split("|");
      const byApp = attempts.map((attempt) => ({ ...attempt, target: { ...attempt.target, group: attempt.target.group.split("/")[0] } as Target }));
      const bySize = attempts.map((attempt) => ({ ...attempt, target: { ...attempt.target, group: attempt.target.group.split("/")[1] } as Target }));
      const failures = attempts.filter((attempt) => attempt.failure).length;
      console.log("\n" + formatSummary(`ALL APPS by app / ${variant} / ${model}`, summarize(byApp), failures));
      console.log("\n" + formatSummary(`ALL APPS by size / ${variant} / ${model}`, summarize(bySize), failures));
      const answers = controlStats[key];
      if (answers) {
        console.log(`How the model answered with the control list (${variant}): ${JSON.stringify(answers)}`);
      }
      totals.push({ model, variant, byApp: summarize(byApp), bySize: summarize(bySize), failures, ...(answers ? { controlAnswers: answers } : {}) });
    }
    if (options.dry) return;
    report.totals = totals;
    report.targets = perTarget;
    fs.mkdirSync(options.reportDirectory, { recursive: true });
    const reportPath = path.join(options.reportDirectory, options.offsetPx ? "realapp-NEGATIVE-CONTROL.json" : "realapp-latest.json");
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2)); // numbers and control names only; no screenshots
    console.log(`\nREALAPPTEST report written: ${reportPath}`);
  } finally {
    // Only the browser processes started with OUR temporary profile are stopped; nothing else is touched.
    await run("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -like '*altfun-realapp-*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"]).catch(() => {});
    await sleep(800);
    try {
      fs.rmSync(work, { recursive: true, force: true });
    } catch {
      console.log("(could not remove the temporary folder " + work + "; it holds only the sample files)");
    }
  }
}
