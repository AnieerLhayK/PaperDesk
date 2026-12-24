const path = require("node:path");
const { resolveStoredPdfPath } = require("./sqlite.cjs");

function formatCreator(c) {
  if (c.fieldMode === 1) return String(c.lastName || "").trim();
  const first = String(c.firstName || "").trim();
  const last = String(c.lastName || "").trim();
  return [first, last].filter(Boolean).join(" ").trim();
}

function extractYear(dateStr) {
  const match = String(dateStr || "").match(/\b(19\d{2}|20\d{2})\b/);
  return match ? match[1] : "";
}

function normalizeCategory(raw) {
  return (
    String(raw || "")
      .split(/[\\/]/)
      .map((s) => s.trim().slice(0, 55))
      .filter(Boolean)
      .slice(0, 7)
      .join("/") || "待分类"
  );
}

function normalizeZoteroRecord(zoteroDir, record, catFn = normalizeCategory) {
  const f = record.fields || {};
  const resolved = resolveStoredPdfPath(
    zoteroDir,
    record.attachmentKey,
    record.rawPath,
  );
  const rawName =
    typeof record.rawPath === "string" && record.rawPath.startsWith("storage:")
      ? path.basename(record.rawPath.slice("storage:".length), ".pdf")
      : "";
  const title = String(
    f.title || record.attachmentTitle || rawName || record.attachmentKey,
  ).trim();
  const author = (record.creators || [])
    .map(formatCreator)
    .filter(Boolean)
    .join(", ");
  const year = extractYear(f.date);
  const doi = String(f.DOI || "").trim();
  const venue = String(
    f.publicationTitle ||
      f.proceedingsTitle ||
      f.conferenceName ||
      f.bookTitle ||
      "",
  ).trim();

  const seenCols = new Map();
  for (const col of record.collections || []) {
    if (col?.key && col?.path && !seenCols.has(col.key)) {
      seenCols.set(col.key, {
        key: String(col.key),
        path: String(col.path),
        ancestors: col.ancestors || [col.key],
      });
    }
  }
  const collections = [...seenCols.values()].sort((a, b) =>
    a.path.localeCompare(b.path, "zh-CN"),
  );
  const primaryCategory = collections.length
    ? catFn(collections[0].path)
    : "待分类";

  const tags = [
    ...new Set(
      (record.tags || []).map((t) => String(t).trim()).filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b, "zh-CN"));

  return {
    attachmentKey: String(record.attachmentKey),
    itemKey: record.parentItemKey ? String(record.parentItemKey) : null,
    libraryId: String(record.libraryId ?? "1"),
    sourceVersion: Number(
      record.parentVersion ?? record.attachmentVersion ?? 0,
    ),
    title,
    author,
    year,
    doi,
    venue,
    collections,
    primaryCategory,
    tags,
    filePath: resolved.ok ? resolved.filePath : null,
    available: resolved.ok,
    unavailableReason: resolved.ok ? "" : resolved.reason,
  };
}

module.exports = { normalizeZoteroRecord, normalizeCategory };
