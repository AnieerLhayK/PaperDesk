const { backupLibrary } = require("./services/backup.cjs");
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
for (const d of [pdfDir, cwd, backups]) fs.mkdirSync(d, { recursive: true });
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
  async function askVersion(old,next){
    const {response}=await dialog.showMessageBox(win,{type:"question",buttons:["取消","建立新版本"],cancelId:0,defaultId:0,message:"原 PDF 内容已变化",detail:old.title+"（"+old.total+" 页） → "+next.title+"（"+next.total+" 页）。旧版记录将保留。外部文件被覆盖后可能无法打开旧原文。"});
    return response===1;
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
  const sync=require("./connectors/zotero/sync.cjs").createSync({zotero,linkStore,docs,prefs,save,sourceId:require("./connectors/zotero/index.cjs").computeSourceId});
  if(!test)win.webContents.once("did-finish-load",()=>sync.check().catch(error=>console.warn("Zotero",error.message)));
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
    backup: () => backupLibrary({ db, lib, pdfDir, backups }),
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
  });
  const isAllowedSender = (sender) => !!win && sender === win.webContents;
  registry.attach(ipcMain, "desk", { isAllowedSender });
  ipcMain.on("flushNotes", (e, a) => {
    try {
      if (!isAllowedSender(e.sender)) throw Error();
      library.annotate(a);
      e.returnValue = true;
    } catch {
      e.returnValue = false;
    }
  });

  win.loadFile(path.join(appRoot, "src/renderer/index.html"));
  tasks.pump();
}
function save(p, nextPrefs = prefs,extra) {
  const changes = Array.isArray(p) ? p : p ? [p] : [];
  db.save(changes, tasks.jobs, nextPrefs,extra);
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
