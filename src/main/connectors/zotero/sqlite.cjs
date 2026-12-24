const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const REQUIRED_SCHEMA = {
  items: ["itemID", "libraryID", "key", "version"],
  itemAttachments: [
    "itemID",
    "parentItemID",
    "linkMode",
    "contentType",
    "path",
  ],
  itemData: ["itemID", "fieldID", "valueID"],
  fields: ["fieldID", "fieldName"],
  itemDataValues: ["valueID", "value"],
  itemCreators: ["itemID", "creatorID", "orderIndex"],
  creators: ["creatorID", "firstName", "lastName", "fieldMode"],
  collections: [
    "collectionID",
    "collectionName",
    "parentCollectionID",
    "libraryID",
    "key",
  ],
  collectionItems: ["collectionID", "itemID"],
  tags: ["tagID", "name"],
  itemTags: ["itemID", "tagID"],
  deletedItems: ["itemID"],
};

const PDF_MAGIC = Buffer.from("%PDF-");

function defaultZoteroDir() {
  return path.join(os.homedir(), "Zotero");
}

function isBusyError(err) {
  const msg = String(err?.message || err || "");
  return /SQLITE_BUSY|database is locked|busy/i.test(msg);
}

function withReadOnlyDb(zoteroDir, fn) {
  const resolved = path.resolve(String(zoteroDir || ""));
  const dbPath = path.join(resolved, "zotero.sqlite");
  if (!fs.existsSync(resolved) || !fs.lstatSync(resolved).isDirectory()) {
    throw Error("未找到 Zotero 数据目录：" + resolved);
  }
  if (!fs.existsSync(dbPath) || !fs.lstatSync(dbPath).isFile()) {
    throw Error("该目录下未找到 zotero.sqlite：" + resolved);
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { open: true, readOnly: true });
    db.exec("PRAGMA busy_timeout = 1500");
    db.exec("BEGIN");
    try {
      const result = fn(db, resolved);
      db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
  } catch (err) {
    if (isBusyError(err)) {
      throw Error("Zotero 数据库正被占用，请先关闭 Zotero 后重试");
    }
    throw err;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function validateSchema(db) {
  for (const [table, requiredCols] of Object.entries(REQUIRED_SCHEMA)) {
    const cols = new Set(
      db
        .prepare("PRAGMA table_info(" + table + ")")
        .all()
        .map((c) => c.name),
    );
    if (!cols.size) throw Error("Zotero 数据库缺少必要表：" + table);
    for (const col of requiredCols) {
      if (!cols.has(col))
        throw Error("Zotero 数据库表 " + table + " 缺少列：" + col);
    }
  }
  let schemaVersion = null;
  try {
    const row = db
      .prepare("SELECT version FROM version WHERE schema = ?")
      .get("userdata");
    if (row) schemaVersion = row.version;
  } catch {}
  return schemaVersion;
}

function isPdfFile(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(PDF_MAGIC.length);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    return bytes === PDF_MAGIC.length && buf.equals(PDF_MAGIC);
  } finally {
    fs.closeSync(fd);
  }
}

function resolveStoredPdfPath(zoteroDir, attachmentKey, rawPath) {
  if (
    typeof attachmentKey !== "string" ||
    !/^[A-Za-z0-9_-]{1,32}$/.test(attachmentKey)
  ) {
    return { ok: false, reason: "无效的附件标识" };
  }
  if (typeof rawPath !== "string" || !rawPath.startsWith("storage:")) {
    return { ok: false, reason: "仅支持 Zotero 内置存储附件" };
  }
  const filename = rawPath.slice("storage:".length);
  if (
    !filename ||
    filename.includes("\0") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes(":") ||
    filename === "." ||
    filename === ".."
  ) {
    return { ok: false, reason: "附件文件名不合法" };
  }
  const storageRoot = path.resolve(zoteroDir, "storage");
  if (!fs.existsSync(storageRoot) || !fs.lstatSync(storageRoot).isDirectory()) {
    return { ok: false, reason: "缺少有效的 Zotero storage 目录" };
  }
  const attachmentDir = path.resolve(storageRoot, attachmentKey);
  if (!fs.existsSync(attachmentDir)) {
    return { ok: false, reason: "本地 storage 中缺少该 PDF 文件" };
  }
  const dirStat = fs.lstatSync(attachmentDir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return { ok: false, reason: "拒绝跟随指向 storage 外的符号链接或目录联接" };
  }
  const candidate = path.resolve(attachmentDir, filename);
  if (!fs.existsSync(candidate)) {
    return { ok: false, reason: "本地 storage 中缺少该 PDF 文件" };
  }
  const stat = fs.lstatSync(candidate);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { ok: false, reason: "附件不是普通文件" };
  }
  const realStorage = fs.realpathSync(storageRoot);
  const realCandidate = fs.realpathSync(candidate);
  const rel = path.relative(realStorage, realCandidate);
  if (
    !rel ||
    path.isAbsolute(rel) ||
    rel === ".." ||
    rel.startsWith(".." + path.sep)
  ) {
    return { ok: false, reason: "附件路径超出 storage 目录边界" };
  }
  if (!isPdfFile(realCandidate)) {
    return { ok: false, reason: "文件内容不是有效的 PDF" };
  }
  return { ok: true, filePath: realCandidate };
}

