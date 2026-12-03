// Bundles main, preload and renderer code with esbuild and copies static files.
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/renderer", { recursive: true });

const common = { bundle: true, sourcemap: true, target: "chrome130", logLevel: "info" };

await Promise.all([
  // Node-side code: electron is provided by the runtime.
  build({
    ...common,
    entryPoints: { "main/index": "src/main/index.ts" },
    outdir: "dist",
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron", "koffi"],
  }),
  // Sandboxed preload must be a single CommonJS file that only requires electron.
  build({
    ...common,
    entryPoints: { "preload/preload": "src/preload/preload.ts" },
    outdir: "dist",
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
  }),
  build({
    ...common,
    entryPoints: {
      "renderer/overlay": "src/renderer/overlay.ts",
      "renderer/panel": "src/renderer/panel.ts",
      "renderer/engine": "src/renderer/engine.ts",
      "renderer/answer": "src/renderer/answer.ts",
    },
    outdir: "dist",
    platform: "browser",
    format: "iife",
  }),
]);

for (const page of ["overlay", "panel", "engine", "answer"]) {
  cpSync(`src/renderer/${page}.html`, `dist/renderer/${page}.html`);
}
