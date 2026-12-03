// Builds docs/AltFun-Features-and-Resume.pdf from docs/features/features-and-resume.html. Run with:  npm run pdf:features
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

app.whenReady().then(async () => {
  try {
    const window = new BrowserWindow({ show: false, width: 1000, height: 1400 });
    await window.loadFile(path.join(root, "docs", "features", "features-and-resume.html"));
    const pdf = await window.webContents.printToPDF({
      pageSize: "A4",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate:
        '<div style="font-size:8px;width:100%;text-align:center;color:#666;font-family:Segoe UI,Arial,sans-serif">' +
        'AltFun features, quality and resume points &nbsp;|&nbsp; page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
      margins: { top: 0.65, bottom: 0.8, left: 0.65, right: 0.65 },
    });
    const pdfPath = path.join(root, "docs", "AltFun-Features-and-Resume.pdf");
    fs.writeFileSync(pdfPath, pdf);
    console.log(`PDF written: ${pdfPath} (${(pdf.length / 1024).toFixed(0)} KiB)`);
    app.exit(0);
  } catch (error) {
    console.error("PDF build failed:", error);
    app.exit(1);
  }
});
