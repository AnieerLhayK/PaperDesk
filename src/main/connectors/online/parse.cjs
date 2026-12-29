const NEW_ARXIV_RE = /^(\d{4}\.\d{4,5})(v\d+)?$/i;
const OLD_ARXIV_RE = /^([a-z-]+(?:\.[a-z-]+)?\/\d{7})(v\d+)?$/i;
const DOI_RE = /^10\.\d{4,9}\/[^\s]+$/;
const ARXIV_DOI_PREFIX = /^10\.48550\/arxiv\.(.+)$/i;

function normalizeArxivId(raw) {
  let s = String(raw || "").trim();
  s = s.replace(/^arxiv:\s*/i, "");
  s = s.replace(/\.pdf$/i, "");
  s = s.replace(/[.,;)\]]+$/, "");
  const newMatch = s.match(NEW_ARXIV_RE);
  if (newMatch) {
    const baseId = newMatch[1];
    const ver = newMatch[2] ? newMatch[2].toLowerCase() : "";
    const id = baseId + ver;
    return { kind: "arxiv", id, baseId, canonicalId: "arxiv:" + id };
  }
  const oldMatch = s.match(OLD_ARXIV_RE);
  if (oldMatch) {
    const baseId = oldMatch[1].toLowerCase();
    const ver = oldMatch[2] ? oldMatch[2].toLowerCase() : "";
    const id = baseId + ver;
    return { kind: "arxiv", id, baseId, canonicalId: "arxiv:" + id };
  }
  return null;
}

function normalizeDoi(raw) {
  let s = String(raw || "").trim();
  s = s.replace(/^doi:\s*/i, "");
  s = s.replace(/[.,;)\]]+$/, "");
  if (!DOI_RE.test(s)) return null;
  const arxivDoi = s.match(ARXIV_DOI_PREFIX);
  if (arxivDoi) {
    const parsedArxiv = normalizeArxivId(arxivDoi[1]);
    if (parsedArxiv) return parsedArxiv;
  }
  return {
    kind: "doi",
    id: s,
    canonicalId: "doi:" + s.toLowerCase(),
  };
}

function parseIdentifier(input) {
  const text = String(input || "").trim();
  if (!text) {
    throw Error("请输入 arXiv ID/链接 或 DOI");
  }

  // Try URL forms first
  if (/^https?:\/\//i.test(text)) {
    let url;
    try {
      url = new URL(text);
    } catch {
      throw Error("链接格式无效，请输入有效的 arXiv 链接或 DOI");
    }
    const host = url.hostname.toLowerCase();
    if (host === "arxiv.org" || host === "www.arxiv.org" || host === "export.arxiv.org") {
      const m = url.pathname.match(/^\/(?:abs|pdf|html|e-print)\/(.+?)(?:\.pdf)?\/?$/i);
      if (m) {
        const parsed = normalizeArxivId(decodeURIComponent(m[1]));
        if (parsed) return parsed;
      }
      throw Error("未能从该 arXiv 链接中识别论文编号");
    }
    if (host === "doi.org" || host === "dx.doi.org") {
      const rawDoi = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
      const parsed = normalizeDoi(rawDoi);
      if (parsed) return parsed;
      throw Error("未能从该 DOI 链接中识别有效 DOI");
    }
    throw Error("仅支持 arXiv 链接（arxiv.org）或 DOI 链接（doi.org）");
  }

  const arxiv = normalizeArxivId(text);
  if (arxiv) return arxiv;

  const doi = normalizeDoi(text);
  if (doi) return doi;

  throw Error("请输入有效的 arXiv ID/链接 或 DOI（例如 2501.01234 或 10.1145/...）");
}

module.exports = { parseIdentifier, normalizeArxivId, normalizeDoi };
