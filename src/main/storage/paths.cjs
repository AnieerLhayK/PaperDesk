const path = require("node:path");
const fs = require("node:fs");
function resolveDataPaths({
  argv = process.argv,
  env = process.env,
  appRoot,
  defaultUserDataDir,
}) {
  const isTest = argv.includes("--paperdesk-test");
  const flag = argv.findIndex(
    (x) => x === "--data-dir" || x.startsWith("--data-dir="),
  );
  let root, source;
  if (flag >= 0) {
    source = "cli";
    root =
      argv[flag] === "--data-dir"
        ? argv[flag + 1]
        : argv[flag].slice("--data-dir=".length);
    if (!root?.trim() || root.startsWith("--"))
      throw Error("Missing --data-dir path");
  } else if (env.PAPERDESK_DATA_DIR?.trim()) {
    source = "env";
    root = env.PAPERDESK_DATA_DIR.trim();
  } else if (isTest) {
    source = "test";
    root = path.join(appRoot, "tmp", "test");
  } else {
    source = "userData";
    if (!defaultUserDataDir?.trim()) throw Error("Missing defaultUserDataDir");
    root = defaultUserDataDir;
    const rel = path.relative(appRoot, root);
    if (
      !path.isAbsolute(rel) &&
      rel !== ".." &&
      !rel.startsWith(".." + path.sep)
    )
      throw Error("userData must be outside appRoot");
  }
  root = path.resolve(root);
  const lib = path.join(root, "Library"),
    cache = path.join(root, "Cache");
  return {
    root,
    lib,
    pdfDir: path.join(lib, "originals"),
    cache,
    aiCwd: path.join(cache, "ai"),
    backups: path.join(root, "Backups"),
    isTest,
    source,
  };
}
function detectLegacyRoot(appRoot, targetRoot) {
  const legacyDb = path.resolve(appRoot, "Library", "paperdesk.db");
  const targetDb = path.resolve(targetRoot, "Library", "paperdesk.db");
  if (!path.relative(appRoot, targetRoot) || !fs.existsSync(legacyDb))
    return { status: "none" };
  return {
    status: fs.existsSync(targetDb) ? "conflict" : "legacy",
    legacyDb,
    targetDb,
  };
}
function migrateLegacyData(appRoot, targetRoot) {
  const state = detectLegacyRoot(appRoot, targetRoot);
  if (state.status === "none") return state;
  if (state.status === "conflict")
    throw Error(
      "Ambiguous migration: both databases exist, refusing to overwrite",
    );

  const marker = path.join(targetRoot, ".migrated-from-legacy.json");
  const created = [];
  // Copy only regular files. Never follow a junction into another library.
  function copy(from, to) {
    const source = fs.lstatSync(from);
    if (source.isFile()) {
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      created.push(to);
      return;
    }
    if (!source.isDirectory())
      throw Error("Unsupported migration entry: " + from);
    fs.mkdirSync(to, { recursive: true });
    if (!fs.lstatSync(to).isDirectory())
      throw Error("Unsafe migration directory: " + to);
    for (const name of fs.readdirSync(from)) {
      const file = path.join(from, name);
      if (file !== state.legacyDb) copy(file, path.join(to, name));
    }
  }
  if (!fs.lstatSync(state.legacyDb).isFile())
    throw Error("Invalid legacy database");
  if (fs.existsSync(marker)) throw Error("Migration marker already exists");
  const sources = ["Library", "Backups"].map((name) =>
    path.resolve(appRoot, name),
  );
  for (const source of sources) {
    const rel = path.relative(source, targetRoot);
    if (
      !path.isAbsolute(rel) &&
      rel !== ".." &&
      !rel.startsWith(".." + path.sep)
    )
      throw Error("Migration target overlaps legacy data");
  }
  try {
    for (const source of sources) {
      if (fs.existsSync(source))
        copy(source, path.join(targetRoot, path.basename(source)));
    }
    // Publish the database last so a failed asset copy cannot look complete.
    copy(state.legacyDb, state.targetDb);
    if (fs.statSync(state.legacyDb).size !== fs.statSync(state.targetDb).size)
      throw Error("Migration verification failed");
    fs.writeFileSync(
      marker,
      JSON.stringify({
        from: path.resolve(appRoot),
        at: new Date().toISOString(),
      }),
      { flag: "wx" },
    );
  } catch (error) {
    for (const file of created.reverse()) fs.unlinkSync(file);
    throw error;
  }
  return { status: "migrated", marker };
}
module.exports = { resolveDataPaths, detectLegacyRoot, migrateLegacyData };
