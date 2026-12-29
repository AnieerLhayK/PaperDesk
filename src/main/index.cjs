const { backupLibrary, createBackupManager } = require("./services/backup.cjs");
const { registerDeskHandlers } = require("./ipc/handlers.cjs");
const { createLibrary } = require("./services/library.cjs");
const { createTaskService } = require("./services/tasks.cjs");
const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const fs = require("fs"),
  path = require("path"),
  { openDatabase } = require("./storage/database.cjs");
const ai = require("./ai/ai.cjs"),
  papers = require("./services/papers.cjs");
const { resolveDataPaths } = require("./storage/paths.cjs");
const { createIpcRegistry } = require("./ipc/registry.cjs");
const { createConnectorLinks } = require("./storage/connector-links.cjs");
const { createConnectorRegistry } = require("./connectors/registry.cjs");
const { createZoteroConnector } = require("./connectors/zotero/index.cjs");
const { createOnlineConnector } = require("./connectors/online/index.cjs");
const { importPdfWithResult } = require("./services/import.cjs");

const appRoot = path.resolve(__dirname, "../..");
const defaultUserDataDir = app.getPath("userData");
const {
  root,
  lib,
  pdfDir,
  cache,
  aiCwd: cwd,
  backups,
  isTest: test,
} = resolveDataPaths({
  argv: process.argv,
  env: process.env,
  appRoot,
  defaultUserDataDir,
});
const restore = require("./services/restore.cjs");
let swap,
  restoring = false;
for (const d of [cwd, backups]) fs.mkdirSync(d, { recursive: true });
app.setPath("userData", cache);
app.setPath("sessionData", cache);
app.setPath("temp", cache);
app.setPath("crashDumps", cache);
process.env.TMP = process.env.TEMP = cache;
app.setAppUserModelId("Personal.PaperDesk");
let win, db, prefs, tasks;
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) {
      win.restore();
      win.show();
      win.focus();
    }
  });
  app
    .whenReady()
    .then(open)
    .catch((e) => {
      if (swap) {
        try {
          db?.close();
          restore.rollback(swap);
        } catch (failure) {
          e.message += " · 回滚受阻，已保留两个目录：" + failure.message;
        }
      }
      fs.writeFileSync(path.join(root, "error.log"), e.stack);
      dialog.showErrorBox("PaperDesk", e.message);
      app.quit();
    });
}
app.on("before-quit", () => {
  tasks?.shutdown();
});
app.on("window-all-closed", () => app.quit());
const reading = require("./services/reading.cjs");