function probeZoteroDir(dir) {
  const target = dir?.trim() ? path.resolve(dir.trim()) : defaultZoteroDir();
  try {
    return withReadOnlyDb(target, (db, resolved) => {
      const schemaVersion = validateSchema(db);
      const counts = db
        .prepare(
          `SELECT
             SUM(CASE WHEN a.linkMode IN (0, 1) AND a.contentType = 'application/pdf' THEN 1 ELSE 0 END) AS pdfCount,
             SUM(CASE WHEN a.contentType = 'text/html' THEN 1 ELSE 0 END) AS skippedHtmlCount,
             SUM(CASE WHEN NOT (a.linkMode IN (0, 1) AND a.contentType = 'application/pdf') AND IFNULL(a.contentType, '') != 'text/html' THEN 1 ELSE 0 END) AS skippedOtherCount
           FROM itemAttachments a
           JOIN items ai ON ai.itemID = a.itemID
           LEFT JOIN deletedItems da ON da.itemID = a.itemID
           LEFT JOIN deletedItems dp ON dp.itemID = a.parentItemID
           WHERE da.itemID IS NULL AND dp.itemID IS NULL`,
        )
        .get();
      return {
        ok: true,
        dir: resolved,
        schemaVersion,
        pdfCount: Number(counts?.pdfCount || 0),
        skippedHtmlCount: Number(counts?.skippedHtmlCount || 0),
        skippedOtherCount: Number(counts?.skippedOtherCount || 0),
      };
    });
  } catch (err) {
    return {
      ok: false,
      dir: target,
      schemaVersion: null,
      pdfCount: 0,
      skippedHtmlCount: 0,
      skippedOtherCount: 0,
      error: err.message,
    };
  }
}

