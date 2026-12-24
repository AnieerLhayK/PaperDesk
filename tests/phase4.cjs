const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const { PDFDocument } = require("pdf-lib");
const { openDatabase } = require("../src/main/storage/database.cjs");
const { importPdfWithResult } = require("../src/main/services/import.cjs");
const { resolvePdf } = require("../src/main/services/sources.cjs");
const papers = require("../src/main/services/papers.cjs");
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(__dirname, "version-")),
    lib = path.join(root, "Library"),
    pdfDir = path.join(lib, "originals"),
    file = path.join(root, "one.pdf");
  fs.mkdirSync(pdfDir, { recursive: true });
  const db = openDatabase(lib),
    docs = {};
  t.after(() => {
    try {
      db.close();
    } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  });
  async function pdf(name) {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText(name);
    pdf.setTitle(name);
    fs.writeFileSync(file, await pdf.save());
  }
  await pdf("Original");
  const save = (p) => db.save([p].flat(), [], { cats: [] });
  const add = (opts = {}) =>
    importPdfWithResult({
      file,
      pdfDir,
      docs,
      readPaper: papers.read,
      folders() {},
      save,
      pump() {},
      local: true,
      ...opts,
    });
  return { root, lib, pdfDir, db, docs, file, pdf, save, add };
}
test("reference survives restart and falls back to a matching explicitly imported file", async (t) => {
  const { db, add, pdfDir, file } = await fixture(t);
  const { paper } = await add();
  const alt = file + ".pdf";
  fs.copyFileSync(file, alt);
  assert.equal((await add({ file: alt })).status, "重复");
  fs.unlinkSync(file);
  assert.deepEqual(fs.readdirSync(pdfDir), []);
  assert.equal((await resolvePdf(db.load().docs[paper.id], pdfDir)).file, alt);
});
test("replacement requires confirmation and never transfers old notes", async (t) => {
  const { db, add, pdf, save } = await fixture(t);
  const { paper } = await add();
  paper.category = "A";
  paper.tags = ["manual"];
  paper.notes = "keep";
  save(paper);
  await pdf("Second");
  const prompt = await add();
  assert.equal(prompt.status, "待确认版本");
  assert.equal(Object.keys(db.load().docs).length, 1);
  const next = (await add({ confirmVersion: prompt.token })).paper;
  assert.equal(next.previousId, paper.id);
  assert.equal(next.category, "A");
  assert.deepEqual(next.tags, ["manual"]);
  assert.notEqual(next.notes, "keep");
  assert.equal(db.load().docs[paper.id].notes, "keep");
});

test("Zotero sync only changes untouched fields and respects nested exclusions", () => {
  const {
    mergeFields,
    covered,
  } = require("../src/main/connectors/zotero/sync.cjs");
  const r = mergeFields(
    { year: "2024", title: "mine", category: "manual" },
    { year: "2024", title: "old" },
    { year: "2026", title: "new" },
  );
  assert.deepEqual(r.changes, { year: "2026" });
  assert.deepEqual(r.conflicts, ["title"]);
  const rules = { include: ["1:A"], exclude: ["1:B"] };
  assert.ok(
    covered(
      { libraryId: "1", collections: [{ ancestors: ["A", "C"] }] },
      rules,
    ),
  );
  assert.ok(
    !covered(
      { libraryId: "1", collections: [{ ancestors: ["A", "B", "D"] }] },
      rules,
    ),
  );
});

async function menu(t, copy = false) {
  const f = await fixture(t);
  const { paper } = await f.add({ copy });
  const registry = require("../src/main/ipc/registry.cjs").createIpcRegistry();
  const library = require("../src/main/services/library.cjs").createLibrary({
    ...f,
    prefs: { cats: [] },
    syncReading() {},
  });
  const { registerDeskHandlers } = require("../src/main/ipc/handlers.cjs");
  registerDeskHandlers(registry, {
    ...f,
    library,
    tasks: { jobs: [] },
    dialog: { showMessageBox: async () => ({ response: 1 }) },
    shell: {
      trashItem: async () => {
        throw Error("回收站不可用");
      },
    },
    syncReading() {},
  });
  return {
    ...f,
    paper,
    run: (opts) =>
      registry.dispatch("paperFiles", { ids: [paper.id], ...opts }),
  };
}
test("right-click refuses external file deletion and failed recycling preserves owned PDF", async (t) => {
  const f = await menu(t);
  await assert.rejects(f.run({ op: "recycle" }), /外部/);
  assert.ok(fs.existsSync(f.file));
  const g = await menu(t, true);
  await assert.rejects(g.run({ op: "recycle" }), /回收站不可用/);
  assert.ok(fs.existsSync(path.join(g.pdfDir, g.paper.id + ".pdf")));
});

