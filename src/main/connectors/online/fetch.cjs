const dns = require("node:dns");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");

const PDF_MAGIC = Buffer.from("%PDF-");
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const MAX_METADATA_BYTES = 5 * 1024 * 1024;
const MAX_PDF_CANDIDATES = 6;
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

function isNonPublicIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function expandIpv6(ip) {
  const lower = ip.toLowerCase().split("%")[0];
  const v4Match = lower.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  let normalized = lower;
  if (v4Match) {
    const octets = v4Match[2].split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = v4Match[1] + hi + ":" + lo;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => parseInt(g, 16));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

function isNonPublicIp(rawIp) {
  const ip = String(rawIp || "").trim().replace(/^\[|\]$/g, "");
  const ver = net.isIP(ip);
  if (ver === 4) return isNonPublicIpv4(ip);
  if (ver === 6) {
    const g = expandIpv6(ip);
    if (!g) return true;
    const allZero = g.every((n) => n === 0);
    if (allZero) return true; // ::
    if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return true; // ::1
    if (g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff) {
      const a = (g[6] >> 8) & 0xff,
        b = g[6] & 0xff,
        c = (g[7] >> 8) & 0xff,
        d = g[7] & 0xff;
      return isNonPublicIpv4(`${a}.${b}.${c}.${d}`);
    }
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 doc
    return false;
  }
  return true;
}

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local"))
    return true;
  if (net.isIP(h)) return isNonPublicIp(h);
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

async function resolvePublicAddresses(
  hostname,
  { allowLoopback = false, lookupImpl = dns.promises.lookup } = {},
) {
  const host = String(hostname || "").replace(/^\[|\]$/g, "");
  if (!allowLoopback && isPrivateOrLoopbackHost(host)) {
    throw Error("已阻止访问内网或回环地址");
  }
  const ipVer = net.isIP(host);
  if (ipVer) {
    if (!allowLoopback && isNonPublicIp(host)) {
      throw Error("已阻止访问内网或回环地址");
    }
    return [{ address: host, family: ipVer }];
  }
  const fn = lookupImpl || dns.promises.lookup;
  let records;
  try {
    records = await fn(host, { all: true });
  } catch {
    throw Error("无法解析目标主机域名：" + host);
  }
  if (!Array.isArray(records) || !records.length) {
    throw Error("无法解析目标主机域名：" + host);
  }
  const validated = [];
  for (const rec of records) {
    const addr = String(rec?.address || "").trim();
    const fam = rec?.family || net.isIP(addr);
    if (!addr || !fam) continue;
    if (!allowLoopback && isNonPublicIp(addr)) {
      throw Error("目标域名解析到了内网或回环地址，已阻止访问");
    }
    validated.push({ address: addr, family: fam });
  }
  if (!validated.length) {
    throw Error("无法解析目标主机域名：" + host);
  }
  return validated;
}

async function assertPublicHost(
  rawUrl,
  { allowLoopback = false, lookupImpl = dns.promises.lookup } = {},
) {
  const href = validateDownloadUrl(rawUrl, { allowLoopback });
  if (allowLoopback) return href;
  const host = new URL(href).hostname;
  await resolvePublicAddresses(host, { allowLoopback, lookupImpl });
  return href;
}

function createSafeLookup({ allowLoopback = false, lookupImpl = dns.promises.lookup } = {}) {
  return function safeLookup(hostname, options, cb) {
    let opts = options;
    let callback = cb;
    if (typeof opts === "function") {
      callback = opts;
      opts = {};
    } else if (typeof opts === "number") {
      opts = { family: opts };
    }
    opts = opts || {};
    resolvePublicAddresses(hostname, { allowLoopback, lookupImpl })
      .then((records) => {
        const fam = opts.family === 4 || opts.family === 6 ? opts.family : 0;
        const filtered = fam ? records.filter((r) => r.family === fam) : records;
        if (!filtered.length) {
          callback(Error("无法解析目标主机域名：" + hostname));
          return;
        }
        if (opts.all) {
          callback(null, filtered);
        } else {
          callback(null, filtered[0].address, filtered[0].family);
        }
      })
      .catch((err) => callback(err));
  };
}

function cancelResponse(res) {
  if (!res) return;
  try {
    if (typeof res.cancel === "function") {
      res.cancel();
      return;
    }
    if (res.body && typeof res.body.cancel === "function") {
      Promise.resolve(res.body.cancel()).catch(() => {});
      return;
    }
    if (res.body && typeof res.body.destroy === "function") {
      res.body.destroy();
      return;
    }
    if (typeof res.destroy === "function") {
      res.destroy();
    }
  } catch {}
}

function combineSignals(signal, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(Math.max(1, timeoutMs || 15000));
  if (!signal) return timeoutSignal;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([signal, timeoutSignal]);
  }
  const ac = new AbortController();
  const abortWith = (s) => {
    if (!ac.signal.aborted) ac.abort(s.reason);
  };
  if (signal.aborted) abortWith(signal);
  else signal.addEventListener("abort", () => abortWith(signal), { once: true });
  timeoutSignal.addEventListener("abort", () => abortWith(timeoutSignal), { once: true });
  return ac.signal;
}

