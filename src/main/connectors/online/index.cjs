const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { parseIdentifier } = require("./parse.cjs");
const { resolveArxiv, resolveDoi, downloadPdf } = require("./fetch.cjs");

const TOKEN_TTL_MS = 15 * 60 * 1000;

function createOnlineConnector({
  stagingDir,
  linkStore,
  docs,
  importPdf,
  cat,
  fetchImpl = globalThis.fetch,
  allowLoopback = false,
}) {
  const pending = new Map();

  function pruneExpired() {
    const now = Date.now();
    for (const [token, entry] of pending.entries()) {
      if (entry.expiresAt <= now) pending.delete(token);
    }
  }

  function findExistingPaper(parsed, meta) {
    const link = linkStore.getLink({
      connector: "online",
      sourceId: parsed.kind,
      libraryId: "public",
      attachmentKey: parsed.canonicalId,
    });
    if (link && docs[link.paperId]) {
      return docs[link.paperId];
    }
    const doi = String(meta?.doi || (parsed.kind === "doi" ? parsed.id : ""))
      .trim()
      .toLowerCase();
    if (doi) {
      const hit = Object.values(docs).find(
        (p) => String(p.doi || "").trim().toLowerCase() === doi,
      );
      if (hit) return hit;
    }
    return null;
  }

  async function resolve(input) {
    pruneExpired();
    const parsed = parseIdentifier(input);
    const meta =
      parsed.kind === "arxiv"
        ? await resolveArxiv(parsed.id, { fetchImpl })
        : await resolveDoi(parsed.id, { fetchImpl });

    const existing = findExistingPaper(parsed, meta);
    const importStatus = existing
      ? existing.trash
        ? "trashed"
        : "imported"
      : meta.pdfAvailable
        ? "new"
        : "unavailable";

    let token = null;
    if (meta.pdfAvailable && meta.pdfUrl) {
      token = crypto.randomUUID();
      pending.set(token, {
        parsed,
        meta,
        expiresAt: Date.now() + TOKEN_TTL_MS,
      });
    }

    return {
      ok: true,
      token,
      kind: parsed.kind,
      identifier: parsed.id,
      canonicalId: parsed.canonicalId,
      title: meta.title,
      author: meta.author,
      year: meta.year,
      doi: meta.doi,
      venue: meta.venue,
      abstract: meta.abstract,
      categories: meta.categories,
      pdfAvailable: meta.pdfAvailable,
      pdfSource: meta.pdfSource,
      unavailableReason: meta.unavailableReason,
      importStatus,
      existingPaperId: existing ? existing.id : null,
    };
  }

  async function importResolved({
    token,
    category = "",
    local = true,
    read = false,
  } = {}) {
    pruneExpired();
    if (typeof token !== "string" || !pending.has(token)) {
      throw Error("解析预览已过期或无效，请重新解析后再导入");
    }
    const { parsed, meta } = pending.get(token);
    if (!meta.pdfAvailable || !meta.pdfUrl) {
      throw Error(meta.unavailableReason || "没有可下载的开放获取 PDF");
    }
    const tmpFile = path.join(stagingDir, crypto.randomUUID() + ".pdf");
    try {
      await downloadPdf(meta.pdfUrl, tmpFile, { fetchImpl, allowLoopback });
      const chosenCategory = category?.trim()
        ? (cat ? cat(category.trim()) : category.trim())
        : "待分类";
      const result = await importPdf({
        file: tmpFile,
        copy: true,
        keepSource: false,
        read: !!read,
        local: !!local,
        initialMeta: {
          title: meta.title,
          author: meta.author,
          year: meta.year,
          doi: meta.doi,
          venue: meta.venue,
          category: chosenCategory,
        },
        linkPaper: (paper) =>
          linkStore.upsertLink({
            connector: "online",
            sourceId: parsed.kind,
            libraryId: "public",
            attachmentKey: parsed.canonicalId,
            itemKey: parsed.id,
            paperId: paper.id,
            metadata: {
              kind: parsed.kind,
              identifier: parsed.id,
              title: meta.title,
              author: meta.author,
              year: meta.year,
              doi: meta.doi,
              venue: meta.venue,
              pdfSource: meta.pdfSource,
            },
          }),
      });
      pending.delete(token);
      return {
        status: result.status,
        paperId: result.paper?.id || null,
        title: result.paper?.title || meta.title,
      };
    } finally {
      await fs.promises.rm(tmpFile, { force: true }).catch(() => {});
    }
  }

  return {
    id: "online",
    label: "arXiv / DOI",
    capabilities: ["probe", "resolve", "import"],
    probe: () => ({ ok: true, sources: ["arxiv", "doi"] }),
    resolve,
    importResolved,
  };
}

module.exports = { createOnlineConnector };
