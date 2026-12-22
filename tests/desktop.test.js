const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { _electron: electron } = require("playwright");

const ROOT = path.join(__dirname, "..");
const OUTPUT = path.join(__dirname, "output");
const PACKAGED_EXE = process.env.DRAFTLIGHT_TEST_EXE || "";
const LEGACY_KEY = "draftlight.project.v1";
const MIGRATION_KEY = "draftlight.saveModel.v2";
const VERSION = require("../package.json").version;
fs.rmSync(OUTPUT, { recursive: true, force: true });
fs.mkdirSync(OUTPUT, { recursive: true });

let activeApp = null;
let activePage = null;
const pageErrors = [];

async function launchApp(caseDir, overrides = {}, fresh = false) {
  if (fresh) fs.rmSync(caseDir, { recursive: true, force: true });
  const userData = path.join(caseDir, "user-data");
  const downloads = path.join(caseDir, "downloads");
  fs.mkdirSync(downloads, { recursive: true });
  const env = {
    ...process.env,
    DRAFTLIGHT_USERDATA: userData,
    DRAFTLIGHT_DOWNLOAD_DIR: downloads,
    ...overrides
  };
  delete env.DRAFTLIGHT_TEST_OPEN_PATH;
  delete env.DRAFTLIGHT_TEST_SAVE_PATH;
  Object.assign(env, overrides);

  const options = { env, timeout: 90000 };
  if (PACKAGED_EXE) {
    options.executablePath = PACKAGED_EXE;
    options.args = [];
  } else {
    options.args = [ROOT];
    options.cwd = ROOT;
  }

  activeApp = await electron.launch(options);
  activePage = await activeApp.firstWindow();
  activePage.on("pageerror", error => pageErrors.push(error.message));
  await activePage.waitForFunction(() => window.DraftlightApp && window.DraftlightApp.isReady(), null, { timeout: 30000 });
  const userAgent = await activePage.evaluate(() => navigator.userAgent);
  assert.equal(userAgent.split("Draftlight/" + VERSION).length - 1, 1, "Unexpected user agent: " + userAgent);
  return { app: activeApp, page: activePage, userData, downloads, caseDir };
}

async function killApp() {
  if (!activeApp) return;
  const app = activeApp;
  activeApp = null;
  activePage = null;
  const closed = app.waitForEvent("close", { timeout: 15000 }).catch(() => {});
  if (app.process()) {
    if (process.platform === "win32") {
      // electron.launch uses a Windows command wrapper; kill the entire tree
      // so the test is a real hard kill rather than only closing the wrapper.
      spawnSync("taskkill", ["/PID", String(app.process().pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      app.process().kill("SIGKILL");
    }
  }
  await closed;
}

async function closeCleanApp() {
  if (!activeApp) return;
  const app = activeApp;
  activeApp = null;
  activePage = null;
  await app.close();
}

async function saveState(page) {
  return page.evaluate(() => window.DraftlightApp.getSaveState());
}

async function typeScript(page, title, scene, action) {
  await page.locator(".block").first().fill(scene);
  await page.keyboard.press("Enter");
  await page.keyboard.type(action);
  await page.locator("#titleInput").fill(title);
}

async function waitForRecovery(page) {
  await page.waitForFunction(() => Boolean(window.DraftlightApp.getSaveState().lastRecoveryAt), null, { timeout: 15000 });
}

async function waitForCleanFile(page, filePath) {
  await page.waitForFunction(expected => {
    const state = window.DraftlightApp.getSaveState();
    return !state.dirty && state.filePath === expected;
  }, filePath, { timeout: 15000 });
}

async function requestWindowClose(app) {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].close();
  });
}

async function waitForDialog(page, selector, open = true) {
  await page.waitForFunction(({ selector, open }) => {
    const dialog = document.querySelector(selector);
    return dialog && dialog.open === open;
  }, { selector, open }, { timeout: 15000 });
}

async function runCase(name, callback) {
  const caseDir = path.join(OUTPUT, name.replace(/[^a-z0-9]+/gi, "-").toLowerCase());
  process.stdout.write("\n• " + name + "\n");
  await callback(caseDir);
  assert.deepEqual(pageErrors, [], name + " should have no renderer errors");
  process.stdout.write("  PASS\n");
}

