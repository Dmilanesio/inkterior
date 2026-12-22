const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  const listener = function (_event, payload) { callback(payload); };
  ipcRenderer.on(channel, listener);
  return function () {
    ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld("DraftlightDesktop", Object.freeze({
  isDesktop: true,
  platform: "win32",
  getStartupState: () => ipcRenderer.invoke("draftlight:get-startup-state"),
  openFile: () => ipcRenderer.invoke("draftlight:open-file"),
  openRecent: filePath => ipcRenderer.invoke("draftlight:open-recent", filePath),
  setCurrentDocument: filePath => ipcRenderer.invoke("draftlight:set-current-document", filePath),
  saveDocument: (contents, options) => ipcRenderer.invoke("draftlight:save-document", contents, options),
  listRecent: () => ipcRenderer.invoke("draftlight:list-recent"),
  writeRecovery: (snapshot, options) => ipcRenderer.invoke("draftlight:write-recovery", snapshot, options),
  clearRecovery: () => ipcRenderer.invoke("draftlight:clear-recovery"),
  closeResponse: (requestID, decision) => ipcRenderer.send("draftlight:close-response", { requestID, decision }),
  onCloseRequested: callback => subscribe("draftlight-close-requested", callback),
  onDownloadResult: callback => subscribe("draftlight-download-result", callback)
}));