function pinnedRequest(
  href,
  {
    headers = {},
    signal,
    allowLoopback = false,
    lookupImpl = dns.promises.lookup,
    httpsRequestImpl = https.request,
    httpRequestImpl = http.request,
  } = {},
) {
  const u = new URL(href);
  const isHttps = u.protocol === "https:";
  if (!isHttps && !allowLoopback) {
    return Promise.reject(Error("仅允许不含凭据的 HTTPS PDF 地址"));
  }
  const requestFn = isHttps ? httpsRequestImpl : httpRequestImpl;
  const safeLookup = createSafeLookup({ allowLoopback, lookupImpl });

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || Error("请求已取消"));
      return;
    }
    const reqOpts = {
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || undefined,
      path: u.pathname + u.search,
      method: "GET",
      headers,
      lookup: safeLookup,
      signal,
    };
    if (isHttps) {
      reqOpts.servername = u.hostname;
    }

    let settled = false;
    const req = requestFn(reqOpts, (res) => {
      if (settled) {
        res.destroy();
        return;
      }
      settled = true;
      const status = res.statusCode || 0;
      resolve({
        status,
        ok: status >= 200 && status < 300,
        headers: {
          get(name) {
            const val = res.headers?.[String(name || "").toLowerCase()];
            if (Array.isArray(val)) return val.join(", ");
            return val == null ? null : String(val);
          },
        },
        body: res,
        cancel() {
          res.destroy();
        },
      });
    });

    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    req.end();
  });
}

async function fetchWithSafeRedirects(
  rawUrl,
  {
    fetchImpl = null,
    lookupImpl = dns.promises.lookup,
    httpsRequestImpl = https.request,
    httpRequestImpl = http.request,
    allowLoopback = false,
    headers = {},
    timeoutMs = 15000,
    signal,
  } = {},
) {
  let currentUrl = validateDownloadUrl(rawUrl, { allowLoopback });
  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    const effectiveSignal = combineSignals(signal, timeoutMs);
    let res;
    if (fetchImpl) {
      currentUrl = await assertPublicHost(currentUrl, { allowLoopback, lookupImpl });
      res = await fetchImpl(currentUrl, {
        headers,
        redirect: "manual",
        signal: effectiveSignal,
      });
    } else {
      res = await pinnedRequest(currentUrl, {
        headers,
        signal: effectiveSignal,
        allowLoopback,
        lookupImpl,
        httpsRequestImpl,
        httpRequestImpl,
      });
    }
    if (res.status >= 300 && res.status < 400 && res.headers?.get?.("location")) {
      const location = res.headers.get("location");
      cancelResponse(res);
      if (hops === MAX_REDIRECTS) throw Error("网络请求重定向次数过多");
      const next = new URL(location, currentUrl).href;
      currentUrl = validateDownloadUrl(next, { allowLoopback });
      continue;
    }
    return { res, finalUrl: currentUrl };
  }
  throw Error("网络请求重定向次数过多");
}

async function* iterateResponseBody(res) {
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value?.byteLength) yield Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      }
    } finally {
      try {
        await reader.cancel();
      } catch {}
    }
    return;
  }
  if (res.body && typeof res.body[Symbol.asyncIterator] === "function") {
    for await (const chunk of res.body) {
      if (chunk?.length) yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    }
    return;
  }
  if (typeof res.arrayBuffer === "function") {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length) yield buf;
    return;
  }
  if (typeof res.text === "function") {
    const buf = Buffer.from(await res.text(), "utf8");
    if (buf.length) yield buf;
  }
}