test("selected paper exports citations and selective cleanup leaves notes intact", async (t) => {
  const f = await menu(t);
  Object.assign(f.paper, {
    author: "Ada Lovelace",
    title: "An example",
    year: "2025",
    venue: "Science",
    notes: "keep",
    summary: "erase",
  });
  f.save(f.paper);
  assert.equal(
    await f.run({ op: "format", format: "apa" }),
    "Lovelace, A. (2025). An example. Science.",
  );
  assert.match(await f.run({ op: "format", format: "ieee" }), /A. Lovelace/);
  assert.match(await f.run({ op: "format", format: "gb" }), /LOVELACE A/);
  assert.match(await f.run({ op: "format", format: "bib" }), /An example/);
  await f.run({ op: "clear", fields: ["summary"] });
  assert.equal(f.paper.notes, "keep");
  assert.equal(f.paper.summary, "");
});

test("standard, light and full snapshots publish only the expected PDF originals", async (t) => {
  const f = await fixture(t);
  const { backupLibrary } = require("../src/main/services/backup.cjs");
  const ref = (await f.add()).paper;
  const copy = path.join(f.root, "copy.pdf");
  const original = fs.readFileSync(f.file);
  await f.pdf("Owned");
  fs.renameSync(f.file, copy);
  const owned = (await f.add({ file: copy, copy: true })).paper;
  fs.writeFileSync(f.file, original);
  const backups = path.join(f.root, "Backups");
  fs.mkdirSync(backups);
  for (const [mode, expected] of [
    ["standard", [owned.id]],
    ["light", []],
    ["full", [owned.id, ref.id]],
  ]) {
    const dest = await backupLibrary({ ...f, backups, mode });
    assert.deepEqual(
      fs.readdirSync(path.join(dest, "originals")).sort(),
      expected.map((id) => id + ".pdf").sort(),
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dest, "manifest.json"))).mode,
      mode,
    );
  }
});

test("restore verifies backup, warns on missing references and retains prior library", async (t) => {
  const f = await fixture(t),
    { backupLibrary } = require("../src/main/services/backup.cjs");
  const {
    prepareRestore,
    activateRestore,
    finishRestore,
  } = require("../src/main/services/restore.cjs");
  const { paper } = await f.add();
  const backups = path.join(f.root, "Backups");
  fs.mkdirSync(backups);
  const id = path.basename(await backupLibrary({ ...f, backups }));
  fs.unlinkSync(f.file);
  const opts = { ...f, backups, id };
  const preview = await prepareRestore(opts);
  assert.equal(preview.missing.length, 1);
  const snap = path.join(backups, id, "paperdesk.db");
  const original = fs.readFileSync(snap);
  fs.appendFileSync(snap, "damage");
  await assert.rejects(prepareRestore(opts), /校验/);
  fs.writeFileSync(snap, original);
  paper.notes = "newer";
  f.save(paper);
  await prepareRestore({ ...opts, stage: true, token: preview.token });
  f.db.close();
  const swap = activateRestore(f.root);
  const restored = openDatabase(f.lib);
  assert.equal(restored.load().prefs.paused, true);
  assert.equal(restored.load().docs[paper.id].missing, true);
  restored.close();
  const prior = openDatabase(swap.old);
  assert.equal(prior.load().docs[paper.id].notes, "newer");
  prior.close();
  finishRestore(swap);
});

test("interrupted activation rolls back, and a changed stage cannot displace the library", async (t) => {
  const f = await fixture(t),
    { backupLibrary } = require("../src/main/services/backup.cjs");
  const {
    prepareRestore,
    activateRestore,
  } = require("../src/main/services/restore.cjs");
  const { paper } = await f.add({ copy: true });
  const backups = path.join(f.root, "Backups");
  fs.mkdirSync(backups);
  const id = path.basename(
    await backupLibrary({ ...f, backups, mode: "full" }),
  );
  const options = { ...f, backups, id };
  const { token } = await prepareRestore(options);
  paper.notes = "latest";
  f.save(paper);
  await prepareRestore({ ...options, stage: true, token });
  f.db.close();
  const swap = activateRestore(f.root);
  assert.ok(fs.existsSync(swap.old));
  activateRestore(f.root);
  const db = openDatabase(f.lib);
  try {
    assert.equal(db.load().docs[paper.id].notes, "latest");
  } finally {
    db.close();
  }
  await prepareRestore({ ...options, stage: true, token });
  const stage = fs
    .readdirSync(f.root)
    .find(
      (name) =>
        name.startsWith(".restore-") &&
        name.endsWith(
          JSON.parse(
            fs.readFileSync(path.join(f.root, ".restore-pending.json")),
          ).uuid,
        ),
    );
  fs.writeFileSync(
    path.join(f.root, stage, "originals", paper.id + ".pdf"),
    "changed",
  );
  assert.throws(() => activateRestore(f.root), /校验/);
  assert.ok(fs.existsSync(f.lib));
});

