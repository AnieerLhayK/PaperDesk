const { contextBridge, ipcRenderer, webUtils } = require("electron");
contextBridge.exposeInMainWorld("desk", {
  call: (op, a) => ipcRenderer.invoke("desk", op, a),
  drop: (files) =>
    ipcRenderer.invoke("desk", "drop", {
      files: files.map((f) => webUtils.getPathForFile(f)).filter(Boolean),
    }),
  flushNotes: (data) => ipcRenderer.sendSync("flushNotes", data),
  onStorageError: (fn) =>
    ipcRenderer.on("storageError", (_, message) => fn(message)),
  onQuota: (fn) => ipcRenderer.on("quota", (_, id) => fn(id)),
  update: (fn) => ipcRenderer.on("change", (_, id) => fn(id)),
});
