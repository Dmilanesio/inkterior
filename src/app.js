(function () {
  "use strict";

  const Core = window.DraftlightCore;
  const isDesktop = Boolean(window.DraftlightDesktop && window.DraftlightDesktop.isDesktop);
  const STORAGE_KEY = "draftlight.project.v1";
  const MIGRATION_KEY = "draftlight.saveModel.v2";
  const RECOVERY_VERSION = 1;

  const byID = function (id) { return document.getElementById(id); };
  const ui = {
    editor: byID("editor"),
    pageScroll: byID("pageScroll"),
    titleInput: byID("titleInput"),
    authorInput: byID("authorInput"),
    elementSelect: byID("elementSelect"),
    saveState: byID("saveState"),
    saveText: byID("saveText"),
    pageStat: byID("pageStat"),
    wordStat: byID("wordStat"),
    runtimeStat: byID("runtimeStat"),
    footerStats: byID("footerStats"),
    sceneList: byID("sceneList"),
    sceneCount: byID("sceneCount"),
    fileInput: byID("fileInput"),
    shortcutsDialog: byID("shortcutsDialog"),
    toast: byID("toast"),
    page: byID("page"),
    findBar: byID("findBar"),
    findInput: byID("findInput"),
    replaceInput: byID("replaceInput"),
    findCount: byID("findCount"),
    findCase: byID("findCase"),
    recentSection: byID("recentSection"),
    recentList: byID("recentList"),
    saveAsBtn: byID("saveAsBtn"),
    saveBtnLabel: byID("saveBtnLabel"),
    exportCopyBtn: byID("exportCopyBtn"),
    recoveryDialog: byID("recoveryDialog"),
    recoveryMessage: byID("recoveryMessage"),
    recoveryRestoreBtn: byID("recoveryRestoreBtn"),
    recoveryDiscardBtn: byID("recoveryDiscardBtn"),
    dirtyDialog: byID("dirtyDialog"),
    dirtyMessage: byID("dirtyMessage"),
    dirtySaveBtn: byID("dirtySaveBtn"),
    dirtyDontSaveBtn: byID("dirtyDontSaveBtn"),
    dirtyCancelBtn: byID("dirtyCancelBtn"),
    saveShortcutLabel: byID("saveShortcutLabel"),
    saveAsShortcutRow: byID("saveAsShortcutRow"),
    basedOnInput: byID("basedOnInput"),
    contactInput: byID("contactInput"),
    draftDateInput: byID("draftDateInput"),
    pageSizeSelect: byID("pageSizeSelect"),
    themeSelect: byID("themeSelect"),
    zoomOutBtn: byID("zoomOutBtn"),
    zoomInBtn: byID("zoomInBtn"),
    zoomLabel: byID("zoomLabel"),
    typewriterToggle: byID("typewriterToggle"),
    focusToggle: byID("focusToggle"),
    revisionList: byID("revisionList"),
    revisionCount: byID("revisionCount"),
    revisionBtn: byID("revisionBtn"),
    lockPagesBtn: byID("lockPagesBtn"),
    clearRevisionsBtn: byID("clearRevisionsBtn"),
    snapshotBtn: byID("snapshotBtn"),
    snapshotList: byID("snapshotList"),
    snapshotCount: byID("snapshotCount"),
    dualBtn: byID("dualBtn"),
    palette: byID("palette"),
    paletteInput: byID("paletteInput"),
    paletteList: byID("paletteList"),
    inputDialog: byID("inputDialog"),
    inputDialogTitle: byID("inputDialogTitle"),
    inputDialogLabel: byID("inputDialogLabel"),
    inputDialogField: byID("inputDialogField"),
    inputDialogConfirm: byID("inputDialogConfirm"),
    inputDialogCancel: byID("inputDialogCancel")
  };

  let state;
  let currentBlockID = null;
  let saveTimer = null;
  let toastTimer = null;
  let storageAvailable = true;
  let appReady = false;
  let fileSaveInProgress = false;
  let navigationLock = false;
  let recoveryChain = Promise.resolve();
  let lastRecoveryAt = null;
  let recoveryOffer = null;
  let dirtyResolver = null;
  let recents = [];

  const documentState = {
    filePath: null,
    fileName: "",
    dirty: false,
    revision: 0,
    lastSavedRevision: 0
  };

  // Undo history holds snapshots of the block list taken before each edit.
  // Typing is coalesced into one entry per burst; structural edits
  // (insert, delete, element change, replace, open, new) get their own.
  const history = { undo: [], redo: [] };
  let typingSnapshot = null;
  let typingTimer = null;

  const autocomplete = { popup: null, items: [], index: 0, blockID: null };
  const finder = { matches: [], index: -1 };

  // View settings live outside the document: they follow the writer,
  // not the script.
  const SETTINGS_KEY = "draftlight.settings.v1";
  const settings = { theme: "dark", zoom: 1, typewriter: false, focus: false };
  try {
    const savedSettings = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || "null");
    if (savedSettings && typeof savedSettings === "object") {
      if (["dark", "light", "sepia"].indexOf(savedSettings.theme) >= 0) settings.theme = savedSettings.theme;
      if (typeof savedSettings.zoom === "number") settings.zoom = Math.min(1.6, Math.max(0.7, savedSettings.zoom));
      settings.typewriter = Boolean(savedSettings.typewriter);
      settings.focus = Boolean(savedSettings.focus);
    }
  } catch (error) { /* settings are best-effort */ }

  function saveSettings() {
    try { window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (error) { /* ignore */ }
  }

  function applySettings() {
    document.documentElement.dataset.theme = settings.theme;
    document.body.classList.toggle("focus-mode", settings.focus);
    ui.page.style.zoom = String(settings.zoom);
    if (ui.themeSelect) ui.themeSelect.value = settings.theme;
    if (ui.zoomLabel) ui.zoomLabel.textContent = Math.round(settings.zoom * 100) + "%";
    if (ui.typewriterToggle) ui.typewriterToggle.checked = settings.typewriter;
    if (ui.focusToggle) ui.focusToggle.checked = settings.focus;
  }

  function setZoom(zoom) {
    settings.zoom = Math.min(1.6, Math.max(0.7, Math.round(zoom * 20) / 20));
    saveSettings();
    applySettings();
  }

  function makeID() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    return "block-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  function setSaveStatus(mode, message) {
    ui.saveState.classList.toggle("saving", mode === "saving");
    ui.saveState.classList.toggle("error", mode === "error");
    ui.saveState.classList.toggle("dirty", mode === "dirty");
    ui.saveState.title = message;
    ui.saveText.textContent = message;
  }

  function updateDocumentTitle() {
    if (!isDesktop) {
      document.title = (state.title || "Untitled Screenplay") + " — Inkterior";
      return;
    }
    const dirtyMark = documentState.dirty ? "*" : "";
    const fileLabel = documentState.fileName ? " — " + documentState.fileName : "";
    document.title = dirtyMark + (state.title || "Untitled Screenplay") + fileLabel + " — Inkterior";
  }

  function updateSaveIndicator() {
    if (!isDesktop) return;
    updateDocumentTitle();
    if (fileSaveInProgress) {
      setSaveStatus("saving", "Saving…");
    } else if (documentState.dirty) {
      setSaveStatus("dirty", "Unsaved changes" + (documentState.fileName ? " — " + documentState.fileName : ""));
    } else if (documentState.fileName) {
      setSaveStatus("saved", "Saved — " + documentState.fileName);
    } else {
      setSaveStatus("saved", "New document — Ctrl+S to save");
    }
  }

  function showToast(message, isError) {
    window.clearTimeout(toastTimer);
    ui.toast.textContent = message;
    ui.toast.classList.toggle("error", Boolean(isError));
    ui.toast.classList.add("visible");
    toastTimer = window.setTimeout(function () {
      ui.toast.classList.remove("visible");
    }, isError ? 6500 : 3600);
  }

  function localSaveMessage() {
    return isDesktop ? "Saved on this PC" : "Saved locally";
  }

  function notifyDownload(message) {
    // The desktop shell reports the native Save As result after the download
    // finishes; the browser version can confirm immediately.
    if (!isDesktop) showToast(message);
  }

  function downloadBlob(blob, filename) {
    if (isDesktop && typeof window.DraftlightDesktop.exportFile === "function") {
      blob.arrayBuffer().then(function (buffer) {
        return window.DraftlightDesktop.exportFile(filename, buffer);
      }).catch(function (error) {
        showToast("Save failed: " + error.message, true);
      });
      return;
    }
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function baseFilename() {
    return Core.sanitizeFilename(state.title);
  }

  function hasScriptContent() {
    return state.blocks.some(function (block) { return Core.cleanExportText(block.text).length > 0; });
  }

  function loadInitialProject() {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) return Core.normalizeProject(JSON.parse(saved));
    } catch (error) {
      storageAvailable = false;
      console.warn("Inkterior could not read local autosave:", error);
    }
    return Core.createEmptyProject(makeID);
  }

  function saveLocal() {
    if (isDesktop) return flushRecovery();
    window.clearTimeout(saveTimer);
    saveTimer = null;
    state.updatedAt = new Date().toISOString();
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      storageAvailable = true;
      setSaveStatus("saved", localSaveMessage());
      return true;
    } catch (error) {
      storageAvailable = false;
      setSaveStatus("error", "Autosave unavailable — use Backup");
      console.warn("Inkterior could not write local autosave:", error);
      return false;
    }
  }

  function scheduleSave() {
    window.clearTimeout(saveTimer);
    if (isDesktop) {
      documentState.revision += 1;
      documentState.dirty = true;
      updateSaveIndicator();
      saveTimer = window.setTimeout(function () {
        saveTimer = null;
        queueRecoveryWrite().catch(function (error) {
          console.warn("Inkterior recovery write failed:", error);
          setSaveStatus("error", "Recovery unavailable — save a file");
        });
      }, 450);
      return;
    }
    setSaveStatus("saving", "Saving…");
    saveTimer = window.setTimeout(saveLocal, 450);
  }

  function setCleanDocument(filePath) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
    documentState.filePath = filePath || null;
    documentState.fileName = filePath ? filePath.split(/[\\/]/).pop() : "";
    documentState.revision = 0;
    documentState.lastSavedRevision = 0;
    documentState.dirty = false;
    updateSaveIndicator();
  }

  function setPathlessDocument(dirty) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
    documentState.filePath = null;
    documentState.fileName = "";
    documentState.revision = dirty ? 1 : 0;
    documentState.lastSavedRevision = 0;
    documentState.dirty = Boolean(dirty);
    updateSaveIndicator();
  }

  function queueRecoveryWrite(options) {
    if (!isDesktop || !documentState.dirty) return Promise.resolve({ skipped: true });
    const timestamp = new Date().toISOString();
    state.updatedAt = timestamp;
    const snapshot = {
      version: RECOVERY_VERSION,
      project: JSON.parse(JSON.stringify(state)),
      filePath: documentState.filePath,
      timestamp: timestamp,
      revision: documentState.revision,
      lastSavedRevision: documentState.lastSavedRevision,
      dirty: true
    };
    const operation = async function () {
      const result = await window.DraftlightDesktop.writeRecovery(snapshot, options || {});
      if (snapshot.revision === documentState.revision) lastRecoveryAt = timestamp;
      return result;
    };
    recoveryChain = recoveryChain.catch(function () {}).then(operation);
    return recoveryChain;
  }

  async function flushRecovery() {
    if (!isDesktop) return saveLocal();
    window.clearTimeout(saveTimer);
    saveTimer = null;
    if (documentState.dirty) return queueRecoveryWrite();
    return recoveryChain;
  }

  async function clearRecoverySnapshot() {
    if (!isDesktop) return;
    window.clearTimeout(saveTimer);
    saveTimer = null;
    recoveryChain = recoveryChain.catch(function () {}).then(function () {
      return window.DraftlightDesktop.clearRecovery();
    });
    await recoveryChain;
    lastRecoveryAt = null;
  }

  function renderRecents(entries) {
    if (!isDesktop || !ui.recentList) return;
    recents = Array.isArray(entries) ? entries : recents;
    ui.recentList.replaceChildren();
    if (!recents.length) {
      const note = document.createElement("p");
      note.className = "empty-scene-note";
      note.textContent = "Saved documents will appear here.";
      ui.recentList.appendChild(note);
      return;
    }
    recents.forEach(function (entry) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "recent-item" + (entry.exists ? "" : " missing");
      button.dataset.path = entry.path;
      button.title = entry.path;
      const name = document.createElement("span");
      name.className = "recent-name";
      name.textContent = entry.name || entry.path.split(/[\\/]/).pop();
      const location = document.createElement("span");
      location.className = "recent-path";
      location.textContent = entry.exists ? entry.path : "Missing — " + entry.path;
      button.append(name, location);
      button.addEventListener("click", function () { requestOpenRecent(entry.path); });
      ui.recentList.appendChild(button);
    });
  }

  async function refreshRecents(entries) {
    if (!isDesktop) return;
    try {
      renderRecents(entries || await window.DraftlightDesktop.listRecent());
    } catch (error) {
      console.warn("Could not refresh recent files:", error);
    }
  }

  function snapshotBlocks() {
    return JSON.stringify({ blocks: state.blocks, currentBlockID: currentBlockID });
  }

  function pushHistory(json) {
    history.undo.push(json);
    if (history.undo.length > 100) history.undo.shift();
    history.redo.length = 0;
    if (typeof updateUndoButtons === "function") updateUndoButtons();
  }

  function flushTypingSnapshot() {
    window.clearTimeout(typingTimer);
    typingTimer = null;
    if (typingSnapshot !== null) {
      if (typingSnapshot !== snapshotBlocks()) pushHistory(typingSnapshot);
      typingSnapshot = null;
    }
  }

  // Call before any structural mutation so Ctrl+Z can reverse it.
  function recordHistory() {
    flushTypingSnapshot();
    pushHistory(snapshotBlocks());
  }

  // Call on text input; the snapshot is taken before the burst's first
  // character lands in state, then committed after a short pause.
  function noteTyping() {
    if (typingSnapshot === null) typingSnapshot = snapshotBlocks();
    window.clearTimeout(typingTimer);
    typingTimer = window.setTimeout(flushTypingSnapshot, 900);
  }

  function restoreSnapshot(json) {
    const snapshot = JSON.parse(json);
    state.blocks = snapshot.blocks;
    closeAutocomplete();
    renderProject();
    const targetID = getBlockByID(snapshot.currentBlockID) ? snapshot.currentBlockID : state.blocks[0].id;
    focusBlock(targetID, "end");
    const element = getBlockElement(targetID);
    if (element) element.scrollIntoView({ block: "nearest" });
    scheduleSave();
    refreshFindMatches(false);
  }

  function updateUndoButtons() {
    const u = byID("undoBtn"), r = byID("redoBtn");
    if (u) u.disabled = !history.undo.length;
    if (r) r.disabled = !history.redo.length;
  }

  function undo() {
    flushTypingSnapshot();
    if (!history.undo.length) {
      showToast("Nothing to undo.");
      return;
    }
    history.redo.push(snapshotBlocks());
    restoreSnapshot(history.undo.pop());
    updateUndoButtons();
  }

  function redo() {
    flushTypingSnapshot();
    if (!history.redo.length) {
      showToast("Nothing to redo.");
      return;
    }
    history.undo.push(snapshotBlocks());
    restoreSnapshot(history.redo.pop());
    updateUndoButtons();
  }

  function getBlockByID(id) {
    return state.blocks.find(function (block) { return block.id === id; });
  }

  function getBlockElement(id) {
    return Array.from(ui.editor.querySelectorAll(".block")).find(function (element) {
      return element.dataset.id === id;
    }) || null;
  }

  function getCurrentElement() {
    const selected = getBlockElement(currentBlockID);
    if (selected) return selected;
    const active = document.activeElement && document.activeElement.closest ? document.activeElement.closest(".block") : null;
    return active || ui.editor.querySelector(".block");
  }

  function setCurrentBlock(element) {
    if (!element) return;
    currentBlockID = element.dataset.id;
    ui.elementSelect.value = element.dataset.type;
    Array.from(ui.editor.querySelectorAll(".block.current")).forEach(function (other) {
      if (other !== element) other.classList.remove("current");
    });
    element.classList.add("current");
    updateActiveScene();
    if (settings.typewriter) centerBlock(element);
  }

  // Typewriter scrolling keeps the current block at the vertical center
  // of the viewport, the way a typewriter carriage holds the line.
  function centerBlock(element) {
    if (!element || !ui.pageScroll) return;
    const scrollRect = ui.pageScroll.getBoundingClientRect();
    const blockRect = element.getBoundingClientRect();
    const delta = (blockRect.top + blockRect.height / 2) - (scrollRect.top + scrollRect.height / 2);
    if (Math.abs(delta) > 2) ui.pageScroll.scrollTop += delta;
  }

  function focusBlock(id, position) {
    const element = getBlockElement(id);
    if (!element) return;
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(position !== "end");
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    setCurrentBlock(element);
  }

  function updateBlockClasses(element, block) {
    const isEmpty = !String(block.text || "").trim();
    element.className = "block type-" + block.type + (isEmpty ? " empty" : "") + (block.rev ? " revised" : "");
    const rev = Core.revisionByID(state && state.revisions, block.rev);
    if (rev) element.style.setProperty("--rev-color", rev.hex);
    element.dataset.type = block.type;
    element.dataset.placeholder = Core.ELEMENTS[block.type].placeholder;
    element.dataset.label = Core.ELEMENTS[block.type].label;
    element.setAttribute("aria-label", Core.ELEMENTS[block.type].label);
  }

  function createBlockElement(block) {
    const element = document.createElement("div");
    element.dataset.id = block.id;
    element.setAttribute("contenteditable", "plaintext-only");
    if (element.contentEditable === "inherit") element.setAttribute("contenteditable", "true");
    element.setAttribute("role", "textbox");
    element.setAttribute("spellcheck", "true");
    element.textContent = block.text;
    updateBlockClasses(element, block);
    return element;
  }

  function renderBlocks() {
    ui.editor.replaceChildren();
    const groups = Core.dualGroups(state.blocks);
    const groupByStart = {};
    groups.forEach(function (group) { groupByStart[group.start] = group; });
    for (let i = 0; i < state.blocks.length;) {
      const group = groupByStart[i];
      if (!group) {
        ui.editor.appendChild(createBlockElement(state.blocks[i]));
        i += 1;
        continue;
      }
      const row = document.createElement("div");
      row.className = "dual-row";
      const left = document.createElement("div");
      left.className = "dual-col";
      const right = document.createElement("div");
      right.className = "dual-col";
      state.blocks.slice(group.start, group.split).forEach(function (block) {
        left.appendChild(createBlockElement(block));
      });
      state.blocks.slice(group.split, group.end).forEach(function (block) {
        right.appendChild(createBlockElement(block));
      });
      row.append(left, right);
      ui.editor.appendChild(row);
      i = group.end;
    }
    const current = getBlockElement(currentBlockID);
    if (current) current.classList.add("current");
  }

  function renderProject() {
    ui.titleInput.value = state.title;
    ui.authorInput.value = state.author;
    if (ui.basedOnInput) ui.basedOnInput.value = state.basedOn || "";
    if (ui.contactInput) ui.contactInput.value = state.contact || "";
    if (ui.draftDateInput) ui.draftDateInput.value = state.draftDate || "";
    if (ui.pageSizeSelect) ui.pageSizeSelect.value = Core.normalizePageSize(state.pageSize);
    currentBlockID = state.blocks[0].id;
    renderBlocks();
    ui.elementSelect.value = state.blocks[0].type;
    updateDocumentTitle();
    if (isDesktop) updateSaveIndicator();
    updateStats();
    renderSnapshots();
    renderRevisions();
  }

  function updateActiveScene() {
    let activeSceneID = null;
    for (const block of state.blocks) {
      if (block.type === "scene" && Core.cleanExportText(block.text)) activeSceneID = block.id;
      if (block.id === currentBlockID) break;
    }
    Array.from(ui.sceneList.children).forEach(function (button) {
      button.classList.toggle("active", button.dataset.id === activeSceneID);
    });
  }

  function renderScenes() {
    const scenes = state.blocks.filter(function (block) {
      return block.type === "scene" && Core.cleanExportText(block.text);
    });
    ui.sceneList.replaceChildren();
    ui.sceneCount.textContent = String(scenes.length);

    if (!scenes.length) {
      const note = document.createElement("p");
      note.className = "empty-scene-note";
      note.textContent = "Your scene headings will appear here.";
      ui.sceneList.appendChild(note);
      return;
    }

    scenes.forEach(function (block, index) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "scene-item";
      button.dataset.id = block.id;
      button.title = "Go to " + Core.displayText(block);

      const number = document.createElement("span");
      number.className = "scene-number";
      number.textContent = String(index + 1).padStart(2, "0");
      const name = document.createElement("span");
      name.className = "scene-name";
      name.textContent = Core.displayText(block);
      button.append(number, name);
      button.addEventListener("click", function () {
        focusBlock(block.id, "end");
        getBlockElement(block.id).scrollIntoView({ behavior: "smooth", block: "center" });
      });
      ui.sceneList.appendChild(button);
    });
    updateActiveScene();
  }

  function updateStats() {
    const stats = Core.getStats(state.blocks, { pageSize: state.pageSize, lockedPages: state.lockedPages });
    ui.pageStat.textContent = String(stats.pages);
    ui.wordStat.textContent = stats.words.toLocaleString();
    ui.runtimeStat.textContent = String(stats.minutes);
    ui.footerStats.textContent = stats.pages + (stats.pages === 1 ? " page" : " pages") + " · " + stats.words.toLocaleString() + (stats.words === 1 ? " word" : " words");
    renderScenes();
  }

  function updateBlockFromElement(element) {
    const block = getBlockByID(element.dataset.id);
    if (!block) return;
    const text = element.innerText.replace(/\r/g, "").replace(/\n+/g, " ");
    if (block.text !== text) {
      block.text = text;
      tagRevision(block);
      element.classList.toggle("revised", Boolean(block.rev));
      const rev = Core.revisionByID(state.revisions, block.rev);
      if (rev) element.style.setProperty("--rev-color", rev.hex);
      scheduleSave();
      updateStats();
    }
    const isEmpty = !text.trim();
    element.classList.toggle("empty", isEmpty);
    updateActiveScene();
  }

  function setBlockType(type, element) {
    const target = element || getCurrentElement();
    if (!target) return;
    const block = getBlockByID(target.dataset.id);
    if (!block) return;
    const nextType = Core.normalizeType(type);
    if (block.type !== nextType) recordHistory();
    const wasDual = Boolean(Core.dualColumns(state.blocks)[block.id]);
    if (block.type !== nextType) tagRevision(block);
    block.type = nextType;
    if (nextType !== "character") delete block.dual;
    if (wasDual || block.dual) {
      renderBlocks();
      const fresh = getBlockElement(block.id);
      if (fresh) { fresh.focus(); setCurrentBlock(fresh); }
    } else {
      updateBlockClasses(target, block);
      setCurrentBlock(target);
    }
    scheduleSave();
    updateStats();
  }

  // Ctrl+D: pair this character with the speaker before it (dual
  // dialogue), or unpair it.
  function toggleDual() {
    const element = getCurrentElement();
    const block = element ? getBlockByID(element.dataset.id) : null;
    if (!block) return;
    if (block.type !== "character") {
      showToast("Dual dialogue starts on a character name. Put the cursor on the second speaker's name and press Ctrl+D.", true);
      return;
    }
    recordHistory();
    if (block.dual) {
      delete block.dual;
      renderBlocks();
      focusBlock(block.id, "end");
      showToast("Dual dialogue off for " + (Core.displayText(block) || "this character") + ".");
    } else {
      block.dual = true;
      if (!Core.dualColumns(state.blocks)[block.id]) {
        delete block.dual;
        history.undo.pop();
        showToast("Nothing to pair with — dual dialogue needs another character's speech immediately before this one.", true);
        return;
      }
      renderBlocks();
      focusBlock(block.id, "end");
      showToast("Dual dialogue on. Both speakers now share the page side by side.");
    }
    scheduleSave();
    updateStats();
  }

  function insertBlockAfter(id, type) {
    const index = state.blocks.findIndex(function (block) { return block.id === id; });
    if (index < 0) return;
    recordHistory();
    const block = { id: makeID(), type: Core.normalizeType(type), text: "" };
    tagRevision(block);
    state.blocks.splice(index + 1, 0, block);
    renderBlocks();
    focusBlock(block.id, "end");
    scheduleSave();
    updateStats();
  }

  function removeEmptyBlock(element) {
    const index = state.blocks.findIndex(function (block) { return block.id === element.dataset.id; });
    if (index < 0 || state.blocks.length <= 1) return;
    const block = state.blocks[index];
    if (block.text.length !== 0) return;
    recordHistory();
    const previousID = index > 0 ? state.blocks[index - 1].id : state.blocks[index + 1].id;
    state.blocks.splice(index, 1);
    renderBlocks();
    focusBlock(previousID, index > 0 ? "end" : "start");
    scheduleSave();
    updateStats();
  }

  function handleEditorKeydown(event) {
    const element = event.target.closest ? event.target.closest(".block") : null;
    if (!element || event.isComposing || event.keyCode === 229) return;
    const block = getBlockByID(element.dataset.id);
    if (!block) return;

    if (autocomplete.items.length && autocomplete.blockID === block.id) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        autocomplete.index = (autocomplete.index + delta + autocomplete.items.length) % autocomplete.items.length;
        renderAutocomplete(element);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        acceptAutocomplete();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeAutocomplete();
        return;
      }
    }

    if (event.altKey && /^[1-6]$/.test(event.key)) {
      event.preventDefault();
      setBlockType(Core.ELEMENT_ORDER[Number(event.key) - 1], element);
      return;
    }

    if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      setBlockType(Core.cycleType(block.type, event.shiftKey ? -1 : 1), element);
      return;
    }

    if (event.key === "Enter" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      updateBlockFromElement(element);
      insertBlockAfter(block.id, Core.nextTypeAfterEnter(block.type));
      return;
    }

    if (event.key === "Backspace" && block.text.length === 0 && state.blocks.length > 1) {
      event.preventDefault();
      removeEmptyBlock(element);
    }
  }

  function handlePaste(event) {
    const element = event.target.closest ? event.target.closest(".block") : null;
    if (!element) return;
    event.preventDefault();
    const text = event.clipboardData.getData("text/plain").replace(/\r/g, "").replace(/\n+/g, " ");
    document.execCommand("insertText", false, text);
  }

  function closeAutocomplete() {
    autocomplete.items = [];
    autocomplete.blockID = null;
    if (autocomplete.popup) autocomplete.popup.hidden = true;
  }

  function renderAutocomplete(element) {
    if (!autocomplete.popup) {
      autocomplete.popup = document.createElement("div");
      autocomplete.popup.className = "autocomplete-popup";
      autocomplete.popup.setAttribute("role", "listbox");
      ui.page.appendChild(autocomplete.popup);
    }
    const popup = autocomplete.popup;
    popup.replaceChildren();
    autocomplete.items.forEach(function (item, index) {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "autocomplete-item" + (index === autocomplete.index ? " active" : "");
      option.textContent = item;
      option.addEventListener("mousedown", function (event) {
        event.preventDefault();
        acceptAutocomplete(index);
      });
      popup.appendChild(option);
    });
    const pageRect = ui.page.getBoundingClientRect();
    const elementRect = element.getBoundingClientRect();
    const zoom = settings.zoom || 1;
    popup.style.left = ((elementRect.left - pageRect.left) / zoom) + "px";
    popup.style.top = ((elementRect.bottom - pageRect.top) / zoom + 4) + "px";
    popup.hidden = false;
  }

  function maybeAutocomplete(element) {
    const block = getBlockByID(element.dataset.id);
    if (!block) {
      closeAutocomplete();
      return;
    }
    const text = element.innerText.replace(/\r/g, "").replace(/\n+/g, " ");
    let suggestions = [];

    if (block.type === "character") {
      const prefix = text.trim().toUpperCase();
      if (prefix.length >= 1) {
        suggestions = Core.characterNames(state.blocks)
          .filter(function (name) { return name.startsWith(prefix) && name !== prefix; })
          .slice(0, 6);
      }
    } else if (block.type === "scene") {
      const match = text.match(/^(INT\.|EXT\.|INT\.\/EXT\.|I\/E)\s+(.+)$/i);
      if (match) {
        const prefix = match[2].trim().toUpperCase();
        const lead = match[1].toUpperCase();
        suggestions = Core.sceneLocations(state.blocks)
          .filter(function (location) { return location.startsWith(prefix) && location !== prefix; })
          .slice(0, 6)
          .map(function (location) { return lead + " " + location; });
      }
    }

    if (!suggestions.length) {
      closeAutocomplete();
      return;
    }
    autocomplete.items = suggestions;
    autocomplete.index = 0;
    autocomplete.blockID = block.id;
    renderAutocomplete(element);
  }

  function acceptAutocomplete(index) {
    const value = autocomplete.items[index == null ? autocomplete.index : index];
    const blockID = autocomplete.blockID;
    closeAutocomplete();
    if (!value || !blockID) return;
    const block = getBlockByID(blockID);
    const element = getBlockElement(blockID);
    if (!block || !element) return;
    recordHistory();
    block.text = value;
    element.textContent = value;
    updateBlockClasses(element, block);
    focusBlock(blockID, "end");
    scheduleSave();
    updateStats();
  }

  function collectFindMatches() {
    const query = ui.findInput.value;
    const matches = [];
    if (query) {
      const needle = ui.findCase.checked ? query : query.toLowerCase();
      state.blocks.forEach(function (block) {
        const haystack = ui.findCase.checked ? block.text : block.text.toLowerCase();
        let from = 0;
        for (;;) {
          const at = haystack.indexOf(needle, from);
          if (at < 0) break;
          matches.push({ blockID: block.id, start: at, end: at + query.length });
          from = at + Math.max(1, query.length);
        }
      });
    }
    return matches;
  }

  function refreshFindMatches(keepIndex) {
    if (ui.findBar.hidden) return;
    finder.matches = collectFindMatches();
    if (!keepIndex || finder.index >= finder.matches.length) {
      finder.index = finder.matches.length ? 0 : -1;
    }
    ui.findCount.textContent = finder.matches.length
      ? (finder.index + 1) + " of " + finder.matches.length
      : (ui.findInput.value ? "No results" : "");
  }

  function showFindMatch(index) {
    if (!finder.matches.length) return;
    finder.index = ((index % finder.matches.length) + finder.matches.length) % finder.matches.length;
    const match = finder.matches[finder.index];
    const element = getBlockElement(match.blockID);
    if (!element) return;
    element.focus();
    setCurrentBlock(element);
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    let remaining = match.start;
    while (node && remaining > node.textContent.length) {
      remaining -= node.textContent.length;
      node = walker.nextNode();
    }
    if (node) {
      const range = document.createRange();
      range.setStart(node, Math.min(remaining, node.textContent.length));
      range.setEnd(node, Math.min(remaining + (match.end - match.start), node.textContent.length));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    element.scrollIntoView({ block: "center" });
    ui.findCount.textContent = (finder.index + 1) + " of " + finder.matches.length;
  }

  function openFindBar() {
    const selection = window.getSelection();
    const selected = selection ? String(selection).trim() : "";
    if (selected && selected.length <= 80) ui.findInput.value = selected;
    ui.findBar.hidden = false;
    refreshFindMatches(false);
    ui.findInput.focus();
    ui.findInput.select();
  }

  function closeFindBar() {
    ui.findBar.hidden = true;
    finder.matches = [];
    finder.index = -1;
    const element = getCurrentElement();
    if (element) element.focus();
  }

  function applyReplacement(block, start, end, replacement) {
    block.text = block.text.slice(0, start) + replacement + block.text.slice(end);
    const element = getBlockElement(block.id);
    if (element) {
      element.textContent = block.text;
      updateBlockClasses(element, block);
    }
  }

  function replaceCurrent() {
    refreshFindMatches(true);
    const match = finder.matches[finder.index];
    if (!match) return;
    const block = getBlockByID(match.blockID);
    if (!block) return;
    recordHistory();
    applyReplacement(block, match.start, match.end, ui.replaceInput.value);
    scheduleSave();
    updateStats();
    refreshFindMatches(true);
    if (finder.matches.length) showFindMatch(finder.index);
  }

  function replaceAll() {
    const matches = collectFindMatches();
    if (!matches.length) {
      showToast("No matches to replace.");
      return;
    }
    recordHistory();
    const byBlock = new Map();
    matches.forEach(function (match) {
      if (!byBlock.has(match.blockID)) byBlock.set(match.blockID, []);
      byBlock.get(match.blockID).push(match);
    });
    byBlock.forEach(function (blockMatches, blockID) {
      const block = getBlockByID(blockID);
      if (!block) return;
      blockMatches.sort(function (a, b) { return b.start - a.start; })
        .forEach(function (match) {
          block.text = block.text.slice(0, match.start) + ui.replaceInput.value + block.text.slice(match.end);
        });
      const element = getBlockElement(blockID);
      if (element) {
        element.textContent = block.text;
        updateBlockClasses(element, block);
      }
    });
    scheduleSave();
    updateStats();
    refreshFindMatches(false);
    showToast("Replaced " + matches.length + (matches.length === 1 ? " match." : " matches."));
  }

  async function saveDocument(saveAs) {
    if (!isDesktop) {
      saveBackup();
      return true;
    }
    if (fileSaveInProgress) return false;

    const active = getCurrentElement();
    if (active && document.activeElement === active) updateBlockFromElement(active);
    try {
      await flushRecovery();
    } catch (error) {
      console.warn("Recovery flush before save failed:", error);
    }

    const revision = documentState.revision;
    state.updatedAt = new Date().toISOString();
    const contents = JSON.stringify(state, null, 2);
    fileSaveInProgress = true;
    updateSaveIndicator();

    try {
      const result = await window.DraftlightDesktop.saveDocument(contents, {
        saveAs: Boolean(saveAs || !documentState.filePath),
        suggestedName: baseFilename() + ".inkterior"
      });
      if (result.canceled) {
        showToast("Save canceled.");
        return false;
      }

      documentState.filePath = result.path;
      documentState.fileName = result.fileName;
      documentState.lastSavedRevision = revision;
      documentState.dirty = documentState.revision !== revision;

      let recoveryError = null;
      try {
        if (documentState.dirty) await queueRecoveryWrite();
        else await clearRecoverySnapshot();
      } catch (error) {
        recoveryError = error;
      }
      renderRecents(result.recents);
      if (recoveryError) showToast("File saved, but recovery could not be updated: " + recoveryError.message, true);
      return !documentState.dirty;
    } catch (error) {
      console.error("Inkterior save error:", error);
      showToast("Save failed: " + error.message, true);
      return false;
    } finally {
      fileSaveInProgress = false;
      updateSaveIndicator();
    }
  }

  async function exportCopy() {
    if (!isDesktop) {
      saveBackup();
      return;
    }
    try {
      await flushRecovery();
    } catch (error) {
      console.warn("Recovery flush before export failed:", error);
    }
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json;charset=utf-8" });
    downloadBlob(blob, baseFilename() + ".inkterior");
    notifyDownload("Copy exported. The working document is unchanged.");
  }

  function askDirty(action) {
    if (dirtyResolver) return Promise.resolve("cancel");
    ui.dirtyMessage.textContent = action + " — save your unsaved changes first?";
    if (typeof ui.dirtyDialog.showModal === "function") ui.dirtyDialog.showModal();
    else ui.dirtyDialog.setAttribute("open", "");
    return new Promise(function (resolve) { dirtyResolver = resolve; });
  }

  function resolveDirty(choice) {
    if (!dirtyResolver) return;
    const resolve = dirtyResolver;
    dirtyResolver = null;
    if (typeof ui.dirtyDialog.close === "function") ui.dirtyDialog.close();
    else ui.dirtyDialog.removeAttribute("open");
    resolve(choice);
  }

  async function confirmNavigation(action) {
    if (!documentState.dirty) return true;
    const choice = await askDirty(action);
    if (choice === "cancel") return false;
    if (choice === "dont-save") {
      await clearRecoverySnapshot();
      return true;
    }
    if (choice === "save") {
      const saved = await saveDocument(false);
      return saved && !documentState.dirty;
    }
    return false;
  }

  async function handleCloseRequest(payload) {
    const requestID = payload && typeof payload === "object" ? payload.requestID : payload;
    if (!appReady || navigationLock || recoveryOffer) {
      if (recoveryOffer) showToast("Restore or discard the recovery snapshot before closing.");
      window.DraftlightDesktop.closeResponse(requestID, "cancel");
      return;
    }

    navigationLock = true;
    try {
      try {
        await flushRecovery();
      } catch (error) {
        console.warn("Recovery flush before close failed:", error);
      }
      if (!documentState.dirty) {
        window.DraftlightDesktop.closeResponse(requestID, "close");
        return;
      }

      const choice = await askDirty("Close window");
      if (choice === "cancel") {
        window.DraftlightDesktop.closeResponse(requestID, "cancel");
        return;
      }
      if (choice === "dont-save") {
        await clearRecoverySnapshot();
        documentState.dirty = false;
        window.DraftlightDesktop.closeResponse(requestID, "close");
        return;
      }

      const saved = await saveDocument(false);
      window.DraftlightDesktop.closeResponse(requestID, saved && !documentState.dirty ? "close" : "cancel");
      if (!saved) showToast("The window remains open because the document was not saved.", true);
    } catch (error) {
      console.error("Close request failed:", error);
      window.DraftlightDesktop.closeResponse(requestID, "cancel");
      showToast("Could not close safely: " + error.message, true);
    } finally {
      navigationLock = false;
    }
  }

  function shouldOfferRecovery(snapshot) {
    if (!snapshot || !snapshot.project) return false;
    const revision = Number(snapshot.revision) || 1;
    const savedRevision = Number(snapshot.lastSavedRevision) || 0;
    if (snapshot.dirty === false || revision <= savedRevision) return false;
    if (!snapshot.filePath || !snapshot.fileExists) return true;
    const timestamp = Date.parse(snapshot.timestamp);
    return !Number.isFinite(timestamp) || timestamp > Number(snapshot.fileMtimeMs || 0);
  }

  function showRecoveryOffer(snapshot) {
    recoveryOffer = snapshot;
    const when = new Date(snapshot.timestamp).toLocaleString();
    ui.recoveryMessage.textContent = "Recovered unsaved changes from " + when + " — Restore / Discard";
    if (typeof ui.recoveryDialog.showModal === "function") ui.recoveryDialog.showModal();
    else ui.recoveryDialog.setAttribute("open", "");
  }

  async function restoreRecovery() {
    const snapshot = recoveryOffer;
    if (!snapshot) return;
    try {
      const restored = Core.normalizeProject(snapshot.project);
      await window.DraftlightDesktop.setCurrentDocument(snapshot.filePath || null);
      recordHistory();
      state = restored;
      documentState.filePath = snapshot.filePath || null;
      documentState.fileName = snapshot.filePath ? snapshot.filePath.split(/[\\/]/).pop() : "";
      documentState.revision = Math.max(1, Number(snapshot.revision) || 1);
      documentState.lastSavedRevision = Number(snapshot.lastSavedRevision) || 0;
      documentState.dirty = true;
      recoveryOffer = null;
      if (typeof ui.recoveryDialog.close === "function") ui.recoveryDialog.close();
      else ui.recoveryDialog.removeAttribute("open");
      renderProject();
      await refreshRecents();
      await queueRecoveryWrite();
      focusBlock(state.blocks[0].id, "end");
      showToast("Recovered unsaved changes. Save to write them to the document file.");
    } catch (error) {
      showToast("Could not restore recovery: " + error.message, true);
    }
  }

  async function discardRecovery() {
    if (!recoveryOffer) return;
    try {
      await clearRecoverySnapshot();
      recoveryOffer = null;
      if (typeof ui.recoveryDialog.close === "function") ui.recoveryDialog.close();
      else ui.recoveryDialog.removeAttribute("open");
      updateSaveIndicator();
      showToast("Recovery snapshot discarded. The document file was not changed.");
    } catch (error) {
      showToast("Could not discard recovery: " + error.message, true);
    }
  }

  async function flushForExport() {
    if (!isDesktop) {
      saveLocal();
      return;
    }
    try {
      await flushRecovery();
    } catch (error) {
      showToast("Recovery could not be updated: " + error.message, true);
    }
  }

  function saveBackup() {
    saveLocal();
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json;charset=utf-8" });
    downloadBlob(blob, baseFilename() + ".inkterior");
    notifyDownload("Backup downloaded. Keep it with your script files.");
  }

  function newProject() {
    const message = hasScriptContent()
      ? "Start a new screenplay? The current script will be replaced in autosave. Download a backup first if you want to keep it."
      : "Start a new screenplay?";
    if (!window.confirm(message)) return;
    recordHistory();
    state = Core.createEmptyProject(makeID);
    renderProject();
    saveLocal();
    focusBlock(state.blocks[0].id, "end");
    ui.pageScroll.scrollTo({ top: 0, behavior: "smooth" });
    showToast("New screenplay ready.");
  }

  async function requestNew() {
    if (!isDesktop || navigationLock) return;
    navigationLock = true;
    try {
      if (!await confirmNavigation("Start a new screenplay")) return;
      await window.DraftlightDesktop.setCurrentDocument(null);
      await clearRecoverySnapshot();
      recordHistory();
      state = Core.createEmptyProject(makeID);
      setPathlessDocument(false);
      renderProject();
      focusBlock(state.blocks[0].id, "end");
      ui.pageScroll.scrollTo({ top: 0, behavior: "smooth" });
      showToast("New screenplay ready. Ctrl+S saves it as a file.");
    } catch (error) {
      showToast("Could not start a new document: " + error.message, true);
    } finally {
      navigationLock = false;
    }
  }

  function parseDesktopResult(result) {
    const fileName = result.fileName;
    const text = result.contents;
    const isFDX = /\.fdx$/i.test(fileName) || /^\s*<\?xml[\s\S]*?<FinalDraft/i.test(text) || /^\s*<FinalDraft/i.test(text);
    const isFountain = !isFDX && /\.(fountain|txt)$/i.test(fileName);
    const isNative = /\.(inkterior|draftlight)$/i.test(fileName);
    let imported;

    if (isFDX) imported = parseFDX(text, fileName);
    else if (isFountain) {
      imported = Core.parseFountain(text);
      if (!imported.title) imported.title = fileName.replace(/\.(fountain|txt)$/i, "");
      if (!imported.blocks.length) throw new Error("No screenplay elements found in that Fountain file.");
    } else {
      imported = JSON.parse(text);
      if (!imported || !Array.isArray(imported.blocks)) throw new Error("This file does not contain an Inkterior blocks array.");
    }

    return {
      project: Core.normalizeProject(imported),
      isNative,
      isFDX,
      isFountain
    };
  }

  async function openDesktopResult(result) {
    if (!result || result.canceled) return;
    const parsed = parseDesktopResult(result);
    if (!await confirmNavigation("Open " + result.fileName)) return;

    await window.DraftlightDesktop.setCurrentDocument(parsed.isNative ? result.path : null);
    await clearRecoverySnapshot();
    recordHistory();
    state = parsed.project;
    if (parsed.isNative) setCleanDocument(result.path);
    else setPathlessDocument(true);
    renderProject();
    await refreshRecents();
    if (!parsed.isNative) await queueRecoveryWrite();
    focusBlock(state.blocks[0].id, "end");
    ui.pageScroll.scrollTo({ top: 0, behavior: "smooth" });
    showToast("Opened " + result.fileName + (parsed.isFDX ? " — basic Final Draft formatting imported." : parsed.isFountain ? " — Fountain script imported." : "."));
  }

  async function requestOpen() {
    if (!isDesktop || navigationLock) return;
    navigationLock = true;
    try {
      const result = await window.DraftlightDesktop.openFile();
      await openDesktopResult(result);
    } catch (error) {
      console.error("Inkterior open error:", error);
      showToast("Could not open that file: " + error.message, true);
    } finally {
      navigationLock = false;
    }
  }

  async function requestOpenRecent(filePath) {
    if (!isDesktop || navigationLock) return;
    navigationLock = true;
    try {
      const result = await window.DraftlightDesktop.openRecent(filePath);
      await openDesktopResult(result);
    } catch (error) {
      showToast("Could not open recent file: " + error.message, true);
      await refreshRecents();
    } finally {
      navigationLock = false;
    }
  }

  function setupDesktopUI() {
    document.body.classList.add("desktop");
    byID("modePill").textContent = "DESKTOP";
    ui.saveBtnLabel.textContent = "Save";
    byID("saveBtn").title = "Save to the current file (Ctrl+S); Save As if there is no file";
    ui.saveAsBtn.hidden = false;
    ui.recentSection.hidden = false;
    ui.exportCopyBtn.hidden = false;
    ui.saveAsShortcutRow.hidden = false;
    ui.saveShortcutLabel.textContent = "Save to current file (Save As if pathless)";
    byID("storageNote").textContent = "Inkterior documents are .inkterior files (older .draftlight files open too) on your PC. Ctrl+S saves in place; Ctrl+Shift+S is Save As. Debounced app-data snapshots are crash recovery, not the document. Existing localStorage scripts migrate as unsaved, pathless documents without deleting the legacy value.";
  }

  async function migrateLegacyProject(raw, startup) {
    const parsed = JSON.parse(raw);
    state = Core.normalizeProject(parsed);
    setPathlessDocument(true);
    renderProject();
    renderRecents(startup.recents);

    try {
      const result = await queueRecoveryWrite({ preserveExisting: true });
      // Set the marker only after recovery is durable. Never remove the legacy key.
      window.localStorage.setItem(MIGRATION_KEY, "1");
      const conflict = result.conflictPath ? " An older recovery snapshot was preserved as " + result.conflictPath : "";
      showToast("Existing app-data script migrated as an unsaved document. Ctrl+S opens Save As." + conflict);
    } catch (error) {
      // Keep the document visible and the legacy value/marker untouched so the
      // next launch retries migration instead of losing the script.
      console.error("Legacy migration recovery failed:", error);
      showToast("Your existing script is loaded as unsaved, but recovery could not be written. Use Ctrl+S / Save As now. " + error.message, true);
    }
  }

  async function openStartupDocument(startup) {
    let openedFile = false;
    if (startup.lastFile && startup.lastFile.exists) {
      try {
        const imported = JSON.parse(startup.lastFile.contents);
        if (!imported || !Array.isArray(imported.blocks)) throw new Error("Invalid Inkterior project");
        await window.DraftlightDesktop.setCurrentDocument(startup.lastFile.path);
        state = Core.normalizeProject(imported);
        setCleanDocument(startup.lastFile.path);
        openedFile = true;
      } catch (error) {
        showToast("The last document could not be read; its file was not changed. " + error.message, true);
      }
    }

    if (!openedFile) {
      state = Core.createEmptyProject(makeID);
      if (!startup.lastFile || !startup.lastFile.exists) {
        await window.DraftlightDesktop.setCurrentDocument(null);
      }
      setPathlessDocument(false);
    }

    renderProject();
    renderRecents(startup.recents);
    if (shouldOfferRecovery(startup.recovery)) showRecoveryOffer(startup.recovery);
    else if (startup.recovery) await clearRecoverySnapshot();
  }

  // Small promise-based text prompt. window.prompt does not exist in
  // Electron, so snapshot names and character renames use this dialog.
  let inputResolver = null;
  function askInput(options) {
    return new Promise(function (resolve) {
      inputResolver = resolve;
      ui.inputDialogTitle.textContent = options.title;
      ui.inputDialogLabel.textContent = options.label;
      ui.inputDialogField.value = options.value || "";
      ui.inputDialogConfirm.textContent = options.confirmLabel || "OK";
      if (typeof ui.inputDialog.showModal === "function") ui.inputDialog.showModal();
      else ui.inputDialog.setAttribute("open", "");
      window.setTimeout(function () { ui.inputDialogField.focus(); ui.inputDialogField.select(); }, 30);
    });
  }

  function resolveInput(value) {
    if (typeof ui.inputDialog.close === "function") ui.inputDialog.close();
    else ui.inputDialog.removeAttribute("open");
    const resolve = inputResolver;
    inputResolver = null;
    if (resolve) resolve(value);
  }

  // ---- Revision mode ----
  // Starting a revision locks page numbers at current pagination (first
  // revision only) and tags every block edited while it is active.
  // Changed lines print in the revision color with a right-margin
  // asterisk; overflow spills onto A-pages instead of renumbering.
  function activeRevision() {
    return Core.revisionByID(state.revisions, state.activeRevisionId);
  }

  function tagRevision(block) {
    if (block && state.activeRevisionId) block.rev = state.activeRevisionId;
  }

  function revisionDateLabel() {
    return new Date().toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
  }

  function startRevision() {
    if (!Array.isArray(state.revisions)) state.revisions = [];
    if (!state.lockedPages) {
      state.lockedPages = Core.lockPages(state.blocks, { pageSize: state.pageSize });
    }
    const revision = Core.makeRevision(state.revisions, revisionDateLabel(), makeID());
    state.revisions.push(revision);
    state.activeRevisionId = revision.id;
    scheduleSave();
    renderRevisions();
    updateStats();
    showToast(revision.color + " revision started. Page numbers are locked; changed lines get an asterisk.");
  }

  function endRevision() {
    const revision = activeRevision();
    state.activeRevisionId = null;
    scheduleSave();
    renderRevisions();
    showToast((revision ? revision.color + " revision" : "Revision") + " ended. Marks and locked pages stay until you clear them.");
  }

  function unlockPages() {
    if (!window.confirm("Unlock page numbers? Pages will renumber freely again. Revision marks stay.")) return;
    state.lockedPages = null;
    scheduleSave();
    renderRevisions();
    updateStats();
    showToast("Page numbers unlocked.");
  }

  function clearRevisionMarks() {
    if (!window.confirm("Clear all revision marks and revision history? The script text does not change.")) return;
    state.blocks.forEach(function (block) { delete block.rev; });
    state.revisions = [];
    state.activeRevisionId = null;
    scheduleSave();
    renderBlocks();
    renderRevisions();
    showToast("Revision marks cleared. Back to a white draft.");
  }

  function renderRevisions() {
    if (!ui.revisionList) return;
    const revisions = Array.isArray(state.revisions) ? state.revisions : [];
    const active = activeRevision();
    if (ui.revisionCount) {
      ui.revisionCount.textContent = active
        ? active.color.toUpperCase()
        : revisions.length ? revisions[revisions.length - 1].color.toUpperCase() : "WHITE";
    }
    ui.revisionList.replaceChildren();
    if (!revisions.length) {
      const note = document.createElement("p");
      note.className = "empty-scene-note";
      note.textContent = "White draft. Start a revision to lock page numbers and asterisk changed lines, production-style.";
      ui.revisionList.appendChild(note);
    } else {
      revisions.slice().reverse().forEach(function (revision) {
        const row = document.createElement("div");
        row.className = "revision-item" + (active && revision.id === active.id ? " active" : "");
        row.style.setProperty("--rev-color", revision.hex);
        const chip = document.createElement("span");
        chip.className = "revision-chip";
        const name = document.createElement("span");
        name.className = "revision-name";
        name.textContent = revision.color + (active && revision.id === active.id ? " (active)" : "");
        const when = document.createElement("span");
        when.className = "revision-when";
        when.textContent = revision.date || "";
        row.append(chip, name, when);
        ui.revisionList.appendChild(row);
      });
      if (state.lockedPages) {
        const note = document.createElement("p");
        note.className = "empty-scene-note";
        note.textContent = "Page numbers locked (" + state.lockedPages.length + " pages). Overflow becomes A-pages.";
        ui.revisionList.appendChild(note);
      }
    }
    if (ui.revisionBtn) {
      ui.revisionBtn.textContent = active
        ? "End " + active.color + " revision"
        : "+ Start " + Core.revisionColorAt(revisions.length).name + " revision";
    }
    if (ui.lockPagesBtn) ui.lockPagesBtn.hidden = !state.lockedPages;
    if (ui.clearRevisionsBtn) ui.clearRevisionsBtn.hidden = !revisions.length;
  }

  function snapshotName() {
    const now = new Date();
    return "Snapshot — " + now.toLocaleDateString() + " " +
      now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  function takeSnapshot(name) {
    if (!Array.isArray(state.snapshots)) state.snapshots = [];
    state.snapshots.push({
      id: makeID(),
      name: name || snapshotName(),
      createdAt: new Date().toISOString(),
      title: state.title,
      author: state.author,
      basedOn: state.basedOn || "",
      contact: state.contact || "",
      draftDate: state.draftDate || "",
      pageSize: Core.normalizePageSize(state.pageSize),
      revisions: JSON.parse(JSON.stringify(state.revisions || [])),
      activeRevisionId: state.activeRevisionId || null,
      lockedPages: state.lockedPages ? JSON.parse(JSON.stringify(state.lockedPages)) : null,
      blocks: JSON.parse(JSON.stringify(state.blocks))
    });
    if (state.snapshots.length > 50) state.snapshots = state.snapshots.slice(-50);
    scheduleSave();
    renderSnapshots();
  }

  async function requestSnapshot() {
    const name = await askInput({
      title: "Take a snapshot",
      label: "Name this version of the script. Snapshots travel inside the .inkterior file.",
      value: snapshotName(),
      confirmLabel: "Save snapshot"
    });
    if (name == null) return;
    takeSnapshot(name.trim() || snapshotName());
    showToast("Snapshot saved.");
  }

  function restoreSnapshotByID(id) {
    const snapshot = (state.snapshots || []).find(function (entry) { return entry.id === id; });
    if (!snapshot) return;
    if (!window.confirm("Restore \u201C" + snapshot.name + "\u201D? Your current draft is snapshotted first, so nothing is lost.")) return;
    takeSnapshot("Before restoring \u201C" + snapshot.name + "\u201D");
    recordHistory();
    state.title = snapshot.title;
    state.author = snapshot.author;
    state.basedOn = snapshot.basedOn || "";
    state.contact = snapshot.contact || "";
    state.draftDate = snapshot.draftDate || "";
    state.pageSize = Core.normalizePageSize(snapshot.pageSize);
    state.revisions = Core.normalizeRevisions(snapshot.revisions);
    state.activeRevisionId = snapshot.activeRevisionId || null;
    state.lockedPages = Core.normalizeLockedPages(snapshot.lockedPages);
    state.blocks = JSON.parse(JSON.stringify(snapshot.blocks));
    renderProject();
    scheduleSave();
    focusBlock(state.blocks[0].id, "end");
    if (ui.pageScroll.scrollTo) ui.pageScroll.scrollTo({ top: 0, behavior: "smooth" });
    showToast("Restored \u201C" + snapshot.name + "\u201D.");
  }

  function deleteSnapshot(id) {
    const snapshot = (state.snapshots || []).find(function (entry) { return entry.id === id; });
    if (!snapshot) return;
    if (!window.confirm("Delete snapshot \u201C" + snapshot.name + "\u201D? This cannot be undone.")) return;
    state.snapshots = state.snapshots.filter(function (entry) { return entry.id !== id; });
    scheduleSave();
    renderSnapshots();
  }

  function renderSnapshots() {
    if (!ui.snapshotList) return;
    const snapshots = Array.isArray(state.snapshots) ? state.snapshots : [];
    if (ui.snapshotCount) ui.snapshotCount.textContent = String(snapshots.length);
    ui.snapshotList.replaceChildren();
    if (!snapshots.length) {
      const note = document.createElement("p");
      note.className = "empty-scene-note";
      note.textContent = "No snapshots yet. Save a version before a big rewrite.";
      ui.snapshotList.appendChild(note);
      return;
    }
    snapshots.slice().reverse().forEach(function (snapshot) {
      const row = document.createElement("div");
      row.className = "snapshot-item";
      const restore = document.createElement("button");
      restore.type = "button";
      restore.className = "snapshot-restore";
      restore.title = "Restore this snapshot";
      const name = document.createElement("span");
      name.className = "snapshot-name";
      name.textContent = snapshot.name;
      const when = document.createElement("span");
      when.className = "snapshot-when";
      const date = new Date(snapshot.createdAt);
      when.textContent = isNaN(date) ? "" : date.toLocaleDateString() + " · " +
        snapshot.blocks.length + (snapshot.blocks.length === 1 ? " block" : " blocks");
      restore.append(name, when);
      restore.addEventListener("click", function () { restoreSnapshotByID(snapshot.id); });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "snapshot-delete";
      remove.title = "Delete this snapshot";
      remove.setAttribute("aria-label", "Delete snapshot " + snapshot.name);
      remove.textContent = "\u00D7";
      remove.addEventListener("click", function () { deleteSnapshot(snapshot.id); });
      row.append(restore, remove);
      ui.snapshotList.appendChild(row);
    });
  }

  async function renameCharacterFlow(oldName) {
    const next = await askInput({
      title: "Rename character",
      label: "Rename " + oldName + " everywhere, including (V.O.) and (CONT'D) cues.",
      value: oldName,
      confirmLabel: "Rename"
    });
    if (next == null || !next.trim()) return;
    const result = Core.renameCharacter(state.blocks, oldName, next);
    if (!result.count) {
      showToast("No character cues matched " + oldName + ".", true);
      return;
    }
    recordHistory();
    state.blocks = result.blocks;
    renderBlocks();
    const current = getBlockElement(currentBlockID);
    if (current) { current.focus(); setCurrentBlock(current); }
    scheduleSave();
    updateStats();
    showToast("Renamed " + result.count + (result.count === 1 ? " cue" : " cues") + " to " + next.trim().toUpperCase() + ".");
  }

  // Command palette (Ctrl+K): every action, searchable.
  const paletteState = { commands: [], filtered: [], index: 0 };
  function paletteCommands() {
    const commands = [
      { label: "Export PDF", hint: "Title page + script", run: exportPDF },
      { label: "Export Final Draft (.fdx)", run: exportFDX },
      { label: "Export Fountain", run: exportFountain },
      { label: isDesktop ? "Save" : "Download backup", hint: "Ctrl+S", run: function () { if (isDesktop) saveDocument(false); else saveBackup(); } },
      { label: "New screenplay", run: function () { if (isDesktop) requestNew(); else newProject(); } },
      { label: "Open file…", run: function () { if (isDesktop) requestOpen(); else ui.fileInput.click(); } },
      { label: "Find and replace", hint: "Ctrl+F", run: openFindBar },
      { label: "Toggle dual dialogue on this character", hint: "Ctrl+D", run: toggleDual },
      { label: "Take a snapshot", run: requestSnapshot },
      { label: activeRevision() ? "End " + activeRevision().color + " revision" : "Start " + Core.revisionColorAt((state.revisions || []).length).name + " revision", run: function () { if (activeRevision()) endRevision(); else startRevision(); } },
      { label: "Unlock page numbers", run: unlockPages },
      { label: "Clear revision marks", run: clearRevisionMarks },
      { label: "Toggle typewriter scrolling", hint: settings.typewriter ? "On" : "Off", run: function () { settings.typewriter = !settings.typewriter; saveSettings(); applySettings(); showToast("Typewriter scrolling " + (settings.typewriter ? "on" : "off") + "."); } },
      { label: "Toggle focus mode", hint: settings.focus ? "On" : "Off", run: function () { settings.focus = !settings.focus; saveSettings(); applySettings(); showToast("Focus mode " + (settings.focus ? "on" : "off") + "."); } },
      { label: "Zoom in", hint: "Ctrl+=", run: function () { setZoom(settings.zoom + 0.1); } },
      { label: "Zoom out", hint: "Ctrl+-", run: function () { setZoom(settings.zoom - 0.1); } },
      { label: "Reset zoom", hint: "Ctrl+0", run: function () { setZoom(1); } },
      { label: "Theme: Dark", run: function () { settings.theme = "dark"; saveSettings(); applySettings(); } },
      { label: "Theme: Light", run: function () { settings.theme = "light"; saveSettings(); applySettings(); } },
      { label: "Theme: Sepia", run: function () { settings.theme = "sepia"; saveSettings(); applySettings(); } },
      { label: "Page size: US Letter", run: function () { state.pageSize = "letter"; if (ui.pageSizeSelect) ui.pageSizeSelect.value = "letter"; scheduleSave(); updateStats(); } },
      { label: "Page size: A4", run: function () { state.pageSize = "a4"; if (ui.pageSizeSelect) ui.pageSizeSelect.value = "a4"; scheduleSave(); updateStats(); } },
      { label: "Keyboard shortcuts", hint: "F1", run: openShortcuts }
    ];
    Core.ELEMENT_ORDER.forEach(function (type, index) {
      commands.push({
        label: "Insert " + Core.ELEMENTS[type].label + " after current block",
        hint: "Alt+" + (index + 1),
        run: function () {
          const current = getCurrentElement();
          insertBlockAfter(current ? current.dataset.id : state.blocks[state.blocks.length - 1].id, type);
        }
      });
    });
    Core.characterNames(state.blocks).forEach(function (name) {
      commands.push({ label: "Rename character: " + name, run: function () { renameCharacterFlow(name); } });
    });
    (state.snapshots || []).slice().reverse().forEach(function (snapshot) {
      commands.push({ label: "Restore snapshot: " + snapshot.name, run: function () { restoreSnapshotByID(snapshot.id); } });
    });
    return commands;
  }

  function renderPalette() {
    ui.paletteList.replaceChildren();
    paletteState.filtered.forEach(function (command, index) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "palette-item" + (index === paletteState.index ? " active" : "");
      const label = document.createElement("span");
      label.textContent = command.label;
      item.appendChild(label);
      if (command.hint) {
        const hint = document.createElement("span");
        hint.className = "palette-hint";
        hint.textContent = command.hint;
        item.appendChild(hint);
      }
      item.addEventListener("mousedown", function (event) {
        event.preventDefault();
        runPaletteCommand(index);
      });
      ui.paletteList.appendChild(item);
    });
    if (!paletteState.filtered.length) {
      const empty = document.createElement("p");
      empty.className = "palette-empty";
      empty.textContent = "No matching commands.";
      ui.paletteList.appendChild(empty);
    }
  }

  function filterPalette() {
    const query = ui.paletteInput.value.trim().toLowerCase();
    paletteState.filtered = paletteState.commands.filter(function (command) {
      return !query || command.label.toLowerCase().indexOf(query) >= 0;
    });
    paletteState.index = 0;
    renderPalette();
  }

  function openPalette() {
    paletteState.commands = paletteCommands();
    ui.paletteInput.value = "";
    ui.palette.hidden = false;
    filterPalette();
    window.setTimeout(function () { ui.paletteInput.focus(); }, 20);
  }

  function closePalette() {
    ui.palette.hidden = true;
    const current = getBlockElement(currentBlockID);
    if (current) current.focus();
  }

  function runPaletteCommand(index) {
    const command = paletteState.filtered[index];
    ui.palette.hidden = true;
    if (command) command.run();
  }

  function parseFDX(text, filename) {
    const xml = new DOMParser().parseFromString(text, "application/xml");
    if (xml.querySelector("parsererror") || !xml.documentElement || xml.documentElement.localName !== "FinalDraft") {
      throw new Error("This is not a valid Final Draft XML file.");
    }
    const content = Array.from(xml.documentElement.children).find(function (child) {
      return child.localName === "Content";
    });
    if (!content) throw new Error("The Final Draft file has no script content.");

    function paragraphText(paragraph) {
      return Array.from(paragraph.children).filter(function (child) {
        return child.localName === "Text";
      }).map(function (textNode) { return textNode.textContent; }).join("\n");
    }

    function paragraphBlock(paragraph) {
      return {
        id: makeID(),
        type: Core.fdxTypeToInternal(paragraph.getAttribute("Type")),
        text: paragraphText(paragraph)
      };
    }

    const blocks = [];
    Array.from(content.children).filter(function (child) {
      return child.localName === "Paragraph";
    }).forEach(function (paragraph) {
      if ((paragraph.getAttribute("Type") || "").toLowerCase() === "dual dialogue") {
        const columns = Array.from(paragraph.children).filter(function (child) {
          return child.localName === "DualDialogue";
        });
        columns.forEach(function (column, columnIndex) {
          Array.from(column.children).filter(function (child) {
            return child.localName === "Paragraph";
          }).forEach(function (inner) {
            const block = paragraphBlock(inner);
            if (columnIndex === 1 && block.type === "character") block.dual = true;
            blocks.push(block);
          });
        });
      } else {
        blocks.push(paragraphBlock(paragraph));
      }
    });

    const imported = {
      title: filename.replace(/\.fdx$/i, ""),
      author: "",
      basedOn: "",
      contact: "",
      draftDate: "",
      blocks: blocks
    };
    const titlePage = Array.from(xml.documentElement.children).find(function (child) {
      return child.localName === "TitlePage";
    });
    const titleContent = titlePage && Array.from(titlePage.children).find(function (child) {
      return child.localName === "Content";
    });
    if (titleContent) {
      const contactLines = [];
      Array.from(titleContent.children).filter(function (child) {
        return child.localName === "Paragraph";
      }).forEach(function (paragraph) {
        const type = (paragraph.getAttribute("Type") || "").toLowerCase();
        const text = paragraphText(paragraph).trim();
        if (!text) return;
        if (type === "title") imported.title = text;
        else if (type === "author") imported.author = text;
        else if (type === "source") imported.basedOn = text;
        else if (type === "contact") contactLines.push(text);
        else if (type === "draft date") imported.draftDate = text;
      });
      imported.contact = contactLines.join("\n");
    }
    return imported;
  }

  async function openSelectedFile() {
    const file = ui.fileInput.files && ui.fileInput.files[0];
    ui.fileInput.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const isFDX = /\.fdx$/i.test(file.name) || /^\s*<\?xml[\s\S]*?<FinalDraft/i.test(text) || /^\s*<FinalDraft/i.test(text);
      const isFountain = !isFDX && /\.(fountain|txt)$/i.test(file.name);
      let imported;
      if (isFDX) imported = parseFDX(text, file.name);
      else if (isFountain) {
        imported = Core.parseFountain(text);
        if (!imported.title) imported.title = file.name.replace(/\.(fountain|txt)$/i, "");
        if (!imported.blocks.length) throw new Error("No screenplay elements found in that Fountain file.");
      } else imported = JSON.parse(text);
      if (!isFDX && !isFountain && (!imported || !Array.isArray(imported.blocks))) {
        throw new Error("This backup does not contain an Inkterior blocks array.");
      }

      if (hasScriptContent() && !window.confirm("Open “" + file.name + "”? The current script will be replaced in autosave. Download a backup first if you want to keep it.")) return;
      recordHistory();
      state = Core.normalizeProject(imported);
      renderProject();
      saveLocal();
      focusBlock(state.blocks[0].id, "end");
      ui.pageScroll.scrollTo({ top: 0, behavior: "smooth" });
      showToast("Opened " + file.name + (isFDX ? " — basic Final Draft formatting imported." : isFountain ? " — Fountain script imported." : "."));
    } catch (error) {
      console.error("Inkterior import error:", error);
      showToast("Could not open that file: " + error.message, true);
    }
  }

  async function exportPDF() {
    await flushForExport();
    if (!hasScriptContent()) {
      showToast("Add some script text before exporting a PDF.", true);
      return;
    }
    if (!window.jspdf || typeof window.jspdf.jsPDF !== "function") {
      showToast("The local PDF engine could not be loaded. Rebuild or recopy the app folder.", true);
      return;
    }

    try {
      const JsPDF = window.jspdf.jsPDF;
      const pageSize = Core.normalizePageSize(state.pageSize);
      const geometry = Core.PAGE_SIZES[pageSize];
      const centerX = geometry.width / 2;
      const doc = new JsPDF({ orientation: "portrait", unit: "pt", format: pageSize === "a4" ? "a4" : "letter", compress: true });
      const pages = Core.layoutScript(state.blocks, { pageSize: pageSize, lockedPages: state.lockedPages });
      const latestRevision = (state.revisions && state.revisions.length)
        ? state.revisions[state.revisions.length - 1] : null;
      doc.setFont("courier", "normal");
      doc.setFontSize(12);

      // Title page: title centered about a third of the way down,
      // "Written by" and the author below it, based-on credit under
      // that, contact bottom-left and draft date bottom-right.
      // Unnumbered, and the first script page is page 1 (also
      // unnumbered, per convention).
      let titleY = geometry.height * 0.32;
      Core.wrapText(state.title.toUpperCase(), 60).forEach(function (line) {
        doc.text(line, centerX, titleY, { align: "center" });
        titleY += 12;
      });
      titleY += 24;
      doc.text("Written by", centerX, titleY, { align: "center" });
      if (state.author) {
        titleY += 24;
        Core.wrapText(state.author, 60).forEach(function (line) {
          doc.text(line, centerX, titleY, { align: "center" });
          titleY += 12;
        });
      }
      if (state.basedOn) {
        titleY += 24;
        Core.wrapText(state.basedOn, 60).forEach(function (line) {
          doc.text(line, centerX, titleY, { align: "center" });
          titleY += 12;
        });
      }
      const contactLines = String(state.contact || "").split("\n")
        .map(function (line) { return line.trim(); }).filter(Boolean);
      contactLines.forEach(function (line, index) {
        doc.text(line, 72, geometry.height - 72 - (contactLines.length - 1 - index) * 12);
      });
      if (state.draftDate) {
        doc.text(state.draftDate, geometry.width - 72, geometry.height - 72, { align: "right" });
      }
      if (latestRevision) {
        doc.text(
          latestRevision.color.toUpperCase() + " REVISION" + (latestRevision.date ? " — " + latestRevision.date : ""),
          geometry.width - 72, geometry.height - 88, { align: "right" }
        );
      }

      pages.forEach(function (lines) {
        doc.addPage(pageSize === "a4" ? "a4" : "letter", "portrait");
        lines.forEach(function (line, lineIndex) {
          if (!line) return;
          // A dual-dialogue row is an array of lines sharing one y.
          (Array.isArray(line) ? line : [line]).forEach(function (entry) {
            doc.setFont("courier", entry.bold ? "bold" : "normal");
            const rev = Core.revisionByID(state.revisions, entry.rev);
            if (rev) {
              const rgb = [1, 3, 5].map(function (i) { return parseInt(rev.hex.slice(i, i + 2), 16); });
              doc.setTextColor(rgb[0], rgb[1], rgb[2]);
            } else {
              doc.setTextColor(0, 0, 0);
            }
            doc.text(entry.text, entry.x, 72 + lineIndex * 12, { align: entry.align });
            if (rev) doc.text("*", geometry.width - 54, 72 + lineIndex * 12);
            doc.setTextColor(0, 0, 0);
          });
        });
      });

      pages.forEach(function (lines, pageIndex) {
        doc.setPage(pageIndex + 2);
        doc.setFont("courier", "normal");
        doc.setFontSize(12);
        const label = lines.label || String(pageIndex + 1);
        if (label !== "1") {
          doc.text(label + ".", geometry.width - 72, 36, { align: "right" });
        }
        if (latestRevision) {
          doc.text(
            latestRevision.color.toUpperCase() + " REVISION" + (latestRevision.date ? " — " + latestRevision.date : ""),
            108, 36
          );
        }
      });

      doc.setProperties({
        title: state.title,
        subject: "Screenplay",
        author: state.author,
        creator: "Inkterior Offline Screenwriting"
      });
      if (isDesktop && typeof window.DraftlightDesktop.exportFile === "function") {
        await window.DraftlightDesktop.exportFile(baseFilename() + ".pdf", doc.output("arraybuffer"));
      } else {
        doc.save(baseFilename() + ".pdf");
      }
      notifyDownload("PDF exported — title page plus " + pages.length + (pages.length === 1 ? " page" : " pages") + ".");
    } catch (error) {
      console.error("Inkterior PDF export error:", error);
      showToast("PDF export failed: " + error.message, true);
    }
  }

  async function exportFDX() {
    await flushForExport();
    if (!hasScriptContent()) {
      showToast("Add some script text before exporting Final Draft.", true);
      return;
    }
    try {
      const xml = Core.buildFDX(state);
      const blob = new Blob([xml], { type: "application/xml;charset=utf-8" });
      downloadBlob(blob, baseFilename() + ".fdx");
      notifyDownload("Final Draft .fdx exported.");
    } catch (error) {
      console.error("Inkterior FDX export error:", error);
      showToast("Final Draft export failed: " + error.message, true);
    }
  }

  async function exportFountain() {
    await flushForExport();
    if (!hasScriptContent()) {
      showToast("Add some script text before exporting Fountain.", true);
      return;
    }
    try {
      const blob = new Blob([Core.buildFountain(state)], { type: "text/plain;charset=utf-8" });
      downloadBlob(blob, baseFilename() + ".fountain");
      notifyDownload("Fountain file exported.");
    } catch (error) {
      console.error("Inkterior Fountain export error:", error);
      showToast("Fountain export failed: " + error.message, true);
    }
  }

  function openShortcuts() {
    if (typeof ui.shortcutsDialog.showModal === "function") ui.shortcutsDialog.showModal();
    else ui.shortcutsDialog.setAttribute("open", "");
  }

  function closeShortcuts() {
    if (typeof ui.shortcutsDialog.close === "function") ui.shortcutsDialog.close();
    else ui.shortcutsDialog.removeAttribute("open");
  }

  function bindEvents() {
    ui.editor.addEventListener("input", function (event) {
      if (!event.target.classList.contains("block")) return;
      noteTyping();
      updateBlockFromElement(event.target);
      maybeAutocomplete(event.target);
      refreshFindMatches(true);
      if (settings.typewriter) centerBlock(event.target);
    });
    ui.editor.addEventListener("focusin", function (event) {
      if (!event.target.classList.contains("block")) return;
      if (autocomplete.blockID && autocomplete.blockID !== event.target.dataset.id) closeAutocomplete();
      setCurrentBlock(event.target);
    });
    ui.editor.addEventListener("keydown", handleEditorKeydown);
    ui.editor.addEventListener("paste", handlePaste);
    ui.editor.addEventListener("click", function (event) {
      if (event.target === ui.editor && state.blocks.length) {
        focusBlock(state.blocks[state.blocks.length - 1].id, "end");
      }
    });

    ui.elementSelect.addEventListener("change", function () {
      const element = getCurrentElement();
      setBlockType(ui.elementSelect.value, element);
      if (element) element.focus();
    });

    Array.from(document.querySelectorAll("[data-insert]")).forEach(function (button) {
      button.addEventListener("click", function () {
        const current = getCurrentElement();
        const id = current ? current.dataset.id : state.blocks[state.blocks.length - 1].id;
        insertBlockAfter(id, button.dataset.insert);
      });
    });

    ui.titleInput.addEventListener("input", function () {
      state.title = ui.titleInput.value;
      updateDocumentTitle();
      scheduleSave();
    });
    ui.authorInput.addEventListener("input", function () {
      state.author = ui.authorInput.value;
      scheduleSave();
    });
    if (ui.basedOnInput) ui.basedOnInput.addEventListener("input", function () {
      state.basedOn = ui.basedOnInput.value;
      scheduleSave();
    });
    if (ui.contactInput) ui.contactInput.addEventListener("input", function () {
      state.contact = ui.contactInput.value;
      scheduleSave();
    });
    if (ui.draftDateInput) ui.draftDateInput.addEventListener("input", function () {
      state.draftDate = ui.draftDateInput.value;
      scheduleSave();
    });
    if (ui.pageSizeSelect) ui.pageSizeSelect.addEventListener("change", function () {
      state.pageSize = Core.normalizePageSize(ui.pageSizeSelect.value);
      scheduleSave();
      updateStats();
      showToast("Page size: " + Core.PAGE_SIZES[state.pageSize].label + ". Page count updated.");
    });
    if (ui.themeSelect) ui.themeSelect.addEventListener("change", function () {
      settings.theme = ui.themeSelect.value;
      saveSettings();
      applySettings();
    });
    if (ui.zoomInBtn) ui.zoomInBtn.addEventListener("click", function () { setZoom(settings.zoom + 0.1); });
    if (ui.zoomOutBtn) ui.zoomOutBtn.addEventListener("click", function () { setZoom(settings.zoom - 0.1); });
    if (ui.typewriterToggle) ui.typewriterToggle.addEventListener("change", function () {
      settings.typewriter = ui.typewriterToggle.checked;
      saveSettings();
      applySettings();
      if (settings.typewriter) centerBlock(getCurrentElement());
    });
    if (ui.focusToggle) ui.focusToggle.addEventListener("change", function () {
      settings.focus = ui.focusToggle.checked;
      saveSettings();
      applySettings();
    });
    if (ui.snapshotBtn) ui.snapshotBtn.addEventListener("click", requestSnapshot);
    if (ui.revisionBtn) ui.revisionBtn.addEventListener("click", function () { if (activeRevision()) endRevision(); else startRevision(); });
    if (ui.lockPagesBtn) ui.lockPagesBtn.addEventListener("click", unlockPages);
    if (ui.clearRevisionsBtn) ui.clearRevisionsBtn.addEventListener("click", clearRevisionMarks);
    if (ui.dualBtn) ui.dualBtn.addEventListener("click", toggleDual);
    if (ui.paletteInput) {
      ui.paletteInput.addEventListener("input", filterPalette);
      ui.paletteInput.addEventListener("keydown", function (event) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const delta = event.key === "ArrowDown" ? 1 : -1;
          if (paletteState.filtered.length) {
            paletteState.index = (paletteState.index + delta + paletteState.filtered.length) % paletteState.filtered.length;
            renderPalette();
          }
        } else if (event.key === "Enter") {
          event.preventDefault();
          runPaletteCommand(paletteState.index);
        } else if (event.key === "Escape") {
          event.preventDefault();
          closePalette();
        }
      });
      ui.palette.addEventListener("mousedown", function (event) {
        if (event.target === ui.palette) closePalette();
      });
    }
    if (ui.inputDialogConfirm) {
      ui.inputDialogConfirm.addEventListener("click", function () { resolveInput(ui.inputDialogField.value); });
      ui.inputDialogCancel.addEventListener("click", function () { resolveInput(null); });
      ui.inputDialogField.addEventListener("keydown", function (event) {
        if (event.key === "Enter") { event.preventDefault(); resolveInput(ui.inputDialogField.value); }
      });
      ui.inputDialog.addEventListener("cancel", function (event) {
        event.preventDefault();
        resolveInput(null);
      });
    }

    byID("undoBtn").addEventListener("click", undo);
    byID("redoBtn").addEventListener("click", redo);
    updateUndoButtons();
    byID("newBtn").addEventListener("click", function () {
      if (isDesktop) requestNew();
      else newProject();
    });
    byID("openBtn").addEventListener("click", function () {
      if (isDesktop) requestOpen();
      else ui.fileInput.click();
    });
    byID("saveBtn").addEventListener("click", function () {
      if (isDesktop) saveDocument(false);
      else saveBackup();
    });
    ui.saveAsBtn.addEventListener("click", function () { saveDocument(true); });
    ui.exportCopyBtn.addEventListener("click", exportCopy);
    ui.recoveryRestoreBtn.addEventListener("click", restoreRecovery);
    ui.recoveryDiscardBtn.addEventListener("click", discardRecovery);
    ui.dirtySaveBtn.addEventListener("click", function () { resolveDirty("save"); });
    ui.dirtyDontSaveBtn.addEventListener("click", function () { resolveDirty("dont-save"); });
    ui.dirtyCancelBtn.addEventListener("click", function () { resolveDirty("cancel"); });
    ui.recoveryDialog.addEventListener("cancel", function (event) { event.preventDefault(); });
    ui.dirtyDialog.addEventListener("cancel", function (event) {
      event.preventDefault();
      resolveDirty("cancel");
    });
    byID("pdfBtn").addEventListener("click", exportPDF);
    byID("fdxBtn").addEventListener("click", exportFDX);
    byID("fountainBtn").addEventListener("click", exportFountain);

    ui.findInput.addEventListener("input", function () { refreshFindMatches(false); });
    ui.findCase.addEventListener("change", function () { refreshFindMatches(false); });
    ui.findInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        refreshFindMatches(true);
        showFindMatch(finder.index + (event.shiftKey ? -1 : 1));
      } else if (event.key === "Escape") {
        event.preventDefault();
        closeFindBar();
      }
    });
    ui.replaceInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        replaceCurrent();
      } else if (event.key === "Escape") {
        event.preventDefault();
        closeFindBar();
      }
    });
    byID("findNextBtn").addEventListener("click", function () {
      refreshFindMatches(true);
      showFindMatch(finder.index + 1);
    });
    byID("findPrevBtn").addEventListener("click", function () {
      refreshFindMatches(true);
      showFindMatch(finder.index - 1);
    });
    byID("replaceBtn").addEventListener("click", replaceCurrent);
    byID("replaceAllBtn").addEventListener("click", replaceAll);
    byID("findCloseBtn").addEventListener("click", closeFindBar);
    ui.fileInput.addEventListener("change", openSelectedFile);
    byID("shortcutsBtn").addEventListener("click", openShortcuts);
    byID("helpBtn").addEventListener("click", openShortcuts);
    byID("closeDialogBtn").addEventListener("click", closeShortcuts);
    byID("doneDialogBtn").addEventListener("click", closeShortcuts);
    ui.shortcutsDialog.addEventListener("click", function (event) {
      if (event.target === ui.shortcutsDialog) closeShortcuts();
    });

    document.addEventListener("keydown", function (event) {
      const target = event.target;
      const inField = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT");
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (isDesktop) saveDocument(event.shiftKey);
        else saveBackup();
      }
      if ((event.ctrlKey || event.metaKey) && !inField && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      }
      if ((event.ctrlKey || event.metaKey) && !inField && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      }
      if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === "f" || event.key.toLowerCase() === "h")) {
        event.preventDefault();
        openFindBar();
        if (event.key.toLowerCase() === "h") ui.replaceInput.focus();
      }
      if (event.key === "Escape" && !ui.findBar.hidden && !inField) closeFindBar();
      if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === "k" || (event.shiftKey && event.key.toLowerCase() === "p"))) {
        event.preventDefault();
        if (ui.palette.hidden) openPalette(); else closePalette();
      }
      if ((event.ctrlKey || event.metaKey) && !inField && event.key.toLowerCase() === "d") {
        event.preventDefault();
        toggleDual();
      }
      if ((event.ctrlKey || event.metaKey) && (event.key === "=" || event.key === "+")) {
        event.preventDefault();
        setZoom(settings.zoom + 0.1);
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "-") {
        event.preventDefault();
        setZoom(settings.zoom - 0.1);
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "0") {
        event.preventDefault();
        setZoom(1);
      }
      if (event.key === "F1") {
        event.preventDefault();
        openShortcuts();
      }
    });

    if (isDesktop) {
      window.DraftlightDesktop.onCloseRequested(handleCloseRequest);
      window.DraftlightDesktop.onDownloadResult(function (result) {
        if (result.state === "completed") showToast(result.filename + " saved.");
        else if (result.state === "cancelled") showToast("Save canceled.");
        else showToast("Save failed: " + (result.error || result.state), true);
      });
    } else {
      window.addEventListener("beforeunload", saveLocal);
    }
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState !== "hidden") return;
      if (isDesktop) {
        flushRecovery().catch(function (error) {
          console.warn("Recovery flush on visibility change failed:", error);
        });
      } else saveLocal();
    });
  }

  async function init() {
    if (!Core) {
      showToast("Inkterior could not start because its local core script is missing.", true);
      return;
    }

    applySettings();

    if (!isDesktop) {
      state = loadInitialProject();
      bindEvents();
      renderProject();
      if (!storageAvailable) setSaveStatus("error", "Autosave unavailable — use Backup");
      else setSaveStatus("saved", localSaveMessage());
      appReady = true;
      window.setTimeout(function () { focusBlock(state.blocks[0].id, "end"); }, 80);
      return;
    }

    setupDesktopUI();
    state = Core.createEmptyProject(makeID);
    bindEvents();

    try {
      const legacyRaw = window.localStorage.getItem(STORAGE_KEY);

      const startup = await window.DraftlightDesktop.getStartupState();
      const migrationDone = window.localStorage.getItem(MIGRATION_KEY) || startup.legacyMigrationDone;
      if (startup.recoveryError) {
        showToast("A recovery snapshot could not be read and was preserved for inspection: " + startup.recoveryError, true);
      }

      if (legacyRaw && !migrationDone) {
        try {
          await migrateLegacyProject(legacyRaw, startup);
        } catch (error) {
          // Malformed legacy data is never deleted or overwritten. Start the
          // normal recovery/file path and retry migration on the next launch.
          console.error("Legacy project could not be parsed:", error);
          showToast("Existing localStorage data could not be parsed and was preserved. " + error.message, true);
          await openStartupDocument(startup);
        }
      } else {
        await openStartupDocument(startup);
        if (!legacyRaw && !migrationDone) window.localStorage.setItem(MIGRATION_KEY, "1");
      }
    } catch (error) {
      console.error("Inkterior desktop startup failed:", error);
      showToast("Startup could not complete safely. Existing app data was not deleted. " + error.message, true);
      if (!ui.editor.children.length) {
        state = loadInitialProject();
        setPathlessDocument(true);
        renderProject();
      }
    }

    appReady = true;
    updateSaveIndicator();
    window.setTimeout(function () {
      if (!recoveryOffer && state.blocks.length) focusBlock(state.blocks[0].id, "end");
    }, 80);
  }

  // Read-only hooks for automated verification and advanced local backups.
  window.DraftlightApp = Object.freeze({
    getProject: function () { return state ? JSON.parse(JSON.stringify(state)) : null; },
    getLayout: function () { return Core.layoutScript(state.blocks, { pageSize: state.pageSize, lockedPages: state.lockedPages }); },
    getRevisions: function () { return JSON.parse(JSON.stringify({ revisions: state.revisions || [], activeRevisionId: state.activeRevisionId || null, lockedPages: state.lockedPages || null })); },
    getSettings: function () { return JSON.parse(JSON.stringify(settings)); },
    getSaveState: function () {
      return {
        ready: appReady,
        filePath: documentState.filePath,
        fileName: documentState.fileName,
        dirty: documentState.dirty,
        revision: documentState.revision,
        lastSavedRevision: documentState.lastSavedRevision,
        recoveryOffer: Boolean(recoveryOffer),
        lastRecoveryAt: lastRecoveryAt,
        recents: JSON.parse(JSON.stringify(recents))
      };
    },
    isReady: function () { return appReady; }
  });

  init().catch(function (error) {
    console.error("Inkterior initialization failed:", error);
    showToast("Inkterior could not start safely: " + error.message, true);
  });
})();
