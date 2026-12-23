const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const {
  resolveDataPaths,
  detectLegacyRoot,
  migrateLegacyData,
} = require("../main/storage/paths.cjs");
const { classifyPaper } = require("../main/classification/profiles.cjs");
const { createIpcRegistry } = require("../main/ipc/registry.cjs");
const { importPdfFile } = require("../main/services/import.cjs");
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
  const main = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8");
  const handlers = main
    .split("registry.registerMany({")[1]
    .split("registry.attach(")[0];
  const names = Array.from(
    handlers.matchAll(/^  async (\w+)\(/gm),
    (m) => m[1],
  );
  assert.deepEqual(
    names.sort(),
    "priorityPage stopFind findPaper highlight annotations readingFiles models discoverModels configureApi pickModel state info pdf choose drop import edit folder prefs auth start task reveal backup bib"
      .split(" ")
      .sort(),
  );
});
