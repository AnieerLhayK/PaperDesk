const crypto = require("node:crypto");
const path = require("node:path");
const {
  defaultZoteroDir,
  probeZoteroDir,
  readZoteroSnapshot,
} = require("./sqlite.cjs");
const { normalizeZoteroRecord } = require("./normalize.cjs");

function computeSourceId(dir) {
  return crypto
    .createHash("sha256")
    .update(path.resolve(dir).toLowerCase())
    .digest("hex")
    .slice(0, 16);
}

function createZoteroConnector({
  getDir,
  setDir,
  linkStore,
  docs,
  importPdf,
  cat,
}) {
  function activeDir() {
    const configured = getDir?.();
    return configured && configured.trim()
      ? path.resolve(configured.trim())
      : defaultZoteroDir();
  }

  function probe() {
    return probeZoteroDir(activeDir());
  }

  function preview() {
    const dir = activeDir();
    const snapshot = readZoteroSnapshot(dir);
    const sourceId = computeSourceId(snapshot.dir);
    const links = linkStore.listByConnector("zotero", sourceId);
    const linkMap = new Map(
      links.map((l) => [l.libraryId + ":" + l.attachmentKey, l]),
    );

    const items = snapshot.records.map((rec) => {
      const norm = normalizeZoteroRecord(snapshot.dir, rec, cat);
      const existing = linkMap.get(norm.libraryId + ":" + norm.attachmentKey);
      let importStatus = "new";
      let paperId = null;
      if (!norm.available) {
        importStatus = "missing";
      } else if (existing && docs[existing.paperId]) {
        paperId = existing.paperId;
        importStatus = docs[existing.paperId].trash ? "trashed" : "imported";
      }
      return {
        selectionId: norm.libraryId + ":" + norm.attachmentKey,
        attachmentKey: norm.attachmentKey,
        itemKey: norm.itemKey,
        libraryId: norm.libraryId,
        title: norm.title,
        author: norm.author,
        year: norm.year,
        doi: norm.doi,
        venue: norm.venue,
        collections: norm.collections,
        primaryCategory: norm.primaryCategory,
        tags: norm.tags,
        available: norm.available,
        unavailableReason: norm.unavailableReason,
        importStatus,
        paperId,
      };
    });

    return {
      ok: true,
      sourceId,
      dir: snapshot.dir,
      schemaVersion: snapshot.schemaVersion,
      skippedHtmlCount: snapshot.skippedHtmlCount,
      skippedOtherCount: snapshot.skippedOtherCount,
      tree: snapshot.collectionTree,
      items,
    };
  }

  async function importSelected({
    sourceId: expectedSourceId,
    selections,
    attachmentKeys,
    background = false,
    copy = false,
    local = true,
    read = false,
  } = {}) {
    const dir = activeDir();
    const snapshot = readZoteroSnapshot(dir);
    const sourceId = computeSourceId(snapshot.dir);
    if (expectedSourceId && String(expectedSourceId) !== sourceId) {
      throw Error("Zotero 目录已变更，请先刷新列表后再导入");
    }

    const bySelection = new Map();
    const byKey = new Map();
    for (const rec of snapshot.records) {
      const norm = normalizeZoteroRecord(snapshot.dir, rec, cat);
      const selId = norm.libraryId + ":" + norm.attachmentKey;
      bySelection.set(selId, norm);
      if (!byKey.has(norm.attachmentKey)) byKey.set(norm.attachmentKey, []);
      byKey.get(norm.attachmentKey).push(norm);
    }

    const rawList =
      Array.isArray(selections) && selections.length
        ? selections
        : Array.isArray(attachmentKeys)
          ? attachmentKeys
          : [];
    if (!rawList.length) {
      throw Error("请选择至少一篇 Zotero 论文");
    }

    const requested = [];
    const seenSel = new Set();
    for (const entry of rawList) {
      if (typeof entry === "string" && entry.includes(":")) {
        const selId = entry.trim();
        if (selId && !seenSel.has(selId)) {
          seenSel.add(selId);
          requested.push({ selId, key: selId.split(":").slice(1).join(":") });
        }
      } else if (
        entry &&
        typeof entry === "object" &&
        entry.libraryId != null &&
        entry.attachmentKey
      ) {
        const selId =
          String(entry.libraryId).trim() +
          ":" +
          String(entry.attachmentKey).trim();
        if (!seenSel.has(selId)) {
          seenSel.add(selId);
          requested.push({ selId, key: String(entry.attachmentKey).trim() });
        }
      } else if (typeof entry === "string" && entry.trim()) {
        const k = entry.trim();
        const matches = byKey.get(k) || [];
        if (matches.length > 1) {
          throw Error("附件标识在多个库中重复，请重新预览后选择：" + k);
        }
        const selId =
          matches.length === 1
            ? matches[0].libraryId + ":" + matches[0].attachmentKey
            : ":" + k;
        if (!seenSel.has(selId)) {
          seenSel.add(selId);
          requested.push({ selId, key: k });
        }
      }
    }

    let imported = 0,
      reused = 0,
      skipped = 0,
      failed = 0;
    const results = [];

    for (const { selId, key } of requested) {
      const norm = bySelection.get(selId);
      if (!norm) {
        failed++;
        results.push({
          selectionId: selId,
          attachmentKey: key,
          status: "failed",
          error: "Zotero 中未找到该 PDF 附件",
        });
        continue;
      }
      if (!norm.available || !norm.filePath) {
        failed++;
        results.push({
          selectionId: selId,
          attachmentKey: key,
          title: norm.title,
          status: "failed",
          error: norm.unavailableReason || "附件不可用",
        });
        continue;
      }
      try {
        if (computeSourceId(activeDir()) !== sourceId)
          throw Error("Zotero 目录已变更");
        const prev = linkStore.getLink({
          connector: "zotero",
          sourceId,
          libraryId: norm.libraryId,
          attachmentKey: key,
        });
        const linkPaper = (paper) =>
          linkStore.upsertLink({
            connector: "zotero",
            sourceId,
            libraryId: norm.libraryId,
            attachmentKey: key,
            itemKey: norm.itemKey,
            paperId: paper.id,
            metadata:
              prev?.paperId === paper.id
                ? prev.metadata
                : {
                    title: norm.title,
                    author: norm.author,
                    year: norm.year,
                    doi: norm.doi,
                    venue: norm.venue,
                    collections: norm.collections,
                    tags: norm.tags,
                    sourceVersion: norm.sourceVersion,
                  },
          });
        const res = await importPdf({
          previousId: prev?.paperId,
          linkPaper,
          stillActive: () => computeSourceId(activeDir()) === sourceId,
          ...(background ? { askVersion: null } : {}),
          originTags: norm.tags,
          originCats: norm.collections.map((c) => c.path),
          file: norm.filePath,
          read: !!read,
          copy: copy === true,
          local: !!local,
          initialMeta: {
            title: norm.title,
            author: norm.author,
            year: norm.year,
            doi: norm.doi,
            venue: norm.venue,
            category: norm.primaryCategory,
          },
        });
        if (["已在回收站", "待确认版本", "已取消版本"].includes(res.status)) {
          skipped++;
          results.push({
            attachmentKey: key,
            title: norm.title,
            paperId: res.paper?.id,
            status: "skipped",
            reason: res.status,
          });
          continue;
        }
        if (!res.linked) linkPaper(res.paper);
        if (res.status === "成功") {
          imported++;
          results.push({
            attachmentKey: key,
            title: norm.title,
            paperId: res.paper.id,
            status: "imported",
          });
        } else {
          reused++;
          results.push({
            attachmentKey: key,
            title: norm.title,
            paperId: res.paper.id,
            status: "reused",
          });
        }
      } catch (err) {
        failed++;
        results.push({
          selectionId: selId,
          attachmentKey: key,
          title: norm.title,
          status: "failed",
          error: err.message,
        });
      }
    }

    return { imported, reused, skipped, failed, results };
  }

  return {
    id: "zotero",
    label: "Zotero",
    capabilities: ["probe", "preview", "import"],
    probe,
    status: probe,
    preview,
    importSelected,
    setDir,
    activeDir,
  };
}

module.exports = { createZoteroConnector, computeSourceId };
