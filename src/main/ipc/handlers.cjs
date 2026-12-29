const fs = require("node:fs"),
  path = require("node:path");
const { importPdfFile } = require("../services/import.cjs");
const reading = require("../services/reading.cjs");
function paths(entries) {
  let out = [];
  for (const f of entries) {
    const s = fs.lstatSync(f);
    if (s.isSymbolicLink()) continue;
    if (s.isDirectory())
      out.push(...paths(fs.readdirSync(f).map((k) => path.join(f, k))));
    else if (/\.pdf$/i.test(f) && s.isFile()) out.push(f);
  }
  return out;
}

function libraryHandlers({
  docs,
  library,
  tasks,
  dialog,
  win,
  lib,
  shell,
  pdfDir,
  backup: runBackup,
  backupOps,
}) {
  let checking;
  return {
    async info(a) {
      const p = docs[a.id];
      return p;
    },
    async paperTags(a) {
      return library.paperTags(a);
    },
    async edit(a) {
      return library.edit(a, tasks);
    },
    async folder(a) {
      return library.folder(a);
    },
    async reveal() {
      return shell.openPath(lib);
    },
    async fileHealth() {
      checking ??= require("../services/sources.cjs")
        .checkFiles(docs, pdfDir)
        .finally(() => {
          checking = undefined;
        });
      return checking;
    },
    async backups(a) {
      return backupOps(a);
    },
    async backup(a = {}) {
      return runBackup(a.mode);
    },
    async bib() {
      const file = await dialog.showSaveDialog(win, {
        defaultPath: path.join(lib, "papers.bib"),
      });
      if (!file.canceled) fs.writeFileSync(file.filePath, library.bib());
    },
  };
}

