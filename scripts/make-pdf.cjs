// Builds docs/AltFun-Interview-Guide.pdf. Run with:  npm run pdf   (uses Electron's own printToPDF; no browser to install)
//
//   guide.template.html  (hand-written Part A and C, with inline SVG diagrams)
// + BUILD_JOURNAL.md     (Part B, rendered from markdown at build time)
// + qa.html              (interview Q&A)
//   -> docs/interview/guide.html (kept, so you can open it in a browser)
//   -> docs/AltFun-Interview-Guide.pdf
const { app, BrowserWindow } = require("electron");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

/** Number of automated tests, taken from a real vitest run so the PDF never states a stale count. */
function countTests() {
  const result = spawnSync(process.execPath.includes("electron") ? "node" : process.execPath, [
    path.join(root, "node_modules", "vitest", "vitest.mjs"), "run", "--reporter=json",
  ], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  try {
    const json = JSON.parse(result.stdout.slice(result.stdout.indexOf("{")));
    return `${json.numPassedTests} of ${json.numTotalTests}`.replace(/^(\d+) of \1$/, "$1");
  } catch {
    return "all";
  }
}

app.whenReady().then(async () => {
  try {
    const { marked } = await import("marked");
    const journalHtml = marked.parse(read("docs/BUILD_JOURNAL.md"), { gfm: true });

    const html = read("docs/interview/guide.template.html")
      .replace("{{JOURNAL}}", () => journalHtml)
      .replace("{{QA}}", () => read("docs/interview/qa.html"))
      .replaceAll("{{TEST_COUNT}}", countTests())
      .replace("{{BUILD_DATE}}", new Date().toISOString().slice(0, 10));

    const htmlPath = path.join(root, "docs", "interview", "guide.html");
    fs.writeFileSync(htmlPath, html);

    const window = new BrowserWindow({ show: false, width: 1000, height: 1400 });
    await window.loadFile(htmlPath);
    const pdf = await window.webContents.printToPDF({
      pageSize: "A4",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate:
        '<div style="font-size:8px;width:100%;text-align:center;color:#666;font-family:Segoe UI,Arial,sans-serif">' +
        'AltFun interview guide &nbsp;|&nbsp; page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
      margins: { top: 0.65, bottom: 0.8, left: 0.65, right: 0.65 },
    });
    const pdfPath = path.join(root, "docs", "AltFun-Interview-Guide.pdf");
    fs.writeFileSync(pdfPath, pdf);
    console.log(`PDF written: ${pdfPath} (${(pdf.length / 1024).toFixed(0)} KiB)`);
    app.exit(0);
  } catch (error) {
    console.error("PDF build failed:", error);
    app.exit(1);
  }
});