async function readBoundedText(res, maxBytes = MAX_METADATA_BYTES) {
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of iterateResponseBody(res)) {
      total += chunk.length;
      if (total > maxBytes) {
        cancelResponse(res);
        throw Error("元数据响应体积超出限制");
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  } catch (err) {
    cancelResponse(res);
    throw err;
  }
}

async function writeAll(fh, chunk) {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await fh.write(chunk, offset, chunk.length - offset);
    if (!bytesWritten) throw Error("写入本地 PDF 失败");
    offset += bytesWritten;
  }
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
  const pdfLinkMatch =
    entry.match(/<link\b[^>]*title="pdf"[^>]*href="([^"]+)"/i) ||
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
    pdfCandidates: [{ url: pdfUrl, source: "arXiv" }],
    unavailableReason: "",
  };
}

async function resolveArxiv(
  id,
  {
    fetchImpl = null,
    lookupImpl = dns.promises.lookup,
    httpsRequestImpl = https.request,
    httpRequestImpl = http.request,
    allowLoopback = false,
    signal,
  } = {},
) {
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`;
  const { res } = await fetchWithSafeRedirects(url, {
    fetchImpl,
    lookupImpl,
    httpsRequestImpl,
    httpRequestImpl,
    allowLoopback,
    headers: { "User-Agent": USER_AGENT },
    timeoutMs: 15000,
    signal,
  });
  if (!res.ok) {
    cancelResponse(res);
    throw Error(`arXiv 查询失败（HTTP ${res.status}）`);
  }
  const xml = await readBoundedText(res, MAX_METADATA_BYTES);
  return parseArxivAtom(xml, id);
}

function extractCrossrefYear(msg) {
  for (const key of ["published-print", "published-online", "issued", "created"]) {
    const y = msg?.[key]?.["date-parts"]?.[0]?.[0];
    if (Number.isInteger(y) && y >= 1900 && y <= 2100) return String(y);
  }
  return "";
}

function collectCrossrefPdfs(msg) {
  const out = [];
  const links = Array.isArray(msg?.link) ? msg.link : [];
  for (const link of links) {
    if (
      typeof link?.URL === "string" &&
      link.URL.startsWith("https://") &&
      String(link["content-type"] || "").toLowerCase().includes("pdf")
    ) {
      out.push({ url: link.URL, source: "Crossref" });
    }
  }
  return out;
}

async function collectOpenAlexPdfs(
  doi,
  {
    fetchImpl = null,
    lookupImpl = dns.promises.lookup,
    httpsRequestImpl = https.request,
    httpRequestImpl = http.request,
    allowLoopback = false,
    signal,
  } = {},
) {
  const out = [];
  try {
    const url = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`;
    const { res } = await fetchWithSafeRedirects(url, {
      fetchImpl,
      lookupImpl,
      httpsRequestImpl,
      httpRequestImpl,
      allowLoopback,
      headers: { "User-Agent": USER_AGENT },
      timeoutMs: 10000,
      signal,
    });
    if (!res.ok) {
      cancelResponse(res);
      return out;
    }
    const data = JSON.parse(await readBoundedText(res, MAX_METADATA_BYTES));
    for (const c of [
      data?.best_oa_location?.pdf_url,
      data?.primary_location?.pdf_url,
      data?.open_access?.oa_url,
    ]) {
      if (typeof c === "string" && c.startsWith("https://")) {
        out.push({ url: c, source: "OpenAlex OA" });
      }
    }
  } catch {}
  return out;
}

