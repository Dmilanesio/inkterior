// Smoke test: boots the real template + core + app under jsdom and drives
// autocomplete, undo/redo, find & replace, PDF title page, Fountain export.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const root = __dirname;
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const inline = (src) => src.replace(/<\/script/gi, "<\\/script");

const jspdfStub = `
  window.__pdfCalls = [];
  window.jspdf = { jsPDF: class {
    constructor() { this.page = 1; }
    setFont() {} setTextColor() {} setFontSize() {} setProperties() {}
    addPage() { this.page += 1; }
    setPage(n) { this.page = n; }
    text(value, x, y) { window.__pdfCalls.push({ page: this.page, value: String(value), x, y }); }
    save(name) { window.__pdfCalls.push({ saved: name }); }
  }};
`;

const html = read("src/template.html")
  .replace("/*__STYLES__*/", read("src/styles.css"))
  .replace("/*__CORE__*/", inline(read("src/core.js")))
  .replace("/*__JSPDF__*/", jspdfStub)
  .replace("/*__BRIDGE__*/", inline(read("src/tauri-bridge.js")))
  .replace("/*__APP__*/", inline(read("src/app.js")));

const seed = {
  app: "Draftlight", version: 1, title: "Smoke Test", author: "Darin",
  blocks: [
    { id: "b1", type: "scene", text: "INT. KITCHEN - DAY" },
    { id: "b2", type: "character", text: "MARCUS" },
    { id: "b3", type: "dialogue", text: "Hello." },
    { id: "b4", type: "character", text: "JOE" },
    { id: "b5", type: "dialogue", text: "Hi Marcus." }
  ]
};

const dom = new JSDOM(html, {
  url: "https://localhost/",
  runScripts: "dangerously",
  pretendToBeVisual: true,
  beforeParse(window) {
    Object.defineProperty(window.HTMLElement.prototype, "innerText", {
      get() { return this.textContent; },
      set(v) { this.textContent = v; }
    });
    window.Element.prototype.scrollIntoView = function () {};
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    window.confirm = () => true;
    window.__blobs = [];
    window.URL.createObjectURL = (blob) => { window.__blobs.push(blob); return "blob:stub"; };
    window.URL.revokeObjectURL = () => {};
    window.localStorage.setItem("draftlight.project.v1", JSON.stringify(seed));
  }
});

const { window } = dom;
const { document } = window;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function keydown(target, init) {
  target.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
}
function input(target) {
  target.dispatchEvent(new window.Event("input", { bubbles: true }));
}
function blocks() {
  return Array.from(document.querySelectorAll("#editor .block"));
}
function project() {
  return window.DraftlightApp.getProject();
}

