const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { parseIdentifier } = require("./parse.cjs");
const { resolveArxiv, resolveDoi, downloadPdf } = require("./fetch.cjs");

const CONNECTOR_ID = "online";
const TOKEN_TTL_MS = 15 * 60 * 1000;
const DEFAULT_MAX_PENDING = 64;
const DEFAULT_OVERALL_TIMEOUT_MS = 90 * 1000;

function createOnlineConnector({
  stagingDir,
  linkStore,
  docs,
  importPdf,
  cat,
  fetchImpl,
  lookupImpl,
  httpsRequestImpl,
  httpRequestImpl,
  allowLoopback = false,
  now = () => Date.now(),
  maxPending = DEFAULT_MAX_PENDING,
  overallTimeoutMs = DEFAULT_OVERALL_TIMEOUT_MS,
}) {
  const pending = new Map();

  function pruneExpired() {
    const t = now();
    for (const [k, v] of pending) {
      if (v.state !== "importing" && v.expiresAt <= t) pending.delete(k);
    }
  }

  function evictOneIdle() {
    for (const [k, v] of pending) {
      if (v.state !== "importing") {
        pending.delete(k);
        return true;
      }
    }
    return false;
  }

  function cleanupStaleStaging() {
    if (!stagingDir || !fs.existsSync(stagingDir)) return;
    try {
      for (const name of fs.readdirSync(stagingDir)) {
        if (!name.endsWith(".pdf")) continue;
        try {
          fs.unlinkSync(path.join(stagingDir, name));
        } catch {}
      }
    } catch {}
  }

  function findExistingPaper(parsed, meta) {
    const link = linkStore.getLink({
      connector: CONNECTOR_ID,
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
      const byDoi = Object.values(docs).find(
        (p) => String(p.doi || "").trim().toLowerCase() === doi,
      );
      if (byDoi) return byDoi;
    }
    return null;
  }

  async function resolve(rawInput) {
    pruneExpired();
    const parsed = parseIdentifier(rawInput);
    const transportOpts = {
      fetchImpl,
      lookupImpl,
      httpsRequestImpl,
      httpRequestImpl,
      allowLoopback,
    };
    const meta =
      parsed.kind === "arxiv"
        ? await resolveArxiv(parsed.id, transportOpts)
        : await resolveDoi(parsed.id, transportOpts);

    const existing = findExistingPaper(parsed, meta);
    const importStatus = existing
      ? existing.trash
        ? "trashed"
        : "imported"
      : meta.pdfAvailable
        ? "new"
        : "unavailable";

    let token = null;
    if (meta.pdfAvailable && (meta.pdfUrl || meta.pdfCandidates?.length)) {
      while (pending.size >= maxPending) {
        pruneExpired();
        if (pending.size < maxPending) break;
        if (!evictOneIdle()) {
          throw Error("当前正在导入的任务过多，请稍候再试");
        }
      }
      token = randomUUID();
      pending.set(token, {
        parsed,
        meta,
        state: "ready",
        expiresAt: now() + TOKEN_TTL_MS,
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

  async function downloadFromCandidates(meta, tmpFile) {
    const candidates =
      Array.isArray(meta.pdfCandidates) && meta.pdfCandidates.length
        ? meta.pdfCandidates
        : meta.pdfUrl
          ? [{ url: meta.pdfUrl, source: meta.pdfSource || "" }]
          : [];
    if (!candidates.length) {
      throw Error(meta.unavailableReason || "没有可下载的开放获取 PDF");
    }
    const deadline = now() + overallTimeoutMs;
    let lastErr;
    for (const candidate of candidates) {
      const remaining = deadline - now();
      if (remaining <= 0) {
        throw Error("PDF 下载总耗时超限，请稍后重试");
      }
      try {
        await downloadPdf(candidate.url, tmpFile, {
          fetchImpl,
          lookupImpl,
          httpsRequestImpl,
          httpRequestImpl,
          allowLoopback,
          timeoutMs: Math.min(30000, remaining),
        });
        return candidate.source || meta.pdfSource || "";
      } catch (err) {
        lastErr = err;
        if (err.localFs) {
          throw err;
        }
        // Never retry past explicit publisher auth/paywall blocks (401/403)
        if (err.httpStatus === 401 || err.httpStatus === 403) {
          throw Error("目标出版商拒绝访问该 PDF（可能需要订阅权限），请手动下载后本地导入");
        }
        if (deadline - now() <= 0) {
          throw Error("PDF 下载总耗时超限，请稍后重试");
        }
      }
    }
    throw lastErr || Error("PDF 下载失败");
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
    const entry = pending.get(token);
    if (entry.state === "importing") {
      throw Error("该论文正在导入中，请勿重复提交");
    }
    if (entry.expiresAt <= now()) {
      pending.delete(token);
      throw Error("解析预览已过期或无效，请重新解析后再导入");
    }
    const { parsed, meta } = entry;
    if (!meta.pdfAvailable || (!meta.pdfUrl && !meta.pdfCandidates?.length)) {
      throw Error(meta.unavailableReason || "没有可下载的开放获取 PDF");
    }

    // Synchronously reserve token before any await to prevent concurrent double-consumption
    entry.state = "importing";

    fs.mkdirSync(stagingDir, { recursive: true });
    const tmpFile = path.join(stagingDir, `${randomUUID()}.pdf`);
    try {
      const actualPdfSource = await downloadFromCandidates(meta, tmpFile);
      const chosenCategory = category?.trim()
        ? (cat ? cat(category.trim()) : category.trim())
        : "待分类";
      const res = await importPdf({
        file: tmpFile,
        local: !!local,
        read: !!read,
        copy: true,
        keepSource: false,
        initialMeta: {
          title: meta.title,
          author: meta.author,
          year: meta.year,
          doi: meta.doi,
          venue: meta.venue,
          abstract: meta.abstract,
          category: chosenCategory,
        },
        linkPaper: (paper) =>
          linkStore.upsertLink({
            connector: CONNECTOR_ID,
            sourceId: parsed.kind,
            libraryId: "public",
            attachmentKey: parsed.canonicalId,
            itemKey: parsed.id,
            paperId: paper.id,
            metadata: {
              kind: parsed.kind,
              identifier: parsed.id,
              canonicalId: parsed.canonicalId,
              title: meta.title,
              author: meta.author,
              year: meta.year,
              doi: meta.doi,
              venue: meta.venue,
              pdfSource: actualPdfSource,
            },
          }),
      });
      if (!res?.paper?.id) {
        throw Error("导入未能生成有效文献记录");
      }
      pending.delete(token);
      return {
        status: res.status,
        paperId: res.paper.id,
        title: docs[res.paper.id]?.title || res.paper.title || meta.title,
      };
    } catch (err) {
      if (pending.get(token) === entry) {
        if (entry.expiresAt > now()) {
          entry.state = "ready";
        } else {
          pending.delete(token);
        }
      }
      throw err;
    } finally {
      await fs.promises.rm(tmpFile, { force: true }).catch(() => {});
    }
  }

  return {
    id: CONNECTOR_ID,
    label: "arXiv / DOI",
    capabilities: ["probe", "resolve", "import"],
    probe: () => ({ ok: true, sources: ["arxiv", "doi"] }),
    resolve,
    importResolved,
    cleanupStaleStaging,
    _pendingSize: () => pending.size,
  };
}

module.exports = { createOnlineConnector, CONNECTOR_ID };
