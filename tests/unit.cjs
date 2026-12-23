const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const {
  resolveDataPaths,
  detectLegacyRoot,
  migrateLegacyData,
} = require("../src/main/storage/paths.cjs");
const { classifyPaper } = require("../src/main/classification/profiles.cjs");
const { createIpcRegistry } = require("../src/main/ipc/registry.cjs");
const { importPdfFile } = require("../src/main/services/import.cjs");
test("data directory precedence and default boundary", () => {
  const appRoot = path.join(__dirname, "app"),
    defaultUserDataDir = path.join(__dirname, "user");
  const resolve = (argv, value = "", dir = defaultUserDataDir) =>
    resolveDataPaths({
      appRoot,
      argv,
      env: { PAPERDESK_DATA_DIR: value },
      defaultUserDataDir: dir,
    });
  const flag = "--paperdesk-test";
  assert.equal(
    resolve([flag, "--data-dir", "cli"], "env").root,
    path.resolve("cli"),
  );
  assert.equal(
    resolve(["--data-dir=other"], "env").root,
    path.resolve("other"),
  );
  assert.equal(resolve([flag], " env ").root, path.resolve("env"));
  assert.equal(resolve([flag], " ").root, path.join(appRoot, "tmp", "test"));
  assert.equal(resolve([]).root, defaultUserDataDir);
  assert.throws(() => resolve([], "", path.join(appRoot, "data")), /outside/);
  assert.throws(() => resolve([], "", ""), /Missing/);
});
test("legacy copy retains originals and refuses dual databases", (t) => {
  const src = fs.mkdtempSync(path.join(__dirname, "migration-")),
    dst = path.join(src, "target");
  t.after(() => fs.rmSync(src, { recursive: true }));
  assert.deepEqual(detectLegacyRoot(src, dst), { status: "none" });
  for (const file of [
    "Library/paperdesk.db",
    "Library/originals/a.pdf",
    "Backups/a",
  ]) {
    fs.mkdirSync(path.dirname(path.join(src, file)), { recursive: true });
    fs.writeFileSync(path.join(src, file), file);
  }
  assert.equal(migrateLegacyData(src, src).status, "none");
  assert.equal(detectLegacyRoot(src, dst).status, "legacy");
  assert.equal(migrateLegacyData(src, dst).status, "migrated");
  assert.ok(fs.existsSync(path.join(dst, ".migrated-from-legacy.json")));
  for (const name of ["Library", "Backups"])
    for (const file of fs.readdirSync(path.join(src, name), {
      recursive: true,
    })) {
      const from = path.join(src, name, file);
      if (fs.statSync(from).isFile())
        assert.deepEqual(
          fs.readFileSync(path.join(dst, name, file)),
          fs.readFileSync(from),
        );
    }
  const db = path.join(dst, "Library/paperdesk.db");
  fs.writeFileSync(db, "new");
  assert.throws(() => migrateLegacyData(src, dst), /Ambiguous/);
  assert.equal(fs.readFileSync(db, "utf8"), "new");
});
test("telecom classification is opt-in", () => {
  assert.deepEqual(classifyPaper("ISAC MIMO"), {
    category: "待分类",
    tags: [],
    matched: [],
  });
  assert.deepEqual(classifyPaper("ISAC MIMO", "telecom").matched, [
    "通信/通感一体化 ISAC",
    "通信/MIMO",
  ]);
});
test("registry validates names and sender before dispatch", async () => {
  const api = createIpcRegistry();
  api.registerMany({ echo: (a, e) => [a, e] });
  assert.deepEqual(api.dispatch("echo", 1, 2), [1, 2]);
  assert.throws(() => api.register("echo", () => {}), /Duplicate/);
  assert.throws(() => api.register(" ", () => {}), /Empty/);
  assert.throws(() => api.dispatch("missing"), /Unknown/);
  let handle;
  api.attach(
    {
      handle(channel, fn) {
        assert.equal(channel, "desk");
        handle = fn;
      },
    },
    "desk",
    { isAllowedSender: (s) => s === 1 },
  );
  await assert.rejects(handle({ sender: 2 }, "echo"), /访问被拒绝/);
  assert.deepEqual(await handle({ sender: 1 }, "echo"), [{}, { sender: 1 }]);
});
test("import side effects, duplicates, trash and local mode", async () => {
  const docs = {},
    events = [];
  const run = (file, local = false) =>
    importPdfFile({
      file,
      local,
      docs,
      read: true,
      pdfDir: "pdf",
      readPaper: (id, dir, options) => {
        assert.deepEqual([dir, options], ["pdf", { profile: "default" }]);
        return { id, category: "cat" };
      },
      folders: (c) => events.push(c),
      schedule: () => events.push("schedule"),
      save: () => events.push("save"),
      pump: () => events.push("pump"),
    });
  assert.equal(await run("a"), "成功");
  assert.equal(docs.a.status, 2);
  assert.equal(await run("a"), "重复");
  docs.a.trash = true;
  assert.equal(await run("a"), "已在回收站");
  assert.equal(await run("b", true), "成功");
  assert.equal(docs.b.local, true);
  assert.deepEqual(events, [
    "cat",
    "schedule",
    "save",
    "pump",
    "cat",
    "save",
    "pump",
  ]);
});

