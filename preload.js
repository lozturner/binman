const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("binmanAPI", {
  // KWS events
  onReady:       (cb) => ipcRenderer.on("kws-ready",    (_, d) => cb(d)),
  onKwsError:    (cb) => ipcRenderer.on("kws-error",    (_, d) => cb(d)),
  onWake:        (cb) => ipcRenderer.on("wake",         (_, d) => cb(d)),
  onAudioLevel:  (cb) => ipcRenderer.on("audio-level",  (_, d) => cb(d)),

  // Session events
  onEntryAdded:  (cb) => ipcRenderer.on("entry-added",  (_, d) => cb(d)),
  onSessionDone: (cb) => ipcRenderer.on("session-done", (_, d) => cb(d)),
  onStatus:      (cb) => ipcRenderer.on("status",       (_, d) => cb(d)),

  // Actions
  endSession:    ()    => ipcRenderer.invoke("end-session"),
  clearSession:  ()    => ipcRenderer.invoke("clear-session"),
  getEntries:    ()    => ipcRenderer.invoke("get-entries"),
  copyJson:      ()    => ipcRenderer.invoke("copy-json"),
});