const { resolvePdf } = require("../services/sources.cjs");
function readingHandlers({
  docs,
  library,
  lib,
  pdfDir,
  shell,
  syncReading,
  dialog,
  win,
  save,
}) {
  return {
    async versions({ id }) {
      const paper = docs[id];
      if (!paper || paper.id !== id) throw Error("未找到论文");
      const group = paper.versionGroup || id;
      const versions = [];
      for (const row of Object.values(docs)) {
        if (row.trash || (row.versionGroup || row.id) !== group) continue;
        let available = true;
        try {
          await resolvePdf(row, pdfDir);
        } catch {
          available = false;
        }
        versions.push({
          id: row.id,
          title: row.title,
          total: row.total,
          versionNumber: row.versionNumber,
          available,
        });
      }
      return versions.sort(
        (x, y) => (y.versionNumber || 1) - (x.versionNumber || 1),
      );
    },
    async locatePdf({ id }) {
      const p = docs[id];
      if (!p || p.id !== id) throw Error("未找到论文");
      const choice = await dialog.showOpenDialog(win, {
        properties: ["openFile"],
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (choice.canceled) return false;
      const { readSource, inside } = require("../services/sources.cjs");
      const src = await readSource(choice.filePaths[0]);
      if (src.id !== id || inside(lib, src.file))
        throw Error("请选择内容一致的外部 PDF");
      const sources = [...new Set([src.file, ...(p.sources || [])])];
      const next = { ...p, sources, missing: false };
      if (
        p.owned !== false &&
        !fs.lstatSync(
          require("../services/sources.cjs").ownedPath(pdfDir, id),
          { throwIfNoEntry: false },
        )
      )
        next.owned = false;
      save(next);
      Object.assign(p, next);
      syncReading(p);
      return true;
    },
    async figures({ id }) {
      if (!Object.hasOwn(docs, id) || !/^[a-f0-9]{64}$/.test(id))
        throw Error("未找到论文");
      return require("../services/figures.cjs").cached(
        id,
        (await resolvePdf(docs[id], pdfDir)).file,
      );
    },
    async copyFigure({ data }) {
      if (
        typeof data !== "string" ||
        data.length > 32000000 ||
        !data.startsWith("data:image/png;base64,iVBOR")
      )
        throw Error("无法复制此图片");
      const { clipboard, nativeImage } = require("electron");
      const image = nativeImage.createFromDataURL(data);
      if (image.isEmpty()) throw Error("无法复制此图片");
      clipboard.writeImage(image);
    },
    async pdf(a) {
      const p = docs[a.id];
      if (p) return (await resolvePdf(p, pdfDir)).data;
    },
    async highlight(a) {
      const p = docs[a.id];
      return library.changeMark(p, a);
    },
    async annotations(a) {
      return library.annotate(a);
    },
    async readingFiles(a) {
      const p = docs[a.id];
      const folder = reading.directory(lib, p);
      fs.mkdirSync(folder, { recursive: true });
      if (!syncReading(p)) throw Error("无法写入阅读资料");
      const err = await shell.openPath(folder);
      if (err) throw Error(err);
      return;
    },
  };
}

function importHandlers({
  askVersion,
  docs,
  library,
  tasks,
  save,
  pdfDir,
  dialog,
  win,
  readPaper,
}) {
  const permitted = new Set();
  return {
    async choose(a) {
      const sel = await dialog.showOpenDialog(win, {
        properties: [
          a.folder ? "openDirectory" : "openFile",
          "multiSelections",
        ],
        filters: [{ name: "PDF 论文", extensions: ["pdf"] }],
      });
      const files = paths(sel.filePaths);
      files.forEach((f) => permitted.add(f));
      return files;
    },
    async drop(a) {
      const files = paths(a.files);
      files.forEach((f) => permitted.add(f));
      return files;
    },
    async import(a) {
      if (!permitted.has(a.file)) throw Error("请重新选择文件");
      return importPdfFile({
        askVersion,
        copy: a.copy === true,
        file: a.file,
        pdfDir,
        docs,
        readPaper,
        folders: library.folders,
        rollback: tasks.rollbackImport,
        schedule: tasks.schedule,
        save,
        pump: tasks.pump,
        read: a.read,
        local: a.local,
      });
    },
  };
}

function modelHandlers({ providers, prefs, tasks, save }, session) {
  return {
    async models(a = {}) {
      if (a.refresh) session.refresh();
      return {
        ...providers.catalog(),
        selection: prefs.chatSelection,
        auth: session.auth,
      };
    },
    async discoverModels(a) {
      return providers.discover(a);
    },
    async configureApi(a) {
      if (tasks.usesProvider(a.provider))
        throw Error("请先等待该服务完成当前提问或取消任务");
      const catalog = await providers.configure(a);
      const route = tasks.currentRoute();
      if (route) tasks.reportModelChange(null, route);
      else save();
      return catalog;
    },
    async pickModel(a) {
      const { provider, model, effort } = a;
      const previous = tasks.currentRoute();
      const route = providers.resolve({ provider, model, effort });
      prefs.chatSelection = { provider, model, effort };
      tasks.reportModelChange(previous, route);
      return prefs.chatSelection;
    },
  };
}

function taskHandlers({ tasks }) {
  return {
    async priorityPage(a) {
      return tasks.priorityPage(a);
    },
    async stopFind() {
      return tasks.stopFind();
    },
    async findPaper(a) {
      return tasks.findPaper(a);
    },
    async start(a) {
      return tasks.start(a);
    },
    async task(a) {
      return tasks.task(a);
    },
  };
}

function sessionHandlers({ library, prefs, lib, tasks, save }, session) {
  function snapshot(q) {
    return {
      list: library.list(q),
      prefs,
      auth: session.auth,
      lib,
      ...tasks.snapshot(),
    };
  }
  return {
    async state(a) {
      return snapshot(a.q);
    },
    async prefs(a) {
      for (const k of ["theme", "auto", "paused", "consent"])
        if (k in a) prefs[k] = a[k];
      if (a.paused) tasks.preempt();

      save();
      tasks.pump();
    },
    async auth() {
      session.refresh();
      save();
      return session.auth;
    },
  };
}
function connectorHandlers({
  sync,
  connectors,
  zotero,
  online,
  dialog,
  win,
  prefs,
  save,
}) {
  return {
    "connectors.list": async () => connectors.list(),
    "online.resolve": async (a = {}) => online.resolve(a.input),
    "online.import": async (a = {}) => online.importResolved(a),
    "zotero.sync": async (a) => sync.check(a),
    "zotero.status": async () => zotero.status(),
    "zotero.chooseDir": async () => {
      const sel = await dialog.showOpenDialog(win, {
        properties: ["openDirectory"],
      });
      if (sel.canceled || !sel.filePaths.length) {
        return { canceled: true, status: zotero.status() };
      }
      prefs.zoteroDir = sel.filePaths[0];
      save();
      return { canceled: false, status: zotero.status() };
    },
    "zotero.preview": async (a = {}) => {
      const report = a.refresh ? await sync.check() : sync?.report;
      if (a.refresh && prefs.syncPaused) {
        prefs.syncPaused = false;
        save();
      }
      const preview = zotero.preview();
      if (report?.sourceId === preview.sourceId) preview.report = report;
      preview.rules = prefs.zoteroScopes?.[preview.sourceId] || {
        include: [],
        exclude: [],
      };
      return preview;
    },
    "zotero.import": async (a) => zotero.importSelected(a),
  };
}

function registerDeskHandlers(registry, context) {
  const session = {
    auth: context.auth,
    refresh() {
      this.auth = context.refreshAuth();
    },
  };
  registry.registerMany({
    paperFiles: require("../services/file-actions.cjs").fileActions(context),
  });
  registry.registerMany(libraryHandlers(context));
  registry.registerMany(readingHandlers(context));
  registry.registerMany(importHandlers(context));
  registry.registerMany(modelHandlers(context, session));
  registry.registerMany(taskHandlers(context));
  registry.registerMany(sessionHandlers(context, session));
  registry.registerMany(connectorHandlers(context));
}
module.exports = { registerDeskHandlers };