test("migration rolls back new files on a backup collision and permits retry", (t) => {
  const src = fs.mkdtempSync(path.join(__dirname, "migration-")),
    dst = path.join(src, "target");
  t.after(() => fs.rmSync(src, { recursive: true }));
  for (const file of [
    "Library/paperdesk.db",
    "Library/originals/a.pdf",
    "Backups/a",
    "target/Backups/a",
  ]) {
    const full = path.join(src, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, file);
  }
  assert.throws(
    () => migrateLegacyData(src, path.join(src, "Backups", "nested")),
    /overlaps/,
  );
  assert.throws(() => migrateLegacyData(src, dst), { code: "EEXIST" });
  assert.equal(fs.existsSync(path.join(dst, "Library/paperdesk.db")), false);
  assert.equal(fs.existsSync(path.join(dst, "Library/originals/a.pdf")), false);
  assert.equal(
    fs.existsSync(path.join(dst, ".migrated-from-legacy.json")),
    false,
  );
  assert.equal(
    fs.readFileSync(path.join(dst, "Backups/a"), "utf8"),
    "target/Backups/a",
  );
  fs.unlinkSync(path.join(dst, "Backups/a"));
  assert.equal(migrateLegacyData(src, dst).status, "migrated");
});
test("desk handlers retain all original operation names", () => {
  const { registerDeskHandlers } = require("../src/main/ipc/handlers.cjs");
  const names = [];
  const registry = createIpcRegistry();
  registerDeskHandlers(
    {
      registerMany(map) {
        for (const [op, fn] of Object.entries(map)) {
          assert.equal(typeof fn, "function");
          registry.register(op, fn);
          names.push(op);
        }
      },
    },
    {},
  );
  assert.deepEqual(
    names.sort(),
    "priorityPage stopFind findPaper highlight annotations readingFiles models discoverModels configureApi pickModel state info pdf choose drop import edit folder prefs auth start task reveal backup bib connectors.list zotero.status zotero.chooseDir zotero.preview zotero.import"
      .split(" ")
      .sort(),
  );
});

