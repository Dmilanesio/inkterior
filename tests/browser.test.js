const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  ({ chromium } = require(path.join(__dirname, "..", ".build", "node_modules", "playwright")));
}

const ROOT = path.join(__dirname, "..");
const OUTPUT = path.join(__dirname, "output");
fs.mkdirSync(OUTPUT, { recursive: true });

(async function () {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1
  });
  const page = await context.newPage();
  const externalRequests = [];
  const pageErrors = [];
  const consoleErrors = [];

  page.on("request", request => {
    if (/^https?:/i.test(request.url())) externalRequests.push(request.url());
  });
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("dialog", dialog => dialog.accept());

  try {
    const appURL = pathToFileURL(path.join(ROOT, "Draftlight.html")).href;
    await page.goto(appURL, { waitUntil: "load" });
    await page.waitForFunction(() => window.DraftlightApp && document.querySelector(".block"));
    await page.waitForTimeout(150);

    assert.equal(await page.title(), "Untitled Screenplay — Draftlight");
    assert.equal(await page.locator(".block").count(), 1);
    assert.equal(await page.locator(".block").first().getAttribute("contenteditable"), "plaintext-only");

    const first = page.locator(".block").first();
    await first.fill("int. kitchen - day");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Mara enters with a suitcase.");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Mara");
    await page.keyboard.press("Enter");
    await page.keyboard.type("You are late.");
    await page.keyboard.press("Enter");
    await page.keyboard.type("She drops the suitcase.");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Alt+6");
    await page.keyboard.type("cut to:");

    let project = await page.evaluate(() => window.DraftlightApp.getProject());
    assert.deepEqual(project.blocks.map(block => block.type), ["scene", "action", "character", "dialogue", "action", "transition"]);
    assert.equal(project.blocks[0].text, "INT. KITCHEN - DAY");
    assert.equal(project.blocks[2].text, "MARA");
    assert.equal(project.blocks[5].text, "CUT TO:");
    assert.equal(await page.locator(".scene-item").count(), 1);
    assert.ok(Number(await page.locator("#wordStat").textContent()) > 10);

    await page.locator("#titleInput").fill("The Last Train");
    await page.locator("#authorInput").fill("Darin");
    await page.waitForTimeout(650);

    const saved = await page.evaluate(() => localStorage.getItem("draftlight.project.v1"));
    assert.ok(saved, "Autosave should write to localStorage");
    assert.equal(JSON.parse(saved).title, "The Last Train");

    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => window.DraftlightApp && window.DraftlightApp.getProject().title === "The Last Train");
    project = await page.evaluate(() => window.DraftlightApp.getProject());
    assert.equal(project.blocks.length, 6);
    assert.equal(project.author, "Darin");
    assert.equal(await page.locator(".block").count(), 6);

    await page.locator("#helpBtn").click();
    assert.equal(await page.locator("#shortcutsDialog").evaluate(dialog => dialog.open), true);
    await page.locator("#doneDialogBtn").click();
    assert.equal(await page.locator("#shortcutsDialog").evaluate(dialog => dialog.open), false);

    await page.screenshot({ path: path.join(OUTPUT, "draftlight-preview.png"), fullPage: true });

    const fdxEvent = page.waitForEvent("download");
    await page.locator("#fdxBtn").click();
    const fdxDownload = await fdxEvent;
    assert.equal(fdxDownload.suggestedFilename(), "The Last Train.fdx");
    const fdxPath = path.join(OUTPUT, "The Last Train.fdx");
    await fdxDownload.saveAs(fdxPath);
    const fdx = fs.readFileSync(fdxPath, "utf8");
    assert.match(fdx, /<FinalDraft DocumentType="Script"/);
    assert.match(fdx, /<Paragraph Type="Scene Heading">/);
    assert.match(fdx, /<Text>INT. KITCHEN - DAY<\/Text>/);
    assert.match(fdx, /<Paragraph Type="Character">/);
    assert.match(fdx, /<Text>MARA<\/Text>/);
    assert.match(fdx, /<Paragraph Type="Transition">/);
    assert.match(fdx, /<Text>CUT TO:<\/Text>/);

    const pdfEvent = page.waitForEvent("download");
    await page.locator("#pdfBtn").click();
    const pdfDownload = await pdfEvent;
    assert.equal(pdfDownload.suggestedFilename(), "The Last Train.pdf");
    const pdfPath = path.join(OUTPUT, "The Last Train.pdf");
    await pdfDownload.saveAs(pdfPath);
    const pdf = fs.readFileSync(pdfPath);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.ok(pdf.length > 1500, "PDF should contain the local jsPDF engine output");

    const backupEvent = page.waitForEvent("download");
    await page.locator("#saveBtn").click();
    const backupDownload = await backupEvent;
    assert.equal(backupDownload.suggestedFilename(), "The Last Train.draftlight");
    const backupPath = path.join(OUTPUT, "The Last Train.draftlight");
    await backupDownload.saveAs(backupPath);
    const backup = JSON.parse(fs.readFileSync(backupPath, "utf8"));
    assert.equal(backup.app, "Draftlight");
    assert.equal(backup.blocks.length, 6);

    await page.locator("#newBtn").click();
    await page.waitForFunction(() => window.DraftlightApp.getProject().title === "Untitled Screenplay");
    assert.equal(await page.locator(".block").count(), 1);

    await page.locator("#fileInput").setInputFiles(backupPath);
    await page.waitForFunction(() => window.DraftlightApp.getProject().title === "The Last Train");
    assert.equal(await page.locator(".block").count(), 6);

    const importFDXPath = path.join(OUTPUT, "import-sample.fdx");
    fs.writeFileSync(importFDXPath, `<?xml version="1.0" encoding="UTF-8"?>
<FinalDraft DocumentType="Script" Template="No" Version="5">
  <Content>
    <Paragraph Type="Scene Heading"><Text>EXT. STATION - NIGHT</Text></Paragraph>
    <Paragraph Type="Action"><Text>Rain &amp; thunder.</Text></Paragraph>
    <Paragraph Type="Character"><Text>NOAH</Text></Paragraph>
    <Paragraph Type="Dialogue"><Text>This is my train.</Text></Paragraph>
  </Content>
</FinalDraft>`);
    await page.locator("#fileInput").setInputFiles(importFDXPath);
    await page.waitForFunction(() => window.DraftlightApp.getProject().title === "import-sample");
    project = await page.evaluate(() => window.DraftlightApp.getProject());
    assert.deepEqual(project.blocks.map(block => block.type), ["scene", "action", "character", "dialogue"]);
    assert.equal(project.blocks[1].text, "Rain & thunder.");

    const longProjectPath = path.join(OUTPUT, "Long Script.draftlight");
    const longProject = {
      app: "Draftlight",
      version: 1,
      title: "Long Script",
      author: "Test Author",
      blocks: Array.from({ length: 60 }, (_, index) => ({
        id: "line-" + index,
        type: "action",
        text: "Action line " + (index + 1) + "."
      }))
    };
    fs.writeFileSync(longProjectPath, JSON.stringify(longProject));
    await page.locator("#fileInput").setInputFiles(longProjectPath);
    await page.waitForFunction(() => window.DraftlightApp.getProject().title === "Long Script");
    assert.equal(await page.locator("#pageStat").textContent(), "3");
    const longPdfEvent = page.waitForEvent("download");
    await page.locator("#pdfBtn").click();
    const longPdfDownload = await longPdfEvent;
    const longPdfPath = path.join(OUTPUT, "Long Script.pdf");
    await longPdfDownload.saveAs(longPdfPath);
    assert.ok(fs.statSync(longPdfPath).size > 2000);

    assert.deepEqual(externalRequests, [], "The standalone app must not make network requests");
    assert.deepEqual(pageErrors, [], "No browser runtime errors");
    assert.deepEqual(consoleErrors, [], "No browser console errors");

    console.log(JSON.stringify({
      result: "PASS",
      editorBlocks: 6,
      autosave: "verified after reload",
      fdxExport: fdxDownload.suggestedFilename(),
      pdfExport: pdfDownload.suggestedFilename() + " (" + pdf.length + " bytes)",
      backupRoundTrip: "verified",
      fdxImport: "verified",
      multipagePDF: longPdfDownload.suggestedFilename() + " (3 estimated pages)",
      externalRequests: externalRequests.length,
      runtimeErrors: pageErrors.length,
      screenshot: path.join(OUTPUT, "draftlight-preview.png")
    }, null, 2));
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