async function resolveDoi(
  doi,
  {
    fetchImpl = null,
    lookupImpl = dns.promises.lookup,
    httpsRequestImpl = https.request,
    httpRequestImpl = http.request,
    allowLoopback = false,
    maxCandidates = MAX_PDF_CANDIDATES,
    signal,
  } = {},
) {
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
  const { res } = await fetchWithSafeRedirects(url, {
    fetchImpl,
    lookupImpl,
    httpsRequestImpl,
    httpRequestImpl,
    allowLoopback,
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    timeoutMs: 15000,
    signal,
  });
  if (res.status === 404) {
    cancelResponse(res);
    throw Error("Crossref 未找到该 DOI：" + doi);
  }
  if (!res.ok) {
    cancelResponse(res);
    throw Error(`DOI 查询失败（HTTP ${res.status}）`);
  }
  const payload = JSON.parse(await readBoundedText(res, MAX_METADATA_BYTES));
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

  const rawCandidates = [
    ...collectCrossrefPdfs(msg),
    ...(await collectOpenAlexPdfs(doi, {
      fetchImpl,
      lookupImpl,
      httpsRequestImpl,
      httpRequestImpl,
      allowLoopback,
      signal,
    })),
  ];
  const seen = new Set();
  const pdfCandidates = [];
  for (const item of rawCandidates) {
    if (pdfCandidates.length >= maxCandidates) break;
    if (!seen.has(item.url)) {
      seen.add(item.url);
      pdfCandidates.push(item);
    }
  }
  const first = pdfCandidates[0] || null;

  return {
    title,
    author: authors.join(", "),
    year,
    doi: String(msg.DOI || doi).trim(),
    venue,
    abstract,
    categories: [],
    pdfAvailable: Boolean(first),
    pdfUrl: first ? first.url : null,
    pdfSource: first ? first.source : "",
    pdfCandidates,
    unavailableReason: first
      ? ""
      : "未找到合法开放获取 PDF（该论文可能受出版商付费墙保护），请下载后通过「添加论文」本地导入",
  };
}

async function downloadPdf(
  rawUrl,
  destFile,
  {
    fetchImpl = null,
    lookupImpl = dns.promises.lookup,
    httpsRequestImpl = https.request,
    httpRequestImpl = http.request,
    allowLoopback = false,
    maxBytes = MAX_PDF_BYTES,
    timeoutMs = 30000,
    signal,
  } = {},
) {
  const { res, finalUrl } = await fetchWithSafeRedirects(rawUrl, {
    fetchImpl,
    lookupImpl,
    httpsRequestImpl,
    httpRequestImpl,
    allowLoopback,
    headers: { "User-Agent": USER_AGENT, Accept: "application/pdf,*/*" },
    timeoutMs,
    signal,
  });
  if (!res || !res.ok) {
    cancelResponse(res);
    const err = Error(`PDF 下载失败（HTTP ${res?.status || "未知"}）`);
    err.httpStatus = res?.status || 0;
    throw err;
  }
  const contentLength = Number(res.headers?.get?.("content-length") || 0);
  if (contentLength > maxBytes) {
    cancelResponse(res);
    throw Error("PDF 文件体积超过 100 MB 上限");
  }

  let fh = null;
  let created = false;
  try {
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    fh = await fs.promises.open(destFile, "wx");
    created = true;
  } catch (err) {
    cancelResponse(res);
    err.localFs = true;
    throw err;
  }

  let totalBytes = 0;
  let headerChecked = false;
  let headerBuf = Buffer.alloc(0);

  try {
    for await (const chunk of iterateResponseBody(res)) {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        throw Error("PDF 文件体积超过 100 MB 上限");
      }
      if (!headerChecked) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        if (headerBuf.length >= PDF_MAGIC.length) {
          if (!headerBuf.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
            const err = Error("下载内容不是有效的 PDF 文件（可能被重定向到了登录页或付费墙）");
            err.nonPdf = true;
            throw err;
          }
          headerChecked = true;
        }
      }
      try {
        await writeAll(fh, chunk);
      } catch (fsErr) {
        fsErr.localFs = true;
        throw fsErr;
      }
    }
    if (!headerChecked) {
      const err = Error("下载内容不是有效的 PDF 文件（可能被重定向到了登录页或付费墙）");
      err.nonPdf = true;
      throw err;
    }
    await fh.close();
    fh = null;
    return { file: destFile, bytes: totalBytes, finalUrl };
  } catch (err) {
    cancelResponse(res);
    if (fh) await fh.close().catch(() => {});
    if (created) await fs.promises.rm(destFile, { force: true }).catch(() => {});
    throw err;
  }
}

module.exports = {
  parseArxivAtom,
  resolveArxiv,
  resolveDoi,
  downloadPdf,
  validateDownloadUrl,
  assertPublicHost,
  createSafeLookup,
  isNonPublicIp,
  MAX_PDF_CANDIDATES,
  MAX_METADATA_BYTES,
};