test("database rolls back paper and jobs together if preferences cannot be saved", (t) => {
  const { openDatabase } = require("../src/main/storage/database.cjs");
  const dir = fs.mkdtempSync(path.join(__dirname, "database-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const db = openDatabase(dir);
  try {
    const paper = { id: "one", notes: "original" };
    db.save([paper], [], { paused: true });
    assert.throws(
      () =>
        db.save([{ ...paper, notes: "changed" }], [{ id: "one" }], { bad: 1n }),
      TypeError,
    );
    assert.deepEqual(db.load(), {
      docs: { one: paper },
      jobs: [],
      prefs: { paused: true },
    });
  } finally {
    db.close();
  }
});

test("scheduler deduplicates, respects pause, and prioritizes the requested translation page", async () => {
  const { createTaskService } = require("../src/main/services/tasks.cjs");
  const p = {
    id: "one",
    lang: "英文",
    pages: ["first", "second"],
    translations: {},
  };
  const prefs = { auto: true, paused: true, consent: true };
  const service = createTaskService({
    docs: { one: p },
    prefs,
    jobs: [],
    providers: { resolve: () => ({ provider: "codex" }) },
    ai: { request: (j) => j.part, ask: async (prompt) => prompt, stop() {} },
    save() {},
    syncReading() {},
  });
  try {
    service.schedule(p);
    service.schedule(p);
    await service.priorityPage({ id: p.id, page: 2 });
    assert.deepEqual(
      service.snapshot().jobs.map((j) => j.type),
      ["翻译", "摘要"],
    );
    assert.deepEqual(p.translations, {});
    prefs.paused = false;
    await service.pump();
    assert.equal(p.translations[2], "second\n");
    assert.deepEqual(
      service.snapshot().jobs.map((j) => j.type),
      ["摘要", "翻译"],
    );
    prefs.paused = true;
    await service.task({ key: service.jobs[0].key, remove: true });
    assert.deepEqual(
      service.jobs.map((j) => j.type),
      ["翻译"],
    );
  } finally {
    service.shutdown();
  }
});

test("library renames descendants, protects notes and excludes trash from BibTeX", () => {
  const { createLibrary } = require("../src/main/services/library.cjs");
  const p = {
    id: "abc",
    title: "Alpha",
    category: "A/B",
    notes: "keep",
    pages: ["text"],
    translations: {},
    tags: [],
    marks: [],
  };
  const prefs = { cats: ["A", "A/B", "AA"] };
  const library = createLibrary({
    docs: { abc: p },
    prefs,
    db: { set() {} },
    save() {},
    syncReading() {},
  });
  library.folder({ old: "A", name: "New" });
  assert.equal(p.category, "New/B");
  assert.ok(prefs.cats.includes("AA"));
  assert.throws(
    () => library.annotate({ id: p.id, expected: "old", notes: "overwrite" }),
    /笔记已更新/,
  );
  assert.equal(library.list("keep")[0].hasNotes, true);
  assert.match(library.bib(), /Alpha/);
  library.edit({ id: p.id, trash: true }, { paperEdited() {}, pump() {} });
  assert.equal(library.bib(), "");
});

test("backup works before the first reading mirror and excludes unrelated library files", async (t) => {
  const { backupLibrary } = require("../src/main/services/backup.cjs");
  const { openDatabase } = require("../src/main/storage/database.cjs");
  const root = fs.mkdtempSync(path.join(__dirname, "backup-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const paths = resolveDataPaths({
    argv: ["--data-dir", root],
    appRoot: __dirname,
  });
  fs.mkdirSync(paths.pdfDir, { recursive: true });
  fs.mkdirSync(paths.backups);
  fs.writeFileSync(path.join(paths.lib, "private.txt"), "unrelated");
  const db = openDatabase(paths.lib);
  try {
    const dest = await backupLibrary({ ...paths, db });
    assert.equal(path.dirname(dest), paths.backups);
    assert.deepEqual(fs.readdirSync(dest).sort(), [
      "originals",
      "paperdesk.db",
    ]);
  } finally {
    db.close();
  }
});

test("desk state reflects refreshed authentication and preferences across handler groups", async () => {
  const { registerDeskHandlers } = require("../src/main/ipc/handlers.cjs");
  const registry = createIpcRegistry();
  const calls = [];
  const prefs = { paused: false };
  registerDeskHandlers(registry, {
    prefs,
    auth: "before",
    refreshAuth: () => "after",
    lib: "library",
    save: () => calls.push("save"),
    library: { list: (q) => [q] },
    tasks: {
      snapshot: () => ({ jobs: [] }),
      preempt: () => calls.push("pause"),
      pump: () => calls.push("pump"),
    },
  });
  assert.equal((await registry.dispatch("state")).auth, "before");
  assert.equal(await registry.dispatch("auth"), "after");
  await registry.dispatch("prefs", { paused: true, unexpected: true });
  assert.deepEqual(await registry.dispatch("state", { q: "paper" }), {
    list: ["paper"],
    prefs: { paused: true },
    auth: "after",
    lib: "library",
    jobs: [],
  });
  assert.deepEqual(calls, ["save", "pause", "save", "pump"]);
});

test("package entrypoints and directory boundaries stay aligned", () => {
  const root = path.resolve(__dirname, "..");
  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  assert.equal(pkg.main, "src/main/index.cjs");
  for (const rel of [
    "src/main/index.cjs",
    "src/preload/index.cjs",
    "src/renderer/index.html",
    "docs/使用说明.md",
    "scripts/安装桌面快捷方式.ps1",
  ]) {
    assert.ok(fs.existsSync(path.join(root, rel)), "Missing " + rel);
  }
  const rootCjs = fs.readdirSync(root).filter((name) => name.endsWith(".cjs"));
  assert.deepEqual(rootCjs, []);
});

test("folder rename rolls back all papers and preferences before a retry", (t) => {
  const { openDatabase } = require("../src/main/storage/database.cjs");
  const { createLibrary } = require("../src/main/services/library.cjs");
  const dir = fs.mkdtempSync(path.join(__dirname, "folder-"));
  const db = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true });
  });
  const docs = {
    a: { id: "a", category: "A", marks: [] },
    b: { id: "b", category: "A/B", marks: [] },
  };
  const prefs = { cats: ["A", "A/B"] };
  db.save(Object.values(docs), [], prefs);
  const before = db.load();
  const library = createLibrary({
    docs,
    prefs,
    db,
    save: (changes, next) => db.save(changes, [], next),
    syncReading() {},
  });
  const ref = docs.a;
  const rename = () => library.folder({ old: "A", name: "C" });
  docs.b.invalid = 1n;
  assert.throws(rename, TypeError);
  delete docs.b.invalid;
  assert.deepEqual(db.load(), before);
  assert.deepEqual({ docs, prefs, jobs: [] }, before);
  rename();
  assert.equal(ref.category, "C");
  assert.equal(docs.b.category, "C/B");
  assert.deepEqual(db.load(), { docs, prefs, jobs: [] });
});
test("failed backup leaves no published snapshot and preserves prior backups", async (t) => {
  const { backupLibrary } = require("../src/main/services/backup.cjs");
  const root = fs.mkdtempSync(path.join(__dirname, "backup-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const paths = resolveDataPaths({
    argv: ["--data-dir", root],
    appRoot: __dirname,
  });
  fs.mkdirSync(path.join(paths.backups, "previous"), { recursive: true });
  const db = {
    backup(dir) {
      fs.writeFileSync(path.join(dir, "paperdesk.db"), "snapshot");
    },
  };
  await assert.rejects(backupLibrary({ ...paths, db }), { code: "ENOENT" });
  assert.deepEqual(fs.readdirSync(paths.backups), ["previous"]);
});
test("restart resumes interrupted translation without persisting request state", async () => {
  const { createTaskService } = require("../src/main/services/tasks.cjs");
  const p = { id: "p", pages: ["abcd"], translations: {} };
  const job = {
    id: "p",
    type: "翻译",
    page: 1,
    key: "k",
    offset: 2,
    partial: "AB",
    cancelled: true,
    part: "stale",
  };
  let saved;
  const service = createTaskService({
    docs: { p },
    jobs: [job],
    prefs: { consent: true },
    providers: { resolve: () => ({ provider: "codex" }) },
    ai: {
      request: (j) => j.part,
      ask: async (text) => text.toUpperCase(),
      stop() {},
    },
    save() {
      saved ??= service.jobs;
    },
    syncReading() {},
  });
  try {
    await service.pump();
    assert.equal(p.translations[1].trim(), "ABCD");
    assert.equal(saved[0].offset, 2);
    assert.ok(!("part" in saved[0]) && !("cancelled" in saved[0]));
    assert.deepEqual(service.jobs, []);
  } finally {
    service.shutdown();
  }
});
test("registered desk methods preserve return values, arguments and permission errors", async () => {
  const { registerDeskHandlers } = require("../src/main/ipc/handlers.cjs");
  const registry = createIpcRegistry();
  const doc = { id: "x", title: "Paper" };
  const calls = [];
  registerDeskHandlers(registry, {
    docs: { x: doc },
    lib: "library",
    backup: async () => "snapshot",
    shell: { openPath: async (p) => p },
    tasks: { start: (a) => calls.push(a) },
    library: { annotate: (a) => a.notes },
  });
  assert.deepEqual(await registry.dispatch("info", { id: "x" }), doc);
  assert.equal(await registry.dispatch("pdf", { id: "missing" }), undefined);
  assert.equal(await registry.dispatch("reveal"), "library");
  assert.equal(await registry.dispatch("backup"), "snapshot");
  assert.equal(
    await registry.dispatch("annotations", { notes: "draft" }),
    "draft",
  );
  await registry.dispatch("start", { id: "x", type: "摘要" });
  assert.deepEqual(calls, [{ id: "x", type: "摘要" }]);
  await assert.rejects(
    registry.dispatch("import", { file: "unapproved.pdf" }),
    /请重新选择文件/,
  );
});