test("already imported replacement must not rebind without approval", async (t) => {
  const f = await fixture(t);
  const first = (await f.add()).paper;
  const alt = path.join(f.root, "other.pdf");
  await f.pdf("revision");
  fs.copyFileSync(f.file, alt);
  const second = (await f.add({ file: alt })).paper;
  second.notes = "existing";
  f.save(second);
  const pending = await f.add();
  assert.equal(pending.status, "待确认版本");
  assert.equal(
    (await f.add({ askVersion: async () => false })).status,
    "已取消版本",
  );
  assert.deepEqual(second.sources, [alt]);
  await f.add({ confirmVersion: pending.token });
  assert.equal(second.notes, "existing");
  assert.equal(second.previousId, first.id);
  assert.equal((await f.add()).status, "重复");
});

test("reading mirrors refuse a directory junction", async (t) => {
  const f = await fixture(t),
    { paper } = await f.add();
  fs.symlinkSync(f.root, path.join(f.lib, "reading"), "junction");
  assert.throws(
    () =>
      require("../src/main/services/reading.cjs").mirror(f.lib, {
        ...paper,
        notes: "private",
      }),
    /目录/,
  );
});
test("interrupted recycle reconciles both sides of the OS operation", async (t) => {
  const f = await fixture(t),
    { paper } = await f.add({ copy: true });
  f.save({ ...paper, pendingRecycle: true });
  assert.notEqual(f.db.load().docs[paper.id].owned, false);
  fs.renameSync(path.join(f.pdfDir, paper.id + ".pdf"), f.file + ".trash");
  assert.equal(f.db.load().docs[paper.id].owned, false);
});
for (const mode of ["light", "standard", "full", "full-offline"])
  test("reopen restored " + mode, async (t) => {
    const f = await fixture(t),
      { backupLibrary } = require("../src/main/services/backup.cjs");
    const {
      prepareRestore,
      activateRestore,
      finishRestore,
    } = require("../src/main/services/restore.cjs");
    const { paper } = await f.add({ copy: mode === "standard" });
    const backups = path.join(f.root, "Backups");
    fs.mkdirSync(backups);
    const id = path.basename(
      await backupLibrary({ ...f, backups, mode: mode.split("-")[0] }),
    );
    if (mode === "full-offline" || mode === "standard") fs.unlinkSync(f.file);
    const opts = { ...f, backups, id },
      preview = await prepareRestore(opts);
    await prepareRestore({ ...opts, stage: true, token: preview.token });
    f.db.close();
    const swap = activateRestore(f.root),
      db = openDatabase(f.lib);
    try {
      const p = db.load().docs[paper.id];
      assert.equal(p.owned, mode === "standard" || mode === "full-offline");
      assert.equal((await resolvePdf(p, f.pdfDir)).id, p.id);
    } finally {
      db.close();
      finishRestore(swap);
    }
  });

test(
  "Electron reference, versions, standard restore and relocation",
  { timeout: 90000 },
  async (t) => {
    const {
      stageTestApp,
      testLaunchOptions,
    } = require("./helpers/stage-app.cjs");
    const { _electron } = require("playwright-core");
    const { dir, dataDir } = stageTestApp(
      path.resolve(__dirname, ".."),
      "restore-ui-",
    );
    let app, w;
    async function launch() {
      app = await _electron.launch(testLaunchOptions(dir));
      w = await app.firstWindow();
      await w.waitForFunction(
        () => !!window.desk && document.readyState === "complete",
      );
      await w.waitForSelector('[data-do="settings"]');
      await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = async () => ({ response: 1 });
      });
    }
    t.after(async () => {
      await app?.close().catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    const call = (op, a = {}) =>
      w.evaluate(([op, a]) => desk.call(op, a), [op, a]);
    const file = path.join(dir, "main.pdf"),
      alt = path.join(dir, "alternate.pdf"),
      moved = path.join(dir, "moved.pdf");
    async function add(file) {
      await call("drop", { files: [file] });
      await call("import", { file, local: true });
    }
    async function make(title) {
      const pdf = await PDFDocument.create();
      pdf.addPage().drawText(title);
      pdf.setTitle(title);
      fs.writeFileSync(file, await pdf.save());
    }
    await launch();
    await make("Original");
    fs.copyFileSync(file, alt);
    await add(file);
    await add(alt);
    const state = await call("state");
    assert.equal(state.list.length, 1);
    assert.equal(state.jobs.length, 0);
    const id = state.list[0].id;
    await call("edit", { id, notes: "original only" });
    fs.unlinkSync(file);
    assert.deepEqual(
      Buffer.from(await call("pdf", { id })),
      fs.readFileSync(alt),
    );
    await make("Revision");
    await add(file);
    const versions = await call("versions", { id });
    assert.equal(versions.length, 2);
    const ids = versions.map((x) => x.id);
    assert.match(
      await call("paperFiles", { ids, op: "format", format: "bib" }),
      /Original/,
    );
    const snapshot = path.basename(await call("backup"));
    fs.renameSync(alt, moved);
    const preview = await call("backups", { op: "preview", id: snapshot });
    assert.equal(preview.missing.length, 1);
    const closed = app.waitForEvent("close", { timeout: 18000 });
    await call("backups", {
      op: "restore",
      id: snapshot,
      token: preview.token,
    }).catch((e) => {
      if (!/closed|destroyed/.test(e.message)) throw e;
    });
    await closed;
    app = null;
    await launch();
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ filePaths: [file] });
    }, moved);
    assert(!fs.existsSync(path.join(dataDir, ".restore-pending.json")));
    assert(
      fs.readdirSync(dataDir).some((x) => x.startsWith("Library.before-")),
    );
    await call("locatePdf", { id });
    assert.deepEqual(
      Buffer.from(await call("pdf", { id })),
      fs.readFileSync(moved),
    );
    assert.equal((await call("info", { id })).notes, "original only");
    assert.ok(!(await call("info", { id: ids.find((x) => x !== id) })).notes);
  },
);