function readZoteroSnapshot(dir) {
  const target = dir?.trim() ? path.resolve(dir.trim()) : defaultZoteroDir();
  return withReadOnlyDb(target, (db, resolved) => {
    const schemaVersion = validateSchema(db);
    const counts = db
      .prepare(
        `SELECT
           SUM(CASE WHEN a.contentType = 'text/html' THEN 1 ELSE 0 END) AS skippedHtmlCount,
           SUM(CASE WHEN NOT (a.linkMode IN (0, 1) AND a.contentType = 'application/pdf') AND IFNULL(a.contentType, '') != 'text/html' THEN 1 ELSE 0 END) AS skippedOtherCount
         FROM itemAttachments a
         JOIN items ai ON ai.itemID = a.itemID
         LEFT JOIN deletedItems da ON da.itemID = a.itemID
         LEFT JOIN deletedItems dp ON dp.itemID = a.parentItemID
         WHERE da.itemID IS NULL AND dp.itemID IS NULL`,
      )
      .get();

    const attachments = db
      .prepare(
        `SELECT
           a.itemID AS attachmentItemId,
           a.parentItemID AS parentItemId,
           a.linkMode AS linkMode,
           a.path AS rawPath,
           ai.key AS attachmentKey,
           ai.libraryID AS libraryId,
           ai.version AS attachmentVersion,
           pi.key AS parentItemKey,
           pi.version AS parentVersion
         FROM itemAttachments a
         JOIN items ai ON ai.itemID = a.itemID
         LEFT JOIN items pi ON pi.itemID = a.parentItemID
         LEFT JOIN deletedItems da ON da.itemID = a.itemID
         LEFT JOIN deletedItems dp ON dp.itemID = a.parentItemID
         WHERE da.itemID IS NULL
           AND dp.itemID IS NULL
           AND a.linkMode IN (0, 1)
           AND a.contentType = 'application/pdf'
         ORDER BY ai.itemID DESC`,
      )
      .all();

    const metaIds = new Set();
    for (const row of attachments) {
      metaIds.add(row.attachmentItemId);
      if (row.parentItemId != null) metaIds.add(row.parentItemId);
    }

    const fieldsByItem = new Map();
    const creatorsByItem = new Map();
    const collectionsByItem = new Map();
    const tagsByItem = new Map();

    const collectionTree = [];
    if (metaIds.size > 0) {
      const idList = [...metaIds];
      const chunkSize = 400;
      const chunks = [];
      for (let i = 0; i < idList.length; i += chunkSize) {
        chunks.push(idList.slice(i, i + chunkSize));
      }

      const allCols = new Map();
      for (const c of db
        .prepare(
          "SELECT collectionID, collectionName, parentCollectionID, libraryID, key FROM collections",
        )
        .all()) {
        allCols.set(c.collectionID, c);
      }

      function buildCollectionPath(collectionId) {
        const parts = [];
        const seen = new Set();
        let cur = allCols.get(collectionId);
        let depth = 0;
        while (cur && !seen.has(cur.collectionID) && depth < 32) {
          seen.add(cur.collectionID);
          depth++;
          if (cur.collectionName?.trim())
            parts.unshift(cur.collectionName.trim());
          cur =
            cur.parentCollectionID != null
              ? allCols.get(cur.parentCollectionID)
              : null;
        }
        return parts.join("/");
      }

      for (const col of allCols.values()) {
        const ancestors = [],
          seen = new Set();
        let cur = col;
        while (
          cur &&
          !seen.has(cur.collectionID) &&
          cur.libraryID === col.libraryID
        ) {
          seen.add(cur.collectionID);
          ancestors.unshift(cur.key);
          cur = allCols.get(cur.parentCollectionID);
        }
        col.ancestors = ancestors;
        collectionTree.push({
          key: col.key,
          libraryId: String(col.libraryID),
          path: buildCollectionPath(col.collectionID),
          ancestors,
        });
      }
      for (const chunk of chunks) {
        const placeholders = chunk.map(() => "?").join(",");

        for (const r of db
          .prepare(
            `SELECT d.itemID, f.fieldName, v.value
             FROM itemData d
             JOIN fields f ON f.fieldID = d.fieldID
             JOIN itemDataValues v ON v.valueID = d.valueID
             WHERE d.itemID IN (${placeholders})`,
          )
          .all(...chunk)) {
          if (!fieldsByItem.has(r.itemID)) fieldsByItem.set(r.itemID, {});
          fieldsByItem.get(r.itemID)[r.fieldName] = r.value;
        }

        for (const r of db
          .prepare(
            `SELECT ic.itemID, c.firstName, c.lastName, c.fieldMode
             FROM itemCreators ic
             JOIN creators c ON c.creatorID = ic.creatorID
             WHERE ic.itemID IN (${placeholders})
             ORDER BY ic.itemID, ic.orderIndex`,
          )
          .all(...chunk)) {
          if (!creatorsByItem.has(r.itemID)) creatorsByItem.set(r.itemID, []);
          creatorsByItem.get(r.itemID).push(r);
        }

        for (const r of db
          .prepare(
            `SELECT ci.itemID, ci.collectionID
             FROM collectionItems ci
             WHERE ci.itemID IN (${placeholders})`,
          )
          .all(...chunk)) {
          const col = allCols.get(r.collectionID);
          if (!col) continue;
          const fullPath = buildCollectionPath(col.collectionID);
          if (!fullPath) continue;
          if (!collectionsByItem.has(r.itemID))
            collectionsByItem.set(r.itemID, []);
          collectionsByItem
            .get(r.itemID)
            .push({ key: col.key, path: fullPath, ancestors: col.ancestors });
        }

        for (const r of db
          .prepare(
            `SELECT it.itemID, t.name
             FROM itemTags it
             JOIN tags t ON t.tagID = it.tagID
             WHERE it.itemID IN (${placeholders})`,
          )
          .all(...chunk)) {
          if (!r.name?.trim()) continue;
          if (!tagsByItem.has(r.itemID)) tagsByItem.set(r.itemID, []);
          tagsByItem.get(r.itemID).push(r.name.trim());
        }
      }
    }

    return {
      dir: resolved,
      schemaVersion,
      skippedHtmlCount: Number(counts?.skippedHtmlCount || 0),
      skippedOtherCount: Number(counts?.skippedOtherCount || 0),
      collectionTree,
      records: attachments.map((row) => {
        const ownerId = row.parentItemId ?? row.attachmentItemId;
        const fields = fieldsByItem.get(ownerId) || {};
        const attFields = fieldsByItem.get(row.attachmentItemId) || {};
        return {
          ...row,
          fields,
          attachmentTitle: attFields.title || "",
          creators: creatorsByItem.get(ownerId) || [],
          collections: collectionsByItem.get(ownerId) || [],
          tags: [
            ...(tagsByItem.get(ownerId) || []),
            ...(ownerId !== row.attachmentItemId
              ? tagsByItem.get(row.attachmentItemId) || []
              : []),
          ],
        };
      }),
    };
  });
}

module.exports = {
  defaultZoteroDir,
  probeZoteroDir,
  readZoteroSnapshot,
  resolveStoredPdfPath,
};