(async function () {
  const results = [];
  try {
    await runCase("file-save-restart", async caseDir => {
      const documentPath = path.join(caseDir, "document.draftlight");
      const env = { DRAFTLIGHT_TEST_SAVE_PATH: documentPath };
      let { page } = await launchApp(caseDir, env, true);
      await typeScript(page, "File Script", "INT. FILE - DAY", "Saved to disk.");
      await waitForRecovery(page);
      assert.equal((await saveState(page)).dirty, true);
      await page.keyboard.press("Control+s");
      await waitForCleanFile(page, documentPath);
      assert.equal(await page.locator("#saveText").textContent(), "Saved — document.draftlight");
      const saved = JSON.parse(fs.readFileSync(documentPath, "utf8"));
      assert.equal(saved.title, "File Script");
      assert.equal(saved.blocks[1].text, "Saved to disk.");
      assert.equal((await saveState(page)).recents[0].path, documentPath);
      await closeCleanApp();

      // Change the file behind the app's back. A reload must come from the file,
      // not from localStorage or a recovery snapshot.
      saved.title = "Loaded From Disk";
      fs.writeFileSync(documentPath, JSON.stringify(saved, null, 2));
      ({ page } = await launchApp(caseDir, env));
      await page.waitForFunction(() => window.DraftlightApp.getProject().title === "Loaded From Disk");
      const state = await saveState(page);
      assert.equal(state.filePath, documentPath);
      assert.equal(state.dirty, false);
      assert.equal(state.recents[0].path, documentPath);
      assert.equal(await page.locator(".recent-item").count(), 1);
      assert.equal(await page.evaluate(() => window.DraftlightApp.getProject().blocks[1].text), "Saved to disk.");
      await closeCleanApp();
      results.push("file save + restart from disk + recent file");
    });

    await runCase("crash-recovery", async caseDir => {
      let { page, userData } = await launchApp(caseDir, {}, true);
      await typeScript(page, "Crash Script", "EXT. CRASH - NIGHT", "Unsaved recovery text.");
      await waitForRecovery(page);
      assert.ok(fs.existsSync(path.join(userData, "recovery.json")));
      await killApp();

      ({ page } = await launchApp(caseDir));
      await waitForDialog(page, "#recoveryDialog", true);
      assert.match(await page.locator("#recoveryMessage").textContent(), /Recovered unsaved changes from .*Restore \/ Discard/);
      await page.locator("#recoveryRestoreBtn").click();
      await page.waitForFunction(() => window.DraftlightApp.getProject().title === "Crash Script");
      assert.equal((await saveState(page)).dirty, true);
      assert.equal((await saveState(page)).filePath, null);
      await waitForRecovery(page);
      await killApp();

      ({ page, userData } = await launchApp(caseDir));
      await waitForDialog(page, "#recoveryDialog", true);
      await page.locator("#recoveryDiscardBtn").click();
      await waitForDialog(page, "#recoveryDialog", false);
      assert.equal(await page.evaluate(() => window.DraftlightApp.getProject().title), "Untitled Screenplay");
      assert.equal(fs.existsSync(path.join(userData, "recovery.json")), false);
      await closeCleanApp();
      results.push("crash kill + Restore offer + Restore + Discard");
    });

    await runCase("legacy-migration", async caseDir => {
      const documentPath = path.join(caseDir, "migrated.draftlight");
      const env = { DRAFTLIGHT_TEST_SAVE_PATH: documentPath };
      let { page, userData } = await launchApp(caseDir, env, true);
      const seed = {
        app: "Draftlight",
        version: 1,
        title: "Legacy Script",
        author: "Darin",
        blocks: [
          { id: "legacy-scene", type: "scene", text: "INT. LEGACY - DAY" },
          { id: "legacy-action", type: "action", text: "This existed only in localStorage." }
        ],
        updatedAt: "2026-12-21T12:00:00.000Z"
      };
      const raw = JSON.stringify(seed);
      await page.evaluate(async ({ key, marker, raw }) => {
        localStorage.setItem(key, raw);
        localStorage.removeItem(marker);
        await window.DraftlightDesktop.setCurrentDocument(null);
        await window.DraftlightDesktop.clearRecovery();
      }, { key: LEGACY_KEY, marker: MIGRATION_KEY, raw });
      // Seed the way an existing user's durable localStorage project would be
      // present. An immediate hard kill can lose Chromium's pending LevelDB
      // commit before migration ever gets a chance to read it.
      await closeCleanApp();

      ({ page } = await launchApp(caseDir, env));
      assert.equal(await page.evaluate(() => window.DraftlightApp.getProject().title), "Legacy Script");
      assert.equal(await page.evaluate(() => window.DraftlightApp.getProject().blocks[1].text), "This existed only in localStorage.");
      let state = await saveState(page);
      assert.equal(state.dirty, true);
      assert.equal(state.filePath, null);
      assert.equal(await page.evaluate(key => localStorage.getItem(key), LEGACY_KEY), raw);
      assert.equal(await page.evaluate(key => localStorage.getItem(key), MIGRATION_KEY), "1");
      const recovery = JSON.parse(fs.readFileSync(path.join(userData, "recovery.json"), "utf8"));
      assert.equal(recovery.filePath, null);
      assert.equal(recovery.project.title, "Legacy Script");
      // Allow Chromium's asynchronous LevelDB commit to persist the migration
      // marker before this intentional hard kill. The legacy value itself is
      // already durable and is never removed by the application.
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 1500)));
      await killApp();

      // A second launch must still offer the pathless recovery rather than
      // silently replacing it with a fresh document.
      ({ page } = await launchApp(caseDir, env));
      await waitForDialog(page, "#recoveryDialog", true);
      await page.locator("#recoveryRestoreBtn").click();
      await page.waitForFunction(() => window.DraftlightApp.getProject().title === "Legacy Script");
      await page.keyboard.press("Control+s");
      await waitForCleanFile(page, documentPath);
      assert.equal(JSON.parse(fs.readFileSync(documentPath, "utf8")).title, "Legacy Script");
      assert.equal(await page.evaluate(key => localStorage.getItem(key), LEGACY_KEY), raw);
      await closeCleanApp();
      results.push("localStorage migration + pathless dirty state + recovery + first Save As");
    });

    await runCase("dirty-close", async caseDir => {
      let { app, page } = await launchApp(caseDir, {}, true);
      await typeScript(page, "Close Script", "INT. CLOSE - DAY", "Unsaved close text.");
      await waitForRecovery(page);
      await requestWindowClose(app);
      await waitForDialog(page, "#dirtyDialog", true);
      await page.locator("#dirtyCancelBtn").click();
      await waitForDialog(page, "#dirtyDialog", false);
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
      assert.equal(await page.evaluate(() => window.DraftlightApp.getProject().title), "Close Script");

      await requestWindowClose(app);
      await waitForDialog(page, "#dirtyDialog", true);
      let closed = app.waitForEvent("close", { timeout: 15000 });
      await page.locator("#dirtyDontSaveBtn").click();
      await closed;
      activeApp = null;
      activePage = null;

      ({ page } = await launchApp(caseDir));
      assert.equal(await page.evaluate(() => window.DraftlightApp.getProject().title), "Untitled Screenplay");
      await closeCleanApp();

      // Save choice on close writes the latest document before allowing close.
      const saveDir = path.join(caseDir, "save-choice");
      const documentPath = path.join(saveDir, "close-save.draftlight");
      const env = { DRAFTLIGHT_TEST_SAVE_PATH: documentPath };
      ({ app, page } = await launchApp(saveDir, env, true));
      await typeScript(page, "Close Save", "INT. SAVE - DAY", "Initial file text.");
      await page.keyboard.press("Control+s");
      await waitForCleanFile(page, documentPath);
      await page.locator("#titleInput").fill("Close Saved");
      await waitForRecovery(page);
      await requestWindowClose(app);
      await waitForDialog(page, "#dirtyDialog", true);
      closed = app.waitForEvent("close", { timeout: 15000 });
      await page.locator("#dirtySaveBtn").click();
      await closed;
      activeApp = null;
      activePage = null;
      assert.equal(JSON.parse(fs.readFileSync(documentPath, "utf8")).title, "Close Saved");
      results.push("dirty close Cancel + Don’t Save + Save");
    });

    await runCase("offline-exports", async caseDir => {
      const { page, downloads } = await launchApp(caseDir, {}, true);
      await typeScript(page, "Offline Script", "INT. OFFLINE - DAY", "Local export text.");
      await waitForRecovery(page);
      const blocked = await page.evaluate(async () => {
        try { await fetch("https://example.com/"); return false; } catch { return true; }
      });
      assert.equal(blocked, true);

      for (const [button, filename] of [["#pdfBtn", "Offline Script.pdf"], ["#fdxBtn", "Offline Script.fdx"], ["#fountainBtn", "Offline Script.fountain"], ["#exportCopyBtn", "Offline Script.draftlight"]]) {
        await page.locator(button).click();
        await page.waitForFunction(name => document.getElementById("toast").textContent === name + " saved.", filename, { timeout: 15000 });
        const exportedPath = path.join(downloads, filename);
        const minimumSize = filename.endsWith(".fountain") ? 1 : 100;
        assert.ok(fs.statSync(exportedPath).size >= minimumSize, filename + " should be nonempty");
        if (filename.endsWith(".fountain")) {
          assert.match(fs.readFileSync(exportedPath, "utf8"), /Local export text\./);
        }
      }
      const state = await saveState(page);
      assert.equal(state.dirty, true);
      assert.equal(state.filePath, null);
      await killApp();
      results.push("offline block + PDF/FDX/Fountain/copy exports without implicit document save");
    });

    assert.deepEqual(pageErrors, []);
    console.log("\nDESKTOP TESTS PASS");
    console.log(JSON.stringify({ result: "PASS", mode: PACKAGED_EXE ? "packaged executable" : "Electron source", cases: results, runtimeErrors: pageErrors.length }, null, 2));
  } finally {
    await killApp();
  }
})().catch(error => {
  console.error("\nDESKTOP TEST FAILURE:", error);
  process.exitCode = 1;
});
