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
    "priorityPage stopFind findPaper highlight annotations readingFiles models discoverModels configureApi pickModel state info pdf paperFiles versions locatePdf figures copyFigure choose drop import paperTags edit folder prefs auth start task reveal backup backups fileHealth bib connectors.list online.resolve online.import zotero.status zotero.sync zotero.chooseDir zotero.preview zotero.import"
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
  assert.throws(() => library.paperTags({ id: p.id, tags: [1] }), /标签格式/);
  assert.deepEqual(
    library.paperTags({ id: p.id, tags: [" AI ", "ＡＩ", "ai", ""] }),
    ["AI"],
  );
  assert.deepEqual(library.paperTags({ id: p.id, tags: [] }), []);
  assert.equal(p.tagsManual, true);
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
      "manifest.json",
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

const {
  resolveCodexHome,
  resolveCodexBin,
  buildCodexEnv,
} = require("../src/main/ai/runtime.cjs");
const { desktop } = require("../src/main/ai/providers.cjs");
function codexFixture(t) {
  const root = fs.mkdtempSync(path.join(__dirname, "codex-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
test("Codex home and child environment have consistent precedence without leaking credentials", () => {
  const home = () => __dirname;
  const env = {
    PAPERDESK_CODEX_HOME: " local ",
    CODEX_HOME: " shared ",
    Codex_Token: "x",
    OPENAI_API_KEY: "x",
    OpenAi_Org: "x",
    electron_run_as_node: "1",
    Node_Options: "--inspect",
    Path: "keep",
    Temp: "old",
  };
  assert.deepEqual(resolveCodexHome(env, home), {
    home: "local",
    source: "paperdesk_env",
  });
  assert.deepEqual(
    resolveCodexHome({ ...env, PAPERDESK_CODEX_HOME: " " }, home),
    { home: "shared", source: "codex_home" },
  );
  assert.deepEqual(resolveCodexHome({}, home), {
    home: path.join(__dirname, ".codex"),
    source: "default",
  });
  assert.deepEqual(buildCodexEnv("scratch", env, home), {
    PAPERDESK_CODEX_HOME: " local ",
    CODEX_HOME: "local",
    Path: "keep",
    TEMP: "scratch",
    TMP: "scratch",
  });
  assert.equal(env.OPENAI_API_KEY, "x");
});
test("Codex native resolution checks overrides, PATH, npm layouts, architecture and legacy fallback", (t) => {
  const root = codexFixture(t);
  const put = (rel) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "fixture");
    return fs.realpathSync(f);
  };
  const resolve = (env = {}, arch = "x64") => resolveCodexBin({ env, arch });
  assert.equal(
    resolve({ PATH: ["", "relative", "."].join(path.delimiter) }).state,
    "cli_missing",
  );
  const direct = put("native/codex.exe"),
    custom = put("explicit/custom.exe");
  const env = { PATH: path.dirname(direct) };
  assert.equal(resolve(env).bin, direct);
  assert.equal(resolve({ ...env, PAPERDESK_CODEX_BIN: custom }).bin, custom);
  for (const bad of [
    "relative.exe",
    root,
    path.join(root, "missing.exe"),
    put("shim/codex.cmd"),
  ]) {
    assert.equal(
      resolve({ ...env, PAPERDESK_CODEX_BIN: bad }).state,
      "cli_unusable",
    );
  }
  if (process.platform === "win32") {
    const driveRelative = direct.slice(2);
    assert.equal(
      resolve({ ...env, PAPERDESK_CODEX_BIN: driveRelative }).state,
      "cli_unusable",
    );
    assert.equal(
      resolve({ PATH: path.dirname(driveRelative) }).state,
      "cli_missing",
    );
  }
  assert.equal(resolve({ Path: '"' + env.PATH + '"' }).bin, direct);
  assert.equal(
    resolveCodexBin({
      env,
      realpathSync: () => {
        throw Error("broken");
      },
    }).state,
    "cli_unusable",
  );
  const npm = { PATH: path.join(root, "shim") };
  assert.equal(resolve(npm).state, "cli_missing");
  const vendor =
    "@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe";
  const nested = put("shim/node_modules/@openai/codex/node_modules/" + vendor);
  const hoisted = put("shim/node_modules/" + vendor);
  assert.equal(resolve(npm).bin, nested);
  fs.unlinkSync(nested);
  assert.equal(resolve(npm).bin, hoisted);
  const arm = put(
    "shim/node_modules/@openai/codex-win32-arm64/vendor/aarch64-pc-windows-msvc/bin/codex.exe",
  );
  assert.equal(resolve(npm, "arm64").bin, arm);
  const legacy = put("npm/node_modules/@openai/codex/node_modules/" + vendor);
  assert.equal(resolve({ APPDATA: root }).bin, legacy);
  assert.equal(resolve({ ...env, APPDATA: root }).bin, direct);
});
test("login probes distinguish authentication, logout, timeout and execution failures without invoking a shell", async (t) => {
  const cp = require("node:child_process"),
    ai = require("../src/main/ai/ai.cjs");
  const root = codexFixture(t),
    bin = path.join(root, "codex.exe");
  fs.writeFileSync(bin, "fixture");
  const saved = process.env.PAPERDESK_CODEX_BIN;
  t.after(() => {
    if (saved === undefined) delete process.env.PAPERDESK_CODEX_BIN;
    else process.env.PAPERDESK_CODEX_BIN = saved;
  });
  process.env.PAPERDESK_CODEX_BIN = bin;
  t.mock.method(cp, "execFileSync", () => "0");
  let response;
  t.mock.method(cp, "spawnSync", (file, args, opts) => {
    assert.equal(file, fs.realpathSync(bin));
    assert.deepEqual(args, ["login", "status"]);
    assert.equal(opts.shell, false);
    assert.equal(opts.env.TEMP, root);
    assert.ok(!opts.env.OPENAI_API_KEY);
    return response;
  });
  const spawn = t.mock.method(cp, "spawn", () => {
    throw Error("mock exec");
  });
  for (const [probe, expected] of [
    [{ error: { code: "ENOENT" } }, "cli_missing"],
    [{ error: { code: "ETIMEDOUT" } }, "timeout"],
    [{ error: { code: "EACCES" } }, "probe_error"],
    [{ status: 0, stderr: "Logged in using API key" }, "logged_out"],
    [{ status: 0, stdout: "Not logged in using ChatGPT" }, "logged_out"],
    [
      {
        status: 0,
        stdout: "Logged in using ChatGPT",
        stderr: "Logged in using an API key",
      },
      "logged_out",
    ],
    [{ status: 1, stderr: "Logged in using ChatGPT" }, "probe_error"],
    [{ status: 0, stdout: "Logged in using ChatGPTFake" }, "probe_error"],
    [{ status: 1, stdout: "unknown" }, "probe_error"],
    [
      { status: 0, stderr: "Logged in using \x1b[32mChatGPT\x1b[0m" },
      "chatgpt_authenticated",
    ],
  ]) {
    response = probe;
    const result = ai.checkStatus(root);
    assert.equal(result.state, expected);
    assert.equal(ai.status(root), result.message);
    assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
    if (probe.error) assert.equal(result.errorCode, probe.error.code);
    if (expected !== "chatgpt_authenticated")
      await assert.rejects(ai.ask("test", root), /ChatGPT/);
  }
  assert.equal(spawn.mock.callCount(), 0);
  await assert.rejects(ai.ask("test", root), /mock exec/);
  const png = "data:image/png;base64,iVBORw0KGgo=";
  await assert.rejects(ai.ask("images", root, [png, png]), /mock exec/);
  const argv = spawn.mock.calls[1].arguments[1];
  const pics = argv.filter((_, i) => argv[i - 1] === "-i");
  assert.equal(new Set(pics).size, 2);
  for (const file of pics) assert.equal(fs.existsSync(file), false);
  const [file, args, options] = spawn.mock.calls[0].arguments;
  assert.equal(file, fs.realpathSync(bin));
  assert.equal(args[0], "exec");
  assert.equal(options.shell, false);
  assert.equal(options.env.CODEX_HOME, resolveCodexHome().home);
});
test("desktop cache reports provenance, age and stable model/config fingerprint", (t) => {
  const home = codexFixture(t),
    file = path.join(home, "models_cache.json");
  const read = () => desktop(home);
  assert.equal(read().home, home);
  assert.equal(read().updatedAt, null);
  assert.equal(read().cacheState, "missing");
  assert.equal(read().isCached, false);
  assert.equal(read().models[0].id, "gpt-6.2-sol");
  fs.writeFileSync(file, "{");
  assert.equal(read().cacheState, "invalid");
  const write = (models, fetched_at) =>
    fs.writeFileSync(file, JSON.stringify({ models, fetched_at }));
  write([]);
  assert.equal(read().cacheState, "empty");
  const a = {
      slug: "a",
      visibility: "list",
      supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
    },
    b = { slug: "b", visibility: "list" };
  write([a, b]);
  const fresh = read();
  assert.equal(fresh.cacheState, "fresh");
  assert.equal(fresh.updatedAt, fs.statSync(file).mtime.toISOString());
  assert.equal(fresh.isCached, true);
  const old = new Date(Date.now() - 25 * 3600000).toISOString();
  a.supported_reasoning_levels.reverse();
  write([b, a], old);
  assert.equal(read().updatedAt, old);
  assert.equal(read().cacheState, "stale");
  assert.equal(read().fingerprint, fresh.fingerprint);
  a.supported_reasoning_levels.pop();
  write([a, b]);
  const changed = read().fingerprint;
  assert.notEqual(changed, fresh.fingerprint);
  fs.writeFileSync(
    path.join(home, "config.toml"),
    'model = "a"\nmodel_reasoning_effort = "high"',
  );
  assert.notEqual(read().fingerprint, changed);
});
test("explicit model refresh rechecks login once and updates shared session state", async () => {
  const { registerDeskHandlers } = require("../src/main/ipc/handlers.cjs");
  const registry = createIpcRegistry();
  let reads = 0,
    probes = 0;
  registerDeskHandlers(registry, {
    providers: { catalog: () => ({ desktop: { fingerprint: ++reads } }) },
    prefs: { chatSelection: "selection" },
    auth: "before",
    refreshAuth: () => {
      probes++;
      return "after";
    },
    library: { list: () => [] },
    tasks: { snapshot: () => ({}) },
  });
  assert.equal((await registry.dispatch("models")).auth, "before");
  assert.equal(probes, 0);
  assert.deepEqual(await registry.dispatch("models", { refresh: true }), {
    desktop: { fingerprint: 2 },
    selection: "selection",
    auth: "after",
  });
  assert.equal((await registry.dispatch("state")).auth, "after");
  assert.equal(probes, 1);
});

test("opening unmarked papers avoids writes and still persists corrected highlights", () => {
  const { createLibrary } = require("../src/main/services/library.cjs");
  const docs = {
    a: { id: "a" },
    b: { id: "b", marks: [] },
    c: { id: "c", marks: [{ text: "one", page: 1 }] },
  };
  const writes = [];
  createLibrary({
    docs,
    db: { set: (id) => writes.push(id) },
    syncReading() {},
  });
  assert.deepEqual(writes, ["c"]);
  assert.deepEqual(docs.a.marks, []);
  assert.ok(docs.c.marks[0].id);
});
