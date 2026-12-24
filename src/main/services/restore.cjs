const fs = require("node:fs"),
  path = require("node:path"),
  { randomUUID } = require("node:crypto");
const { openDatabase } = require("../storage/database.cjs");
const { hash, readSource, resolvePdf, ownedPath } = require("./sources.cjs");
const { inspectDb, safe, modes } = require("./backup.cjs");
const stampPattern = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/;
function history(backups) {
  return fs
    .readdirSync(safe(backups, true), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && stampPattern.test(entry.name))
    .map(({ name: id }) => {
      try {
        const folder = safe(path.join(backups, id), true);
        const file = path.join(folder, "manifest.json");
        if (!fs.existsSync(file)) return { id, mode: "legacy" };
        const { mode, count, bytes, automatic } = JSON.parse(
          fs.readFileSync(safe(file)),
        );
        return {
          id,
          mode,
          count,
          bytes,
          ...(Number.isSafeInteger(automatic) ? { automatic } : {}),
        };
      } catch {
        return { id, mode: "invalid" };
      }
    })
    .sort((a, b) => b.id.localeCompare(a.id));
}
function pending(root) {
  return path.join(root, ".restore-pending.json");
}
async function prepareRestore({
  root,
  backups,
  pdfDir,
  docs,
  id,
  prefs: localPrefs,
  stage = false,
  token,
}) {
  if (typeof id !== "string" || !stampPattern.test(id))
    throw Error("请选择有效的备份");
  const dir = safe(path.join(safe(backups, true), id), true);
  const manifest = JSON.parse(
    fs.readFileSync(safe(path.join(dir, "manifest.json"))),
  );
  const file = safe(path.join(dir, "paperdesk.db"));
  const bytes = fs.readFileSync(file);
  if (
    manifest.version !== 1 ||
    !modes.includes(manifest.mode) ||
    hash(bytes) !== manifest.digest
  )
    throw Error("数据库或清单校验失败");
  const rows = inspectDb(dir);
  const required = rows
    .filter(
      (p) =>
        manifest.mode === "full" ||
        (manifest.mode === "standard" && p.owned !== false),
    )
    .map((p) => p.id)
    .sort();
  if (
    manifest.count !== rows.length ||
    JSON.stringify(required) !== JSON.stringify([...manifest.ids].sort())
  )
    throw Error("原件清单校验失败");
  const included = new Set(required);
  const originals = safe(path.join(dir, "originals"), true);
  const uuid = randomUUID(),
    dest = path.join(root, ".restore-" + uuid),
    target = path.join(dest, "originals");
  const missing = [],
    matched = [],
    locations = new Map();
  let staged = false;
  if (stage) fs.mkdirSync(dest);
  try {
    if (stage) fs.mkdirSync(target);
    for (const row of rows) {
      const local = docs[row.id];
      // Only previously authorised paths may be used. A backup cannot grant file access.
      const sources = (local?.sources || []).filter(
        (x) => typeof x === "string",
      );
      let src,
        packed = false;
      if (included.has(row.id)) {
        src = await readSource(ownedPath(originals, row.id));
        if (src.id !== row.id) throw Error("PDF 校验失败：" + row.title);
        packed = true;
        if (row.owned === false && sources.length) {
          try {
            src = await resolvePdf(
              { id: row.id, owned: false, sources },
              pdfDir,
            );
            packed = false;
          } catch {}
        }
      } else {
        try {
          src = await resolvePdf(
            { id: row.id, owned: !!local && local.owned !== false, sources },
            pdfDir,
          );
        } catch {}
      }
      const owned =
        !!src &&
        (packed || !path.relative(src.file, ownedPath(pdfDir, row.id)));
      if (!src) missing.push({ id: row.id, title: row.title });
      else matched.push([row.id, owned]);
      locations.set(row.id, { owned, sources, missing: !src });
      if (stage && owned)
        await fs.promises.writeFile(ownedPath(target, row.id), src.data, {
          flag: "wx",
          flush: true,
        });
    }
    const fingerprint = hash(JSON.stringify([id, manifest, matched, missing]));
    if (stage) {
      if (token !== fingerprint) throw Error("恢复内容有变化，请重新预览");
      fs.writeFileSync(path.join(dest, "paperdesk.db"), bytes, {
        flag: "wx",
        flush: true,
      });
      const db = openDatabase(dest);
      try {
        const state = db.load(),
          prefs = state.prefs || { cats: [] };
        for (const p of Object.values(state.docs))
          Object.assign(
            p,
            {
              sourceHints: [
                ...new Set([...(p.sourceHints || []), ...(p.sources || [])]),
              ].filter((x) => typeof x === "string"),
            },
            locations.get(p.id),
          );
        prefs.paused = true;
        prefs.syncPaused = true;
        delete prefs.backupPlan;
        if (localPrefs?.zoteroDir) prefs.zoteroDir = localPrefs.zoteroDir;
        else delete prefs.zoteroDir;
        for (const job of state.jobs)
          job.error = "恢复后已暂停，请确认模型并手动重试";
        db.save(Object.values(state.docs), state.jobs, prefs);
      } finally {
        db.close();
      }
      inspectDb(dest);
      fs.writeFileSync(
        pending(root),
        JSON.stringify({
          uuid,
          digest: hash(fs.readFileSync(path.join(dest, "paperdesk.db"))),
        }),
        { flag: "wx", flush: true },
      );
      staged = true;
    }
    return {
      mode: manifest.mode,
      count: rows.length,
      packed: required.length,
      missing,
      token: fingerprint,
    };
  } finally {
    if (stage && !staged)
      fs.rmSync(dest, { recursive: true, force: true, maxRetries: 3 });
  }
}
function rollback(swap) {
  const { lib, old, stage, marker } = swap;
  if (fs.existsSync(old)) {
    if (fs.existsSync(lib)) {
      if (fs.existsSync(stage)) throw Error("恢复状态冲突，已保留全部目录");
      fs.renameSync(lib, stage);
    }
    fs.renameSync(old, lib);
  }
  fs.unlinkSync(marker);
}
function activateRestore(root) {
  const marker = pending(root);
  if (!fs.existsSync(marker)) return;
  const { uuid, digest } = JSON.parse(fs.readFileSync(safe(marker)));
  if (!/^[a-f0-9-]{36}$/.test(uuid)) throw Error("恢复标记无效");
  const swap = {
    marker,
    lib: path.join(root, "Library"),
    stage: path.join(root, ".restore-" + uuid),
    old: path.join(root, "Library.before-" + uuid),
  };
  const { lib, old, stage } = swap;
  if (fs.existsSync(old)) {
    safe(old, true);
    if (fs.existsSync(lib) && fs.existsSync(stage))
      throw Error("恢复目录冲突，未覆盖数据");
    rollback(swap);
    return;
  }
  safe(lib, true);
  try {
    safe(stage, true);
    if (
      hash(fs.readFileSync(safe(path.join(stage, "paperdesk.db")))) !== digest
    )
      throw Error("暂存库校验失败");
    const rows = inspectDb(stage);
    for (const row of rows)
      if (row.owned !== false) {
        const file = safe(ownedPath(path.join(stage, "originals"), row.id));
        if (hash(fs.readFileSync(file)) !== row.id)
          throw Error("暂存 PDF 校验失败");
      }
  } catch (error) {
    fs.renameSync(marker, marker + "." + uuid + ".failed");
    throw Error("恢复校验失败，原库已保留，请重新启动：" + error.message);
  }
  fs.renameSync(lib, old);
  try {
    fs.renameSync(stage, lib);
    inspectDb(lib);
    return swap;
  } catch (e) {
    rollback(swap);
    throw e;
  }
}
function finishRestore(swap) {
  if (swap) fs.unlinkSync(swap.marker);
}
module.exports = {
  history,
  prepareRestore,
  activateRestore,
  finishRestore,
  rollback,
};
