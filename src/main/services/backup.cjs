const fs = require("node:fs"),
  path = require("node:path"),
  { DatabaseSync } = require("node:sqlite");
const {
  resolvePdf,
  pdfContentId,
  ownedPath,
  hashFile,
} = require("./sources.cjs");
const reading = require("./reading.cjs");
const modes = ["light", "standard", "full"];
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");
function safe(file, folder = false) {
  const stat = fs.lstatSync(file);
  if (
    !(folder ? stat.isDirectory() : stat.isFile()) ||
    path.relative(file, fs.realpathSync(file))
  )
    throw Error("不安全的备份路径");
  return file;
}
function inspectDb(dir) {
  const file = safe(path.join(dir, "paperdesk.db"));
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok")
      throw Error("备份数据库损坏");
    const docs = {};
    for (const { k, v } of db.prepare("SELECT k,v FROM kv").iterate()) {
      const p = JSON.parse(v);
      if (["jobs", "prefs"].includes(k)) continue;
      if (!/^[0-9a-f]{64}$/.test(k) || p.id !== k)
        throw Error("备份文献标识无效");
      docs[k] = p;
    }
    if (
      db.prepare("SELECT 1 FROM sqlite_master WHERE name='paper_sources'").get()
    )
      for (const row of db.prepare("SELECT * FROM paper_sources").all())
        if (docs[row.paper_id])
          docs[row.paper_id].sources = JSON.parse(row.paths);
    return Object.values(docs);
  } finally {
    db.close();
  }
}
async function prepareRows(rows, mode, pdfDir, folder) {
  const missing = [],
    ids = [];
  let bytes = 0;
  for (const p of rows) {
    if (mode === "light" || (mode === "standard" && p.owned === false))
      continue;
    let src;
    try {
      src = await resolvePdf(mode === "standard" ? { id: p.id } : p, pdfDir);
    } catch {
      missing.push(p.title || p.id);
      continue;
    }
    if (folder) {
      const disk = fs.statfsSync(folder);
      if (disk.bavail * disk.bsize < src.data.length)
        throw Error("备份磁盘空间不足");
    }
    if (folder)
      await fs.promises.writeFile(ownedPath(folder, p.id), src.data, {
        flag: "wx",
        flush: true,
      });
    ids.push(p.id);
    bytes += src.data.length;
  }
  return { missing, ids, bytes };
}
async function estimate({ docs, mode, pdfDir, lib, backups }) {
  if (!modes.includes(mode)) throw Error("备份模式无效");
  const { missing, ids, bytes } = await prepareRows(
    Object.values(docs),
    mode,
    pdfDir,
  );
  const disk = fs.statfsSync(backups);
  const size = bytes + fs.statSync(path.join(lib, "paperdesk.db")).size;
  return {
    missing,
    count: ids.length,
    size,
    available: disk.bsize * disk.bavail,
  };
}
async function backupLibrary({
  db,
  pdfDir,
  backups,
  mode = "standard",
  automatic = false,
}) {
  if (!modes.includes(mode)) throw Error("备份模式无效");
  safe(pdfDir, true);
  safe(backups, true);
  const disk = fs.statfsSync(backups);
  if (disk.bavail * disk.bsize <= 0) throw Error("备份磁盘空间不足");
  const dest = path.join(backups, stamp()),
    stage = fs.mkdtempSync(path.join(backups, ".partial-"));
  try {
    db.backup(stage);
    const rows = inspectDb(stage);
    const originals = path.join(stage, "originals");
    fs.mkdirSync(originals);
    const { missing, ids, bytes } = await prepareRows(
      rows,
      mode,
      pdfDir,
      originals,
    );
    if (missing.length) throw Error("缺少必需原件：" + missing.join("、"));
    for (const [i, p] of rows.entries()) {
      reading.mirror(stage, p);
      if (i % 32 === 31) await new Promise((resolve) => setImmediate(resolve));
    }
    const digest = await hashFile(path.join(stage, "paperdesk.db"));
    const manifest = {
      version: 1,
      ...(automatic ? { automatic: Date.now() } : {}),
      mode,
      ids,
      bytes,
      digest,
      count: rows.length,
    };
    fs.writeFileSync(
      path.join(stage, "manifest.json"),
      JSON.stringify(manifest),
      { flush: true },
    );
    for (const id of ids)
      if ((await pdfContentId(ownedPath(originals, id))) !== id)
        throw Error("备份原件校验失败");
    fs.renameSync(stage, dest);
    return dest;
  } catch (e) {
    fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
    throw e;
  }
}
function createBackupManager({
  prefs,
  save,
  history,
  write,
  blocked,
  notify,
  now = Date.now,
}) {
  let busy = false,
    warning = "",
    retry = 0;
  async function run(mode, automatic = false) {
    if (busy || blocked()) throw Error("备份或恢复进行中");
    busy = true;
    try {
      return await write(mode, automatic);
    } finally {
      busy = false;
    }
  }
  function configure({ days, limit }) {
    if (![0, 1, 7].includes(days) || ![7, 30].includes(limit))
      throw Error("无效的自动备份配置");
    const next = { days, limit };
    save(undefined, { ...prefs, backupPlan: next });
    prefs.backupPlan = next;
    warning = "";
    retry = 0;
  }
  async function tick() {
    const plan = prefs.backupPlan;
    if (!plan?.days || busy || blocked() || now() < retry) return;
    try {
      const copies = history().filter((x) => Number.isSafeInteger(x.automatic));
      const last = copies.reduce((t, x) => Math.max(t, x.automatic), 0);
      if (last && now() - last < plan.days * 86400000) return;
      if (copies.length >= plan.limit)
        throw Error("已达自动备份上限，请归档旧快照或调整上限");
      await run("light", true);
      warning = "";
    } catch (err) {
      retry = now() + 3600000;
      const message = "自动备份暂停：" + err.message;
      if (warning !== message) notify(message);
      warning = message;
    }
  }
  return {
    run,
    configure,
    tick,
    get busy() {
      return busy;
    },
    get warning() {
      return warning;
    },
  };
}
module.exports = {
  createBackupManager,
  backupLibrary,
  estimate,
  inspectDb,
  safe,
  stamp,
  modes,
};
