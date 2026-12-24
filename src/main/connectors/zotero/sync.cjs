const { pdfContentId } = require("../../services/sources.cjs");
const fields = ["title", "author", "year", "venue", "doi"];
function mergeFields(p, old, next) {
  const changes = {},
    conflicts = [];
  for (const f of fields) {
    if (!next[f] || next[f] === old[f] || p[f] === next[f]) continue;
    if (Object.hasOwn(old, f) && (p[f] || "") === old[f]) changes[f] = next[f];
    else conflicts.push(f);
  }
  return { changes, conflicts };
}
function covered(item, rules) {
  return item.collections.some((c) => {
    const keys = c.ancestors.map((k) => item.libraryId + ":" + k);
    return (
      keys.some((k) => rules.include.includes(k)) &&
      !keys.some((k) => rules.exclude.includes(k))
    );
  });
}
const {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} = require("node:worker_threads");
if (!isMainThread && workerData?.zoteroDir) {
  const { readZoteroSnapshot } = require("./sqlite.cjs");
  const { normalizeZoteroRecord } = require("./normalize.cjs");
  const shot = readZoteroSnapshot(workerData.zoteroDir);
  const items = shot.records.map((rec) => normalizeZoteroRecord(shot.dir, rec));
  parentPort.postMessage({ items, tree: shot.collectionTree, dir: shot.dir });
}
function scan(dir) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { zoteroDir: dir } });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => reject(Error("Zotero 检查已中止")));
  });
}
function createSync({ zotero, linkStore, docs, prefs, save, sourceId }) {
  let running, report, runningDir;
  const key = (x) => x.libraryId + ":" + x.attachmentKey;
  function options(id) {
    return prefs.zoteroScopes?.[id] || { include: [], exclude: [], skip: [] };
  }
  function check(a = {}) {
    if (running) {
      if (a.rules || a.resolve || runningDir !== zotero.activeDir())
        return running.then(() => check(a));
      return running;
    }
    runningDir = zotero.activeDir();
    running = run(a).finally(() => (running = null));
    return running;
  }
  async function run(a) {
    const dir = zotero.activeDir(),
      id = sourceId(dir);
    const verify = () => {
      if (
        sourceId(zotero.activeDir()) !== id ||
        (a.sourceId && a.sourceId !== id)
      )
        throw Error("Zotero 目录已变更，请刷新");
    };
    verify();
    const { items, tree } = await scan(dir);
    verify();
    const knownLinks = new Map(
      linkStore.listByConnector("zotero", id).map((x) => [key(x), x]),
    );
    if (
      knownLinks.size &&
      items.length &&
      !items.some((x) => {
        const link = knownLinks.get(key(x));
        return link && (!link.itemKey || link.itemKey === x.itemKey);
      })
    ) {
      report = {
        sourceId: id,
        changes: [
          {
            title: "Zotero",
            status: "库身份无法确认，已暂停自动同步，请手动导入核对",
          },
        ],
        rules: options(id),
        tree,
      };
      return report;
    }
    const old = options(id);
    let rules = old;
    if (a.rules) {
      const known = new Set(tree.map(keyForCollection));
      function keyForCollection(x) {
        return x.libraryId + ":" + x.key;
      }
      const pick = (arr) => [...new Set(arr.filter((x) => known.has(x)))];
      rules = {
        include: pick(a.rules.include),
        exclude: pick(a.rules.exclude),
        skip: [...old.skip],
      };
      const added = items.filter((x) => covered(x, rules) && !covered(x, old));
      const keys = new Set(added.map(key));
      rules.skip = rules.skip.filter((k) => !keys.has(k));
      if (!a.history) rules.skip.push(...keys);
      prefs.zoteroScopes = { ...prefs.zoteroScopes, [id]: rules };
      save();
    }
    const skip = new Set(rules.skip),
      pending = [],
      changes = [],
      links = knownLinks;
    const groups = new Map();
    for (const x of items) {
      const k = key(x),
        link = links.get(k);
      links.delete(k);
      const p = docs[link?.paperId];
      if (!p) {
        if (x.available && covered(x, rules) && !skip.has(k)) pending.push(k);
        continue;
      }
      if (link.itemKey && link.itemKey !== x.itemKey) {
        changes.push({
          key: k,
          title: x.title,
          status: "来源身份变化，请重新确认",
        });
        continue;
      }
      if (p.trash) continue;
      if (!x.available) {
        changes.push({ key: k, title: x.title, status: "附件缺失" });
        continue;
      }
      let digest;
      try {
        digest = await pdfContentId(x.filePath);
      } catch {
        changes.push({ key: k, title: x.title, status: "文件读取失败" });
        continue;
      }
      verify();
      if (digest !== p.id) {
        changes.push({ key: k, title: x.title, status: "版本变化" });
        continue;
      }
      const list = groups.get(p) || [];
      list.push({ x, link, k });
      groups.set(p, list);
    }
    for (const link of links.values())
      changes.push({
        key: key(link),
        title: link.metadata.title,
        status: "来源已移除",
      });
    verify();
    for (const [p, rows] of groups) {
      const next = {
        ...p,
        sources: [
          ...new Set([...(p.sources || []), ...rows.map((r) => r.x.filePath)]),
        ],
      };
      const tags = new Set(),
        cats = new Set(),
        updates = [];
      for (const { x, link, k } of rows) {
        const { changes: fieldsChanged, conflicts } = mergeFields(
          next,
          link.metadata,
          x,
        );
        Object.assign(next, fieldsChanged);
        const meta = {
          ...link.metadata,
          collections: x.collections,
          tags: x.tags,
          sourceVersion: x.sourceVersion,
        };
        for (const field of fields) {
          if (!x[field]) continue;
          if (conflicts.includes(field)) {
            const resolution = a.resolve;
            if (
              resolution?.key === k &&
              resolution.field === field &&
              resolution.value === x[field] &&
              resolution.local === next[field]
            ) {
              if (resolution.useSource) next[field] = x[field];
            } else {
              changes.push({
                key: k,
                title: x.title,
                status: "题录冲突",
                field,
                value: x[field],
                local: next[field],
              });
              continue;
            }
          }
          meta[field] = x[field];
        }
        for (const tag of x.tags) tags.add(tag);
        for (const c of x.collections) cats.add(c.path);
        if (JSON.stringify(meta) !== JSON.stringify(link.metadata))
          updates.push({ ...link, metadata: meta });
      }
      next.zoteroTags = [...tags];
      next.zoteroCollections = [...cats];
      if (
        updates.length ||
        next.sources.length !== (p.sources || []).length ||
        JSON.stringify(next.zoteroTags) !== JSON.stringify(p.zoteroTags) ||
        JSON.stringify(next.zoteroCollections) !==
          JSON.stringify(p.zoteroCollections)
      ) {
        save(next, undefined, () =>
          updates.forEach((l) => linkStore.upsertLink(l)),
        );
        Object.assign(p, next);
      }
    }
    if (pending.length) {
      const result = await zotero.importSelected({
        sourceId: id,
        selections: pending,
        local: true,
        background: true,
      });
      verify();
      for (const x of result.results)
        if (x.status === "failed" || x.status === "skipped")
          changes.push({ title: x.title, status: x.error || x.reason });
    }
    report = {
      sourceId: id,
      changes,
      rules: { include: rules.include, exclude: rules.exclude },
      tree,
    };
    return report;
  }
  return {
    check,
    get busy() {
      return !!running;
    },
    get report() {
      return report;
    },
  };
}
module.exports = { mergeFields, covered, createSync };
