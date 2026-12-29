const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const PDF_MAGIC = Buffer.from("%PDF-");
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const USER_AGENT = "PaperDesk/1.0 (local research workbench)";

function decodeXml(text) {
  return String(text || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function stripTags(html) {
  return decodeXml(String(html || "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local"))
    return true;
  const ipVer = net.isIP(h);
  if (ipVer === 4) {
    const parts = h.split(".").map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    return false;
  }
  if (ipVer === 6) {
    if (h === "::1" || h === "::" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd"))
      return true;
    return false;
  }
  return false;
}

function validateDownloadUrl(rawUrl, { allowLoopback = false } = {}) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw Error("无效的 PDF 下载地址");
  }
  const allowedProtocol = allowLoopback
    ? u.protocol === "https:" || u.protocol === "http:"
    : u.protocol === "https:";
  if (!allowedProtocol || u.username || u.password) {
    throw Error("仅允许不含凭据的 HTTPS PDF 地址");
  }
  if (!allowLoopback && isPrivateOrLoopbackHost(u.hostname)) {
    throw Error("已阻止访问内网或回环地址");
  }
  return u.href;
}

function parseArxivAtom(xml, fallbackId) {
  const entryMatch = String(xml || "").match(/<entry\b[\s\S]*?<\/entry>/i);
  if (!entryMatch) throw Error("arXiv 未找到该论文记录：" + fallbackId);
  const entry = entryMatch[0];
  const tagText = (tag) => {
    const m = entry.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
    return m ? decodeXml(m[1]).replace(/\s+/g, " ").trim() : "";
  };
  const title = tagText("title");
  if (!title || /^Error$/i.test(title)) {
    throw Error("arXiv 未找到该论文记录：" + fallbackId);
  }
  const authors = [...entry.matchAll(/<author\b[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi)]
    .map((m) => decodeXml(m[1]).replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const published = tagText("published");
  const year = published.match(/\b(19\d{2}|20\d{2})\b/)?.[1] || "";
  const doi = tagText("arxiv:doi");
  const venue = tagText("arxiv:journal_ref") || "arXiv";
  const abstract = tagText("summary");
  const categories = [...entry.matchAll(/<category\b[^>]*\bterm="([^"]+)"/gi)]
    .map((m) => m[1])
    .filter(Boolean);
  const pdfLinkMatch = entry.match(/<link\b[^>]*title="pdf"[^>]*href="([^"]+)"/i) ||
    entry.match(/<link\b[^>]*href="([^"]+)"[^>]*title="pdf"/i);
  let pdfUrl = pdfLinkMatch ? decodeXml(pdfLinkMatch[1]) : `https://arxiv.org/pdf/${fallbackId}.pdf`;
  if (pdfUrl.startsWith("http://arxiv.org/")) {
    pdfUrl = "https://" + pdfUrl.slice("http://".length);
  }
  return {
    title,
    author: authors.join(", "),
    year,
    doi,
    venue,
    abstract,
    categories,
    pdfAvailable: true,
    pdfUrl,
    pdfSource: "arXiv",
    unavailableReason: "",
  };
}

async function resolveArxiv(id, { fetchImpl = globalThis.fetch, signal } = {}) {
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`;
  const res = await fetchImpl(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: signal || AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw Error(`arXiv 查询失败（HTTP ${res.status}）`);
  }
  const xml = await res.text();
  return parseArxivAtom(xml, id);
}

function extractCrossrefYear(msg) {
  for (const key of ["published-print", "published-online", "issued", "created"]) {
    const y = msg?.[key]?.["date-parts"]?.[0]?.[0];
    if (Number.isInteger(y) && y >= 1900 && y <= 2100) return String(y);
  }
  return "";
}

function pickCrossrefPdf(msg) {
  const links = Array.isArray(msg?.link) ? msg.link : [];
  for (const link of links) {
    if (
      typeof link?.URL === "string" &&
      link.URL.startsWith("https://") &&
      String(link["content-type"] || "").toLowerCase().includes("pdf")
    ) {
      return link.URL;
    }
  }
  return null;
}

async function findOpenAlexPdf(doi, { fetchImpl = globalThis.fetch, signal } = {}) {
  try {
    const url = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`;
    const res = await fetchImpl(url, {
      headers: { "User-Agent": USER_AGENT },
      signal: signal || AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const candidates = [
      data?.best_oa_location?.pdf_url,
      data?.primary_location?.pdf_url,
      data?.open_access?.oa_url,
    ];
    for (const c of candidates) {
      if (typeof c === "string" && c.startsWith("https://")) {
        return { pdfUrl: c, pdfSource: "OpenAlex OA" };
      }
    }
  } catch {}
  return null;
}

async function resolveDoi(doi, { fetchImpl = globalThis.fetch, signal } = {}) {
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
  const res = await fetchImpl(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: signal || AbortSignal.timeout(15000),
  });
  if (res.status === 404) {
    throw Error("Crossref 未找到该 DOI：" + doi);
  }
  if (!res.ok) {
    throw Error(`DOI 查询失败（HTTP ${res.status}）`);
  }
  const payload = await res.json();
  const msg = payload?.message || {};
  const title = stripTags(Array.isArray(msg.title) ? msg.title[0] : msg.title);
  if (!title) throw Error("Crossref 返回了不完整的题录信息");
  const authors = (Array.isArray(msg.author) ? msg.author : [])
    .map((a) => [a.given, a.family].filter(Boolean).join(" ").trim() || String(a.name || "").trim())
    .filter(Boolean);
  const year = extractCrossrefYear(msg);
  const venue = stripTags(
    Array.isArray(msg["container-title"]) ? msg["container-title"][0] : msg["container-title"],
  );
  const abstract = stripTags(msg.abstract);

  let pdfUrl = pickCrossrefPdf(msg);
  let pdfSource = pdfUrl ? "Crossref" : "";
  if (!pdfUrl) {
    const oa = await findOpenAlexPdf(doi, { fetchImpl, signal });
    if (oa) {
      pdfUrl = oa.pdfUrl;
      pdfSource = oa.pdfSource;
    }
  }

  return {
    title,
    author: authors.join(", "),
    year,
    doi: String(msg.DOI || doi).trim(),
    venue,
    abstract,
    categories: [],
    pdfAvailable: Boolean(pdfUrl),
    pdfUrl,
    pdfSource,
    unavailableReason: pdfUrl
      ? ""
      : "未找到合法开放获取 PDF（该论文可能受出版商付费墙保护），请下载后通过「添加论文」本地导入",
  };
}

async function downloadPdf(rawUrl, destFile, { fetchImpl = globalThis.fetch, allowLoopback = false, maxBytes = MAX_PDF_BYTES, signal } = {}) {
  let currentUrl = validateDownloadUrl(rawUrl, { allowLoopback });
  let res;
  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    res = await fetchImpl(currentUrl, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/pdf,*/*" },
      redirect: "manual",
      signal: signal || AbortSignal.timeout(30000),
    });
    if (res.status >= 300 && res.status < 400 && res.headers?.get?.("location")) {
      if (hops === MAX_REDIRECTS) throw Error("PDF 下载重定向次数过多");
      const next = new URL(res.headers.get("location"), currentUrl).href;
      currentUrl = validateDownloadUrl(next, { allowLoopback });
      continue;
    }
    break;
  }
  if (!res || !res.ok) {
    throw Error(`PDF 下载失败（HTTP ${res?.status || "未知"}）`);
  }
  const contentLength = Number(res.headers?.get?.("content-length") || 0);
  if (contentLength > maxBytes) {
    throw Error("PDF 文件体积超过 100 MB 上限");
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) {
    throw Error("PDF 文件体积超过 100 MB 上限");
  }
  if (buf.length < PDF_MAGIC.length || !buf.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
    throw Error("下载内容不是有效的 PDF 文件（可能被重定向到了登录页或付费墙）");
  }
  fs.mkdirSync(path.dirname(destFile), { recursive: true });
  await fs.promises.writeFile(destFile, buf);
  return { file: destFile, bytes: buf.length, finalUrl: currentUrl };
}

module.exports = {
  parseArxivAtom,
  resolveArxiv,
  resolveDoi,
  downloadPdf,
  validateDownloadUrl,
};