const providers = require("./ai/providers.cjs").create(
  root,
  require("electron").safeStorage,
);
async function open() {
  swap = restore.activateRestore(root);
  fs.mkdirSync(pdfDir, { recursive: true });
  await providers.init();
  db = openDatabase(lib);
  const stored = db.load();
  const docs = stored.docs;
  prefs = stored.prefs || {
    cats: [...papers.base],
    paused: false,
    auto: true,
    theme: "light",
    consent: false,
  };
  const library = createLibrary({ docs, prefs, db, save, syncReading });
  const auth = ai.status(cwd);
  tasks = createTaskService({
    docs,
    prefs,
    jobs: stored.jobs || [],
    ai,
    providers,
    cwd,
    save,
    syncReading,
    cat: library.cat,
    folders: library.folders,
    annotate: library.annotate,
  });
  win = new BrowserWindow({
    title: "PaperDesk",
    width: 1450,
    height: 928,
    minWidth: 1000,
    minHeight: 660,
    backgroundColor: "#f9f9f6",
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(appRoot, "src/preload/index.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.session.setPermissionRequestHandler((wc, p, cb) => cb(false));
  win.webContents.session.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*"] },
    (_, cb) => cb({ cancel: true }),
  );
  win.once("ready-to-show", () => {
    if (!test) win.show();
  });
  win.on("close", () => {
    db?.checkpoint();
  });

  const registry = createIpcRegistry();
  const linkStore = createConnectorLinks(db);
  const connectors = createConnectorRegistry();
  async function askVersion(old, next) {
    const { response } = await dialog.showMessageBox(win, {
      type: "question",
      buttons: ["取消", "建立新版本"],
      cancelId: 0,
      defaultId: 0,
      message: "原 PDF 内容已变化",
      detail:
        old.title +
        "（" +
        old.total +
        " 页） → " +
        next.title +
        "（" +
        next.total +
        " 页）。旧版记录将保留。外部文件被覆盖后可能无法打开旧原文。",
    });
    return response === 1;
  }
  const zotero = createZoteroConnector({
    getDir: () => prefs.zoteroDir,
    setDir: (dir) => {
      prefs.zoteroDir = dir;
      save();
    },
    linkStore,
    docs,
    cat: library.cat,
    importPdf: (opts) =>
      importPdfWithResult({
        askVersion,
        ...opts,
        pdfDir,
        docs,
        readPaper: papers.read,
        folders: library.folders,
        rollback: tasks.rollbackImport,
        schedule: tasks.schedule,
        save,
        pump: tasks.pump,
      }),
  });
  connectors.register(zotero);
  const online = createOnlineConnector({
    stagingDir: path.join(cache, "online-staging"),
    linkStore,
    docs,
    cat: library.cat,
    importPdf: (opts) =>
      importPdfWithResult({
        askVersion,
        ...opts,
        pdfDir,
        docs,
        readPaper: papers.read,
        folders: library.folders,
        rollback: tasks.rollbackImport,
        schedule: tasks.schedule,
        save,
        pump: tasks.pump,
      }),
  });
  connectors.register(online);
  const sync = require("./connectors/zotero/sync.cjs").createSync({
    zotero,
    linkStore,
    docs,
    prefs,
    save,
    sourceId: require("./connectors/zotero/index.cjs").computeSourceId,
  });
  if (!test && !prefs.syncPaused)
    win.webContents.once("did-finish-load", () =>
      sync.check().catch((error) => console.warn("Zotero", error.message)),
    );
  const manager = createBackupManager({
    prefs,
    save,
    history: () => restore.history(backups),
    write: (mode, automatic) =>
      backupLibrary({ db, pdfDir, backups, mode, automatic }),
    blocked: () => restoring || win.isDestroyed(),
    notify: (message) => {
      if (!win.isDestroyed()) win.webContents.send("storageError", message);
    },
  });
  registerDeskHandlers(registry, {
    sync,
    askVersion,
    docs,
    library,
    tasks,
    dialog,
    win,
    lib,
    shell,
    backup: manager.run,
    backupOps: async ({ op, id, mode, token, days, limit }) => {
      const ctx = { root, lib, docs, pdfDir, backups, prefs };
      if (op === "history")
        return {
          items: restore.history(backups),
          backups,
          plan: prefs.backupPlan,
          warning: manager.warning,
        };
      if (op === "schedule") {
        manager.configure({ days, limit });
        await manager.tick();
        return;
      }
      if (op === "estimate")
        return require("./services/backup.cjs").estimate({ ...ctx, mode });
      if (op === "preview") return restore.prepareRestore({ ...ctx, id });
      if (op !== "restore") throw Error("无效的备份操作");
      if (
        manager.busy ||
        sync.busy ||
        registry.busy() ||
        tasks.snapshot().searching ||
        tasks.snapshot().jobs.some((j) => j.active)
      )
        throw Error("请等待同步、导入或 AI 任务结束后再恢复");
      restoring = true;
      try {
        const preview = await restore.prepareRestore({ ...ctx, id });
        if (preview.token !== token)
          throw Error("备份或来源已变化，请重新预览");
        const confirm = await dialog.showMessageBox(win, {
          type: "warning",
          buttons: ["取消", "恢复并重启"],
          cancelId: 0,
          defaultId: 0,
          message: "确认恢复整个文献库？",
          detail:
            id +
            " · " +
            preview.count +
            " 篇，" +
            preview.missing.length +
            " 篇待重新定位。当前库将完整保留，恢复后暂停任务和同步。",
        });
        if (confirm.response !== 1) {
          restoring = false;
          return false;
        }
        await restore.prepareRestore({ ...ctx, id, stage: true, token });
        tasks.shutdown();
        db.close();
        if (!test) app.relaunch();
        app.exit(0);
      } catch (err) {
        restoring = false;
        throw err;
      }
    },
    pdfDir,
    syncReading,
    save,
    readPaper: papers.read,
    providers,
    prefs,
    auth,
    refreshAuth: () => ai.status(cwd),
    connectors,
    zotero,
    online,
  });
  const isAllowedSender = (sender) => !!win && sender === win.webContents;
  registry.attach(ipcMain, "desk", {
    isAllowedSender,
    locked: () => restoring,
  });
  ipcMain.on("flushNotes", (e, a) => {
    try {
      if (restoring || !isAllowedSender(e.sender)) throw Error();
      library.annotate(a);
      e.returnValue = true;
    } catch {
      e.returnValue = false;
    }
  });

  await win.loadFile(path.join(appRoot, "src/renderer/index.html"));
  restore.finishRestore(swap);
  swap = undefined;
  const timer = setInterval(manager.tick, 300000);
  timer.unref();
  app.once("before-quit", () => clearInterval(timer));
  void manager.tick();
  tasks.pump();
}
function save(p, nextPrefs = prefs, extra) {
  const changes = Array.isArray(p) ? p : p ? [p] : [];
  db.save(changes, tasks.jobs, nextPrefs, extra);
  if (win && !win.isDestroyed()) win.webContents.send("change", p?.id || "");
}
function syncReading(p, part) {
  try {
    reading.mirror(lib, p, part);
    return true;
  } catch {
    if (win && !win.isDestroyed())
      win.webContents.send(
        "storageError",
        "已存入数据库，阅读资料副本写入失败，请检查磁盘空间或文件占用。",
      );
    return false;
  }
}
