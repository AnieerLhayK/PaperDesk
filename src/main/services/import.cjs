const { publish, inside } = require("./sources.cjs");
let imports = Promise.resolve();
function importPdfWithResult(options) {
  const next = imports.then(() => runImport(options));
  imports = next.catch(() => {});
  return next;
}
async function runImport({
  linkPaper,
  stillActive,
  originTags,
  originCats,
  confirmVersion,
  askVersion,
  previousId,
  copy = false,
  keepSource = true,
  rollback,
  file,
  pdfDir,
  docs,
  readPaper,
  folders,
  schedule,
  save,
  pump,
  read = false,
  local = false,
  profile = "default",
  initialMeta = null,
}) {
  if (!keepSource && !copy)
    throw Error("keepSource=false 需要同时启用 copy=true");
  const source = readPaper.source && (await readPaper.source(file));
  if (source && inside(pdfDir, source.file)) throw Error("请选择库外 PDF");
  const item =
    (source && docs[source.id]) ||
    (await readPaper(file, pdfDir, source ? { profile, source } : { profile }));
  const previous =
    source &&
    (docs[previousId] ||
      Object.values(docs)
        .filter((x) =>
          x.sources?.some(
            (f) => require("node:path").relative(f, source.file) === "",
          ),
        )
        .sort((a, b) => (b.versionNumber || 1) - (a.versionNumber || 1))[0]);
  let revision;
  if (previous && previous.id !== item.id && !previous.trash && !item.trash) {
    const group = previous.versionGroup || previous.id;
    const sameGroup = (item.versionGroup || item.id) === group;
    if (
      sameGroup &&
      !linkPaper &&
      !previousId &&
      item.sources?.includes(source.file)
    )
      return { status: "重复", paper: item };

    const token = previous.id + ":" + item.id;
    if (confirmVersion !== token) {
      if (!askVersion) return { status: "待确认版本", token };
      if (!(await askVersion(previous, item)))
        return { status: "已取消版本", paper: previous };
    }
    if ((await readPaper.source(file)).id !== item.id)
      throw Error("文件再次变化，请重试");
    if (!sameGroup) {
      if (
        item.previousId ||
        Object.values(docs).some((x) => x.versionGroup === item.id)
      )
        throw Error("目标已经属于另一版本组，请保留两个版本组并手动核对");
      revision = {
        previousId: previous.id,
        versionGroup: group,
        versionNumber:
          1 +
          Math.max(
            ...Object.values(docs)
              .filter((x) => (x.versionGroup || x.id) === group)
              .map((x) => x.versionNumber || 1),
          ),
      };
    }
  }
  function origin(p) {
    if (!originTags) return {};
    return {
      zoteroTags: [...new Set([...(p.zoteroTags || []), ...originTags])],
      zoteroCollections: [
        ...new Set([...(p.zoteroCollections || []), ...originCats]),
      ],
    };
  }
  let linked = false;
  function commit(p) {
    if (stillActive && !stillActive()) throw Error("Zotero 目录已变更");
    save(p, undefined, () => {
      if (linkPaper) {
        linkPaper(p);
        linked = true;
      }
    });
  }
  if (docs[item.id]) {
    const p = docs[item.id];
    const shouldAddSource = Boolean(
      keepSource && source && !p.sources?.includes(source.file),
    );
    const shouldPromoteOwned = Boolean(copy && p.owned === false && source);
    if (
      !p.trash &&
      (revision || p.missing || linkPaper || shouldAddSource || shouldPromoteOwned)
    ) {
      let promoted;
      if (shouldPromoteOwned) promoted = await publish(pdfDir, source);
      try {
        const next = { ...p, ...origin(p), ...revision, missing: false };
        if (shouldPromoteOwned) next.owned = true;
        if (shouldAddSource)
          next.sources = [...new Set([...(p.sources || []), source.file])];
        commit(next);
        Object.assign(p, next);
      } catch (err) {
        if (promoted)
          await require("node:fs").promises.rm(promoted, { force: true });
        throw err;
      }
    }
    return { status: p.trash ? "已在回收站" : "重复", paper: p, linked };
  }
  Object.assign(item, origin(item), revision);
  if (initialMeta && typeof initialMeta === "object") {
    for (const key of ["title", "author", "year", "doi", "venue"]) {
      const value =
        typeof initialMeta[key] === "string" ? initialMeta[key].trim() : "";
      if (value) item[key] = value;
    }
    if (
      typeof initialMeta.category === "string" &&
      initialMeta.category.trim()
    ) {
      item.category = initialMeta.category.trim();
    }
  }
  if (item.previousId) {
    item.category = previous.category;
    item.tags = [...(previous.tags || [])];
    item.tagsManual = true;
    item.manual = true;
  }
  item.status = read ? 2 : 0;
  item.local = !!local;
  let created;
  if (source) {
    item.sources = keepSource ? [source.file] : [];
    item.owned = !!copy;
    if (copy) created = await publish(pdfDir, source);
  }
  try {
    folders(item.category);
    if (!item.local) schedule(item);
    commit(item);
    docs[item.id] = item;
  } catch (err) {
    rollback?.(item.id);
    if (created) await require("node:fs").promises.rm(created, { force: true });
    throw err;
  }
  pump();
  return { status: "成功", paper: item, linked };
}

async function importPdfFile(options) {
  const { status } = await importPdfWithResult(options);
  return status;
}

module.exports = { importPdfFile, importPdfWithResult };
