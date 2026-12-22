// Tauri bridge: exposes the same window.DraftlightDesktop API the
// Electron preload provided, backed by Rust commands. No-ops outside
// Tauri (browser / standalone HTML / Electron), where the API is either
// absent or already provided.
(function () {
  "use strict";
  if (!window.__TAURI__ || window.DraftlightDesktop) return;
  var invoke = window.__TAURI__.core.invoke;
  var listen = window.__TAURI__.event.listen;

  function subscribe(eventName, callback) {
    var unlistenPromise = listen(eventName, function (event) {
      callback(event.payload);
    });
    return function () {
      unlistenPromise.then(function (unlisten) { unlisten(); });
    };
  }

  function bytesToBase64(bytes) {
    var binary = "";
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  window.DraftlightDesktop = Object.freeze({
    isDesktop: true,
    platform: "win32",
    getStartupState: function () { return invoke("get_startup_state"); },
    openFile: function () { return invoke("open_file"); },
    openRecent: function (filePath) { return invoke("open_recent", { filePath: filePath }); },
    setCurrentDocument: function (filePath) { return invoke("set_current_document", { filePath: filePath }); },
    saveDocument: function (contents, options) {
      return invoke("save_document", { contents: contents, options: options || null });
    },
    listRecent: function () { return invoke("list_recent"); },
    writeRecovery: function (snapshot, options) {
      return invoke("write_recovery", { snapshot: snapshot, options: options || null });
    },
    clearRecovery: function () { return invoke("clear_recovery"); },
    closeResponse: function (requestID, decision) {
      invoke("close_response", { requestId: requestID, decision: decision });
    },
    onCloseRequested: function (callback) { return subscribe("draftlight-close-requested", callback); },
    onDownloadResult: function (callback) { return subscribe("draftlight-download-result", callback); },
    // Export path used instead of blob downloads under Tauri: the Rust
    // side shows the native Save dialog and reports via the
    // draftlight-download-result event, matching Electron behavior.
    exportFile: function (filename, arrayBuffer) {
      return invoke("export_file", {
        filename: filename,
        contentsBase64: bytesToBase64(new Uint8Array(arrayBuffer))
      });
    }
  });
})();