(async () => {
  await sleep(150); // init + initial focus timer

  assert.equal(blocks().length, 5, "seed blocks rendered");

  // --- Autocomplete: Enter after dialogue -> action, Alt+3 -> character,
  // type "MA", popup should offer MARCUS, Enter accepts.
  const lastDialogue = blocks()[4];
  lastDialogue.focus();
  keydown(lastDialogue, { key: "Enter" });
  assert.equal(blocks().length, 6, "Enter inserted a block");
  let current = blocks()[5];
  keydown(current, { key: "3", altKey: true });
  assert.equal(current.dataset.type, "character", "Alt+3 made it a character block");
  current.textContent = "MA";
  input(current);
  const popup = document.querySelector(".autocomplete-popup");
  assert.ok(popup && !popup.hidden, "autocomplete popup visible");
  assert.match(popup.textContent, /MARCUS/, "popup offers MARCUS");
  keydown(current, { key: "Enter" });
  assert.equal(project().blocks[5].text, "MARCUS", "Enter accepted the suggestion");
  assert.equal(blocks().length, 6, "accepting did not insert a paragraph");

  // --- Undo/redo around the autocomplete accept.
  keydown(blocks()[5], { key: "z", ctrlKey: true });
  assert.equal(project().blocks[5].text, "MA", "Ctrl+Z undid the accept");
  keydown(blocks()[5], { key: "Z", ctrlKey: true, shiftKey: true });
  assert.equal(project().blocks[5].text, "MARCUS", "Ctrl+Shift+Z redid the accept");

  // --- Typing undo: edit a dialogue line, Ctrl+Z reverts the burst.
  const dialogue = blocks()[2];
  dialogue.focus();
  dialogue.textContent = "Changed line.";
  input(dialogue);
  assert.equal(project().blocks[2].text, "Changed line.");
  keydown(dialogue, { key: "z", ctrlKey: true });
  assert.equal(project().blocks[2].text, "Hello.", "Ctrl+Z reverted typed text");

  // --- Find & replace all, then undo it as one step.
  keydown(blocks()[0], { key: "f", ctrlKey: true });
  const findBar = document.getElementById("findBar");
  assert.equal(findBar.hidden, false, "Ctrl+F opened the find bar");
  const findInput = document.getElementById("findInput");
  findInput.value = "marcus";
  input(findInput);
  assert.equal(document.getElementById("findCount").textContent, "1 of 3", "three case-insensitive matches");
  document.getElementById("replaceInput").value = "Elena";
  document.getElementById("replaceAllBtn").click();
  const texts = project().blocks.map((b) => b.text).join(" | ");
  assert.ok(!/marcus/i.test(texts), "all matches replaced: " + texts);
  assert.match(texts, /Elena/);
  keydown(blocks()[0], { key: "z", ctrlKey: true });
  assert.match(project().blocks.map((b) => b.text).join(" | "), /MARCUS/, "one Ctrl+Z undid replace-all");
  keydown(findInput, { key: "Escape" });
  assert.equal(findBar.hidden, true, "Esc closed the find bar");

  // --- PDF export draws a title page first, no page number on script p.1.
  document.getElementById("pdfBtn").click();
  await sleep(60);
  const calls = window.__pdfCalls;
  const page1 = calls.filter((c) => c.page === 1).map((c) => c.value);
  assert.ok(page1.includes("SMOKE TEST"), "title page has the title: " + page1.join(","));
  assert.ok(page1.includes("Written by") && page1.includes("Darin"), "title page has credit + author");
  assert.ok(calls.some((c) => c.page === 2 && c.value === "INT. KITCHEN - DAY"), "script starts on PDF page 2");
  assert.ok(!calls.some((c) => c.value === "1" && c.y === 36), "no page number on first script page");

  // --- Fountain export produces a portable plain-text script.
  document.getElementById("fountainBtn").click();
  await sleep(60);
  const blob = window.__blobs[window.__blobs.length - 1];
  const fountain = await blob.text();
  assert.match(fountain, /^Title: Smoke Test\nAuthor: Darin\n/);
  assert.match(fountain, /INT\. KITCHEN - DAY/);
  assert.match(fountain, /MARCUS\nHello\./);

  // --- 1.3: dual dialogue via Ctrl+D on JOE pairs him with MARCUS.
  const joe = blocks().find((b) => b.textContent === "JOE");
  joe.focus();
  keydown(joe, { key: "d", ctrlKey: true });
  assert.ok(document.querySelector(".dual-row"), "dual row rendered");
  assert.equal(project().blocks.find((b) => b.text === "JOE").dual, true, "dual flag saved");
  assert.equal(document.querySelectorAll(".dual-col .block").length, 4, "both speeches in columns");

  // --- 1.3: title-page fields reach the PDF.
  const contact = document.getElementById("contactInput");
  contact.value = "darin@example.com\n555-1212"; input(contact);
  const draftDate = document.getElementById("draftDateInput");
  draftDate.value = "December 2026"; input(draftDate);
  const basedOn = document.getElementById("basedOnInput");
  basedOn.value = "Based on the novel"; input(basedOn);
  window.__pdfCalls.length = 0;
  document.getElementById("pdfBtn").click();
  await sleep(60);
  const titleCalls = window.__pdfCalls.filter((c) => c.page === 1).map((c) => c.value);
  assert.ok(titleCalls.includes("darin@example.com") && titleCalls.includes("555-1212"), "contact on title page");
  assert.ok(titleCalls.includes("December 2026"), "draft date on title page");
  assert.ok(titleCalls.includes("Based on the novel"), "based-on on title page");
  const marcusCall = window.__pdfCalls.find((c) => c.value === "MARCUS" && c.page === 2);
  const joeCall = window.__pdfCalls.find((c) => c.value === "JOE" && c.page === 2);
  assert.ok(marcusCall && joeCall && marcusCall.y === joeCall.y && marcusCall.x < joeCall.x,
    "dual speakers share a PDF row");

  // --- 1.3: command palette switches theme.
  keydown(blocks()[0], { key: "k", ctrlKey: true });
  const palette = document.getElementById("palette");
  assert.equal(palette.hidden, false, "Ctrl+K opened the palette");
  const paletteInput = document.getElementById("paletteInput");
  paletteInput.value = "theme: sepia"; input(paletteInput);
  keydown(paletteInput, { key: "Enter" });
  assert.equal(document.documentElement.dataset.theme, "sepia", "palette ran the theme command");
  assert.equal(palette.hidden, true, "palette closed after running");

  // --- 1.3: zoom keys.
  keydown(blocks()[0], { key: "=", ctrlKey: true });
  assert.equal(window.DraftlightApp.getSettings().zoom, 1.1, "Ctrl+= zoomed in");
  keydown(blocks()[0], { key: "0", ctrlKey: true });
  assert.equal(window.DraftlightApp.getSettings().zoom, 1, "Ctrl+0 reset zoom");

  // --- 1.3: snapshot take + restore.
  document.getElementById("snapshotBtn").click();
  await sleep(60);
  document.getElementById("inputDialogField").value = "Before rewrite";
  document.getElementById("inputDialogConfirm").click();
  await sleep(60);
  assert.equal(project().snapshots.length, 1, "snapshot saved into the project");
  assert.match(document.getElementById("snapshotList").textContent, /Before rewrite/);
  const firstDialogue = blocks().find((b) => b.textContent === "Hello.");
  firstDialogue.focus();
  firstDialogue.textContent = "Rewritten.";
  input(firstDialogue);
  assert.equal(project().blocks[2].text, "Rewritten.");
  document.querySelector(".snapshot-restore").click();
  await sleep(60);
  assert.equal(project().blocks[2].text, "Hello.", "restore brought the snapshot back");
  assert.equal(project().snapshots.length, 2, "pre-restore auto-snapshot kept");

  // --- 1.3: rename character through the palette.
  keydown(blocks()[0], { key: "k", ctrlKey: true });
  paletteInput.value = "rename character: joe"; input(paletteInput);
  keydown(paletteInput, { key: "Enter" });
  await sleep(60);
  document.getElementById("inputDialogField").value = "ELENA";
  document.getElementById("inputDialogConfirm").click();
  await sleep(60);
  assert.ok(project().blocks.some((b) => b.text === "ELENA"), "JOE renamed to ELENA");
  assert.ok(!project().blocks.some((b) => b.text === "JOE"), "no JOE cues remain");

  // --- 1.4: revision mode start, tag an edit, PDF asterisk + header.
  document.getElementById("revisionBtn").click();
  await sleep(60);
  const revState = window.DraftlightApp.getRevisions();
  assert.equal(revState.revisions.length, 1, "Blue revision created");
  assert.equal(revState.revisions[0].color, "Blue");
  assert.ok(revState.activeRevisionId, "revision is active");
  assert.ok(Array.isArray(revState.lockedPages) && revState.lockedPages.length >= 1, "pages locked at revision start");
  assert.match(document.getElementById("revisionList").textContent, /Blue \(active\)/);
  const revDlg = blocks().find((b) => b.textContent === "Hello.");
  revDlg.focus();
  revDlg.textContent = "Hello, revised.";
  input(revDlg);
  const revisedBlock = project().blocks.find((b) => b.text === "Hello, revised.");
  assert.equal(revisedBlock.rev, revState.activeRevisionId, "edit tagged with active revision");
  assert.ok(revDlg.classList.contains("revised"), "editor marks revised block");
  const layout = window.DraftlightApp.getLayout();
  assert.ok(layout[0].label === "1", "locked layout labels page 1");
  window.__pdfCalls.length = 0;
  document.getElementById("pdfBtn").click();
  await sleep(60);
  const allText = window.__pdfCalls.map((c) => c.value || "").join(" | ");
  assert.ok(allText.includes("*"), "PDF draws revision asterisk: " + allText);
  assert.ok(allText.includes("BLUE REVISION"), "PDF names the revision: " + allText);
  // End revision via the same button.
  document.getElementById("revisionBtn").click();
  await sleep(60);
  assert.equal(window.DraftlightApp.getRevisions().activeRevisionId, null, "revision ended");

  console.log("SMOKE TEST PASSED");
  window.close();
})().catch((error) => {
  console.error("SMOKE TEST FAILED:", error.message);
  process.exit(1);
});