test("backup refuses insufficient space and never publishes a partial directory", async (t) => {
  const f = await fixture(t);
  await f.add();
  const backups = path.join(f.root, "Backups");
  fs.mkdirSync(backups);
  t.mock.method(fs, "statfsSync", () => ({ bsize: 4096, bavail: 0 }));
  await assert.rejects(
    require("../src/main/services/backup.cjs").backupLibrary({ ...f, backups }),
    /空间/,
  );
  assert.deepEqual(fs.readdirSync(backups), []);
});

test("health verifies every source, skips trash and preserves both content and records", async (t) => {
  const f = await fixture(t);
  const { checkFiles } = require("../src/main/services/sources.cjs");
  const { paper } = await f.add({ copy: true });
  const original = fs.readFileSync(f.file);
  const absent = path.join(f.root, "absent.pdf");
  const docs = {
    one: { ...paper, sources: [f.file, absent] },
    trash: { ...paper, trash: true },
  };
  const before = JSON.stringify(docs);
  let report = await checkFiles(docs, f.pdfDir);
  assert.equal(report.total, 1);
  assert.equal(report.unavailable, 0);
  assert.equal(report.results[0].valid.length, 2);
  assert.equal(report.results[0].issues[0].reason, "文件缺失");
  assert.equal(JSON.stringify(docs), before);
  assert.deepEqual(fs.readFileSync(f.file), original);
  await f.pdf("Changed");
  docs.one.owned = false;
  report = await checkFiles(docs, f.pdfDir);
  assert.equal(report.unavailable, 1);
  assert.equal(report.results[0].issues[0].reason, "内容变化");
});
test("automatic backups serialize writes, respect interval and stop at cap without pruning", async () => {
  const { createBackupManager } = require("../src/main/services/backup.cjs");
  const prefs = {},
    snapshots = [{ mode: "standard" }],
    notices = [];
  let time = 1000000000,
    blocked = false,
    fail = false;
  const manager = createBackupManager({
    prefs,
    save() {},
    history: () => snapshots,
    now: () => time,
    blocked: () => blocked,
    notify: (x) => notices.push(x),
    write: async (mode, automatic) => {
      if (fail) throw Error("disk");
      assert.equal(mode, "light");
      assert.equal(automatic, true);
      snapshots.push({ automatic: time });
    },
  });
  await manager.tick();
  assert.equal(snapshots.length, 1);
  assert.throws(() => manager.configure({ days: 2, limit: 7 }));
  manager.configure({ days: 1, limit: 7 });
  blocked = true;
  await manager.tick();
  assert.equal(snapshots.length, 1);
  blocked = false;
  const first = manager.tick();
  await assert.rejects(manager.run("standard"), /进行中/);
  await first;
  await manager.tick();
  assert.equal(snapshots.length, 2);
  fail = true;
  time += 86400000;
  await manager.tick();
  assert.match(manager.warning, /disk/);
  fail = false;
  await manager.tick();
  assert.equal(snapshots.length, 2);
  time += 3600000;
  await manager.tick();
  assert.equal(snapshots.length, 3);
  for (let i = 0; i < 6; i++) {
    time += 86400000;
    await manager.tick();
  }
  assert.equal(snapshots.length, 8);
  assert.match(notices.at(-1), /上限/);
  assert.equal(snapshots[0].mode, "standard");
});
