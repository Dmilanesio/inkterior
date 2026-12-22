const { app, BrowserWindow, Menu, dialog, session, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const {
  atomicWriteFile,
  readJSONFile,
  writeJSONFile,
  removeFileIfExists
} = require("./document-store");

const fsp = fs.promises;
const windowStates = new Map();
const documentWriteChains = new Map();
let recoveryChain = Promise.resolve();
let metadataChain = Promise.resolve();

app.setName("Draftlight");

// Optional paths are useful for portable installations and isolated testing.
if (process.env.DRAFTLIGHT_USERDATA) {
  app.setPath("userData", path.resolve(process.env.DRAFTLIGHT_USERDATA));
}

function metadataPath() {
  return path.join(app.getPath("userData"), "documents.json");
}

function recoveryPath() {
  return path.join(app.getPath("userData"), "recovery.json");
}

function enqueue(chain, operation) {
  const result = chain.then(operation, operation);
  return { result, tail: result.catch(() => {}) };
}

function enqueueRecovery(operation) {
  const queued = enqueue(recoveryChain, operation);
  recoveryChain = queued.tail;
  return queued.result;
}

function enqueueMetadata(operation) {
  const queued = enqueue(metadataChain, operation);
  metadataChain = queued.tail;
  return queued.result;
}

async function readMetadata() {
  const value = await readJSONFile(metadataPath(), { lastFile: null, recents: [] });
  return {
    lastFile: value && typeof value.lastFile === "string" ? value.lastFile : null,
    recents: value && Array.isArray(value.recents) ? value.recents.filter(entry => entry && typeof entry.path === "string").slice(0, 8) : [],
    legacyMigrationDone: Boolean(value && value.legacyMigrationDone === true)
  };
}

async function recentStatus(metadata) {
  return Promise.all(metadata.recents.map(async entry => {
    try {
      const info = await fsp.stat(entry.path);
      return { path: entry.path, name: path.basename(entry.path), exists: info.isFile(), mtimeMs: info.mtimeMs };
    } catch {
      return { path: entry.path, name: path.basename(entry.path), exists: false, mtimeMs: null };
    }
  }));
}

async function updateCurrentMetadata(windowState, filePath) {
  return enqueueMetadata(async () => {
    const metadata = await readMetadata();
    metadata.lastFile = filePath;
    if (filePath) {
      metadata.recents = [
        { path: filePath, lastOpened: new Date().toISOString() },
        ...metadata.recents.filter(entry => path.resolve(entry.path) !== path.resolve(filePath))
      ].slice(0, 8);
    }
    await writeJSONFile(metadataPath(), metadata);
    return metadata;
  });
}

function stateForSender(sender) {
  const state = windowStates.get(sender.id);
  if (!state) throw new Error("Draftlight window is not available");
  return state;
}

async function pathAllowed(windowState, candidate) {
  if (!candidate) return false;
  const resolved = path.resolve(candidate);
  if (windowState.allowedPaths.has(resolved)) return true;
  if (windowState.currentPath && path.resolve(windowState.currentPath) === resolved) return true;
  const metadata = await readMetadata();
  if (metadata.lastFile && path.resolve(metadata.lastFile) === resolved) return true;
  return metadata.recents.some(entry => path.resolve(entry.path) === resolved);
}

async function getStartupState(windowState) {
  const metadata = await readMetadata();
  const recents = await recentStatus(metadata);
  recents.forEach(entry => { if (entry.exists) windowState.allowedPaths.add(path.resolve(entry.path)); });

  let lastFile = null;
  if (metadata.lastFile) {
    const filePath = path.resolve(metadata.lastFile);
    windowState.allowedPaths.add(filePath);
    try {
      const [contents, info] = await Promise.all([fsp.readFile(filePath, "utf8"), fsp.stat(filePath)]);
      lastFile = { path: filePath, name: path.basename(filePath), exists: true, mtimeMs: info.mtimeMs, contents };
    } catch {
      lastFile = { path: filePath, name: path.basename(filePath), exists: false, mtimeMs: null, contents: null };
    }
  }

  let recovery = null;
  let recoveryError = null;
  try {
    recovery = await readJSONFile(recoveryPath(), null);
    if (recovery && (!recovery.project || !Array.isArray(recovery.project.blocks))) {
      throw new Error("Recovery snapshot does not contain a valid project");
    }
    if (recovery && recovery.filePath) {
      const filePath = path.resolve(recovery.filePath);
      recovery.filePath = filePath;
      windowState.allowedPaths.add(filePath);
      try {
        const info = await fsp.stat(filePath);
        recovery.fileExists = info.isFile();
        recovery.fileMtimeMs = info.mtimeMs;
      } catch {
        recovery.fileExists = false;
        recovery.fileMtimeMs = null;
      }
    } else if (recovery) {
      recovery.filePath = null;
      recovery.fileExists = false;
      recovery.fileMtimeMs = null;
    }
  } catch (error) {
    // Preserve malformed recovery for manual inspection rather than deleting it.
    recovery = null;
    recoveryError = error.message;
  }

  return { lastFile, recents, recovery, recoveryError, legacyMigrationDone: metadata.legacyMigrationDone };
}

async function openDocument(windowState, requestedPath) {
  let filePath = requestedPath ? path.resolve(requestedPath) : null;
  if (filePath && !(await pathAllowed(windowState, filePath))) {
    throw new Error("This file is not in Draftlight's recent documents");
  }

  if (!filePath && process.env.DRAFTLIGHT_TEST_OPEN_PATH) {
    filePath = path.resolve(process.env.DRAFTLIGHT_TEST_OPEN_PATH);
  }

  if (!filePath) {
    const owner = windowState.win;
    const result = await dialog.showOpenDialog(owner, {
      title: "Open Draftlight document",
      defaultPath: app.getPath("downloads"),
      properties: ["openFile"],
      filters: [
        { name: "Draftlight and screenplay files", extensions: ["draftlight", "json", "fdx", "fountain", "txt"] },
        { name: "All files", extensions: ["*"] }
      ]
    });
    if (result.canceled || !result.filePaths.length) return { canceled: true };
    filePath = path.resolve(result.filePaths[0]);
  }

  const [contents, info] = await Promise.all([fsp.readFile(filePath, "utf8"), fsp.stat(filePath)]);
  windowState.allowedPaths.add(filePath);
  return {
    ok: true,
    path: filePath,
    fileName: path.basename(filePath),
    contents,
    mtimeMs: info.mtimeMs
  };
}

async function setCurrentDocument(windowState, filePath) {
  if (filePath) {
    const resolved = path.resolve(filePath);
    if (!(await pathAllowed(windowState, resolved))) {
      throw new Error("The document path was not opened or recorded by Draftlight");
    }
    windowState.currentPath = resolved;
    windowState.allowedPaths.add(resolved);
    const metadata = await updateCurrentMetadata(windowState, resolved);
    return { ok: true, path: resolved, recents: await recentStatus(metadata) };
  }

  windowState.currentPath = null;
  const metadata = await updateCurrentMetadata(windowState, null);
  return { ok: true, path: null, recents: await recentStatus(metadata) };
}

function validateProjectContents(contents) {
  if (typeof contents !== "string" || contents.length > 50 * 1024 * 1024) {
    throw new Error("Invalid document contents");
  }
  const project = JSON.parse(contents);
  if (!project || !Array.isArray(project.blocks)) throw new Error("Invalid Draftlight project");
}

async function saveDocument(windowState, contents, options) {
  validateProjectContents(contents);
  const saveAs = Boolean(options && options.saveAs);
  let target = !saveAs && windowState.currentPath ? windowState.currentPath : null;

  // Explicit test adapter; normal users can only save to the current path or
  // a path chosen through the native Save As dialog.
  if (!target && process.env.DRAFTLIGHT_TEST_SAVE_PATH) {
    target = path.resolve(process.env.DRAFTLIGHT_TEST_SAVE_PATH);
  }

  if (!target) {
    const suggestedName = String(options && options.suggestedName || "Untitled Screenplay.draftlight")
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-");
    const result = await dialog.showSaveDialog(windowState.win, {
      title: "Save Draftlight document",
      defaultPath: windowState.currentPath || path.join(app.getPath("downloads"), suggestedName),
      filters: [{ name: "Draftlight document", extensions: ["draftlight"] }]
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    target = path.resolve(result.filePath);
  }

  target = path.resolve(target);
  if (!path.extname(target)) target += ".draftlight";

  const previous = documentWriteChains.get(target) || Promise.resolve();
  const operation = previous.catch(() => {}).then(() => atomicWriteFile(target, contents));
  documentWriteChains.set(target, operation);

  let result;
  try {
    result = await operation;
  } finally {
    if (documentWriteChains.get(target) === operation) documentWriteChains.delete(target);
  }

  windowState.currentPath = target;
  windowState.allowedPaths.add(target);
  const metadata = await updateCurrentMetadata(windowState, target);
  return {
    ok: true,
    path: target,
    fileName: path.basename(target),
    mtimeMs: result.mtimeMs,
    recents: await recentStatus(metadata)
  };
}

function validateRecovery(snapshot) {
  if (!snapshot || !snapshot.project || !Array.isArray(snapshot.project.blocks)) {
    throw new Error("Invalid recovery project");
  }
  if (snapshot.filePath !== null && typeof snapshot.filePath !== "string") {
    throw new Error("Invalid recovery file path");
  }
}

async function writeRecovery(windowState, snapshot, options) {
  validateRecovery(snapshot);
  if (snapshot.filePath) {
    const resolved = path.resolve(snapshot.filePath);
    if (!(await pathAllowed(windowState, resolved))) {
      throw new Error("Recovery path is not a current or recent document");
    }
    snapshot.filePath = resolved;
    windowState.allowedPaths.add(resolved);
  }

  return enqueueRecovery(async () => {
    let conflictPath = null;
    if (options && options.preserveExisting) {
      try {
        const existing = await fsp.readFile(recoveryPath(), "utf8");
        conflictPath = path.join(app.getPath("userData"), "recovery-conflict-" + randomUUID() + ".json");
        await atomicWriteFile(conflictPath, existing);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    await writeJSONFile(recoveryPath(), snapshot);
    if (options && options.preserveExisting) {
      // localStorage can lose a recent marker in a hard crash. Keep a second,
      // durable completion flag so a preserved legacy project is not migrated
      // repeatedly after its recovery snapshot is already safe on disk.
      await enqueueMetadata(async () => {
        const metadata = await readMetadata();
        if (!metadata.legacyMigrationDone) {
          metadata.legacyMigrationDone = true;
          await writeJSONFile(metadataPath(), metadata);
        }
      });
    }
    return { ok: true, conflictPath };
  });
}

function clearRecovery() {
  return enqueueRecovery(async () => {
    await removeFileIfExists(recoveryPath());
    return { ok: true };
  });
}

async function listRecent() {
  return recentStatus(await readMetadata());
}

// Narrow IPC surface. The renderer cannot request an arbitrary save path.
ipcMain.handle("draftlight:get-startup-state", event => getStartupState(stateForSender(event.sender)));
ipcMain.handle("draftlight:open-file", event => openDocument(stateForSender(event.sender), null));
ipcMain.handle("draftlight:open-recent", (event, filePath) => openDocument(stateForSender(event.sender), filePath));
ipcMain.handle("draftlight:set-current-document", (event, filePath) => setCurrentDocument(stateForSender(event.sender), filePath));
ipcMain.handle("draftlight:save-document", (event, contents, options) => saveDocument(stateForSender(event.sender), contents, options));
ipcMain.handle("draftlight:list-recent", () => listRecent());
ipcMain.handle("draftlight:write-recovery", (event, snapshot, options) => writeRecovery(stateForSender(event.sender), snapshot, options));
ipcMain.handle("draftlight:clear-recovery", () => clearRecovery());

ipcMain.on("draftlight:close-response", (event, payload) => {
  const windowState = windowStates.get(event.sender.id);
  if (!windowState || !payload || payload.requestID !== windowState.closeRequestID) return;
  if (payload.decision === "close") {
    windowState.allowClose = true;
    windowState.closePending = false;
    windowState.win.close();
  } else {
    windowState.closePending = false;
  }
});

// Draftlight is deliberately local-only. Block all HTTP(S) requests, including
// accidental remote content, while allowing file:, blob:, and data: URLs.
function enforceOfflineMode() {
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: /^https?:/i.test(details.url) });
  });
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
}

function filtersForFilename(filename) {
  const extension = path.extname(filename).toLowerCase();
  if (extension === ".pdf") return [{ name: "PDF document", extensions: ["pdf"] }];
  if (extension === ".fdx") return [{ name: "Final Draft script", extensions: ["fdx"] }];
  if (extension === ".fountain") return [{ name: "Fountain script", extensions: ["fountain"] }];
  if (extension === ".draftlight") return [{ name: "Draftlight document", extensions: ["draftlight"] }];
  return [{ name: "All files", extensions: ["*"] }];
}

function uniqueSavePath(filePath) {
  if (!fs.existsSync(filePath)) return filePath;
  const extension = path.extname(filePath);
  const stem = filePath.slice(0, -extension.length);
  for (let index = 2; ; index += 1) {
    const candidate = stem + " (" + index + ")" + extension;
    if (!fs.existsSync(candidate)) return candidate;
  }
}

function sendDownloadResult(webContents, result) {
  if (webContents && !webContents.isDestroyed()) {
    webContents.send("draftlight-download-result", result);
  }
}

function handleDownloads(webContents) {
  webContents.session.on("will-download", (_event, item, sourceWebContents) => {
    const filename = item.getFilename() || "Draftlight-export";
    const automaticDirectory = process.env.DRAFTLIGHT_DOWNLOAD_DIR;
    let savePath;

    try {
      if (automaticDirectory) {
        const directory = path.resolve(automaticDirectory);
        fs.mkdirSync(directory, { recursive: true });
        savePath = uniqueSavePath(path.join(directory, filename));
      } else {
        const owner = BrowserWindow.fromWebContents(sourceWebContents) || BrowserWindow.getFocusedWindow();
        const options = {
          title: "Export Draftlight file",
          defaultPath: path.join(app.getPath("downloads"), filename),
          filters: filtersForFilename(filename)
        };
        savePath = owner ? dialog.showSaveDialogSync(owner, options) : dialog.showSaveDialogSync(options);
      }

      if (!savePath) {
        item.cancel();
        sendDownloadResult(sourceWebContents, { state: "cancelled", filename });
        return;
      }

      item.setSavePath(savePath);
      item.once("done", (_event, state) => {
        sendDownloadResult(sourceWebContents, {
          state,
          filename: path.basename(item.getSavePath() || savePath)
        });
      });
    } catch (error) {
      item.cancel();
      sendDownloadResult(sourceWebContents, {
        state: "interrupted",
        filename,
        error: error.message
      });
    }
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 980,
    minHeight: 700,
    show: false,
    backgroundColor: "#0c0e13",
    title: "Draftlight",
    autoHideMenuBar: true,
    icon: path.join(__dirname, "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false
    }
  });

  const webContentsID = win.webContents.id;
  const windowState = {
    win,
    currentPath: null,
    allowedPaths: new Set(),
    allowClose: false,
    closePending: false,
    closeRequestID: 0
  };
  windowStates.set(webContentsID, windowState);

  win.on("close", event => {
    if (windowState.allowClose) return;
    event.preventDefault();
    if (windowState.closePending) return;
    windowState.closePending = true;
    windowState.closeRequestID += 1;
    win.webContents.send("draftlight-close-requested", { requestID: windowState.closeRequestID });
  });
  win.on("closed", () => windowStates.delete(webContentsID));

  Menu.setApplicationMenu(null);
  win.once("ready-to-show", () => win.show());
  handleDownloads(win.webContents);

  // Prevent the local editor from navigating to remote content or opening tabs.
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("file:") && !url.startsWith("blob:") && !url.startsWith("data:")) {
      event.preventDefault();
    }
  });

  win.loadFile(path.join(__dirname, "..", "Draftlight.html"));
}

app.whenReady().then(() => {
  enforceOfflineMode();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => app.quit());
