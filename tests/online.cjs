const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { parseIdentifier } = require("../src/main/connectors/online/parse.cjs");
const {
  validateDownloadUrl,
  downloadPdf,
} = require("../src/main/connectors/online/fetch.cjs");
const {
  createOnlineConnector,
} = require("../src/main/connectors/online/index.cjs");
const { openDatabase } = require("../src/main/storage/database.cjs");
const {
  createConnectorLinks,
} = require("../src/main/storage/connector-links.cjs");
const { importPdfWithResult } = require("../src/main/services/import.cjs");
const { createLibrary } = require("../src/main/services/library.cjs");
const { checkFiles, readSource } = require("../src/main/services/sources.cjs");

function fakeResponse({ status = 200, body = "", headers = {} }) {
  const hdrs = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]),
  );
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => hdrs.get(String(k).toLowerCase()) || null },
    async text() {
      return buf.toString("utf8");
    },
    async json() {
      return JSON.parse(buf.toString("utf8"));
    },
    async arrayBuffer() {
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
}

function fakeReadPaper(file, _pdfDir, { source } = {}) {
  const buf = source ? source.data : fs.readFileSync(file);
  const id = source
    ? source.id
    : crypto.createHash("sha256").update(buf).digest("hex");
  return {
    id,
    title: path.basename(file, ".pdf"),
    venue: "",
    doi: "",
    author: "",
    year: "",
    lang: "英文",
    category: "待分类",
    tags: [],
    outline: [],
    summary: "",
    excerpt: "",
    added: Date.now(),
    page: 1,
    total: 1,
    status: 0,
    notes: "",
    chat: [],
    translations: {},
    marks: [],
    pages: ["sample"],
  };
}
fakeReadPaper.source = readSource;

test("parseIdentifier normalizes arXiv IDs, URLs, arXiv DOIs and standard DOIs", () => {
  assert.deepEqual(parseIdentifier("2501.01234"), {
    kind: "arxiv",
    id: "2501.01234",
    baseId: "2501.01234",
    canonicalId: "arxiv:2501.01234",
  });
  assert.deepEqual(parseIdentifier("https://arxiv.org/pdf/2501.01234v2.pdf"), {
    kind: "arxiv",
    id: "2501.01234v2",
    baseId: "2501.01234",
    canonicalId: "arxiv:2501.01234v2",
  });
  assert.deepEqual(parseIdentifier("10.48550/arXiv.2501.01234v1"), {
    kind: "arxiv",
    id: "2501.01234v1",
    baseId: "2501.01234",
    canonicalId: "arxiv:2501.01234v1",
  });
  assert.deepEqual(parseIdentifier("hep-th/9901001"), {
    kind: "arxiv",
    id: "hep-th/9901001",
    baseId: "hep-th/9901001",
    canonicalId: "arxiv:hep-th/9901001",
  });
  assert.deepEqual(parseIdentifier("https://doi.org/10.1145/3544548.3581234."), {
    kind: "doi",
    id: "10.1145/3544548.3581234",
    canonicalId: "doi:10.1145/3544548.3581234",
  });
  assert.throws(() => parseIdentifier(""), /请输入/);
  assert.throws(() => parseIdentifier("https://example.com/paper.pdf"), /仅支持/);
  assert.throws(() => parseIdentifier("not-an-id"), /有效/);
});

test("validateDownloadUrl blocks HTTP, credentials, and private/loopback hosts", () => {
  assert.equal(
    validateDownloadUrl("https://arxiv.org/pdf/2501.01234.pdf"),
    "https://arxiv.org/pdf/2501.01234.pdf",
  );
  assert.throws(() => validateDownloadUrl("http://arxiv.org/pdf/2501.01234.pdf"), /HTTPS/);
  assert.throws(() => validateDownloadUrl("https://user:pass@arxiv.org/a.pdf"), /凭据/);
  assert.throws(() => validateDownloadUrl("https://127.0.0.1/a.pdf"), /内网/);
  assert.throws(() => validateDownloadUrl("https://localhost/a.pdf"), /内网/);
  assert.throws(() => validateDownloadUrl("https://192.168.1.5/a.pdf"), /内网/);
  assert.throws(() => validateDownloadUrl("https://10.0.0.1/a.pdf"), /内网/);
  assert.throws(() => validateDownloadUrl("https://[::1]/a.pdf"), /内网/);
});

test("downloadPdf rejects HTML paywall responses and oversized files", async (t) => {
  const tmp = fs.mkdtempSync(path.join(__dirname, "online-dl-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dest = path.join(tmp, "out.pdf");

  await assert.rejects(
    () =>
      downloadPdf("https://arxiv.org/pdf/2501.01234.pdf", dest, {
        fetchImpl: async () => fakeResponse({ status: 200, body: "<html>Login</html>" }),
      }),
    /不是有效的 PDF/,
  );

  await assert.rejects(
    () =>
      downloadPdf("https://arxiv.org/pdf/2501.01234.pdf", dest, {
        maxBytes: 16,
        fetchImpl: async () =>
          fakeResponse({ status: 200, body: Buffer.from("%PDF-1.4\n" + "x".repeat(64)) }),
      }),
    /超过/,
  );
});

test("online connector resolves arXiv/DOI, downloads owned PDF cleanly, links DB, and passes health check", async (t) => {
  const tmp = fs.mkdtempSync(path.join(__dirname, "online-e2e-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const libDir = path.join(tmp, "Library");
  const pdfDir = path.join(libDir, "originals");
  const stagingDir = path.join(tmp, "staging");
  fs.mkdirSync(pdfDir, { recursive: true });

  const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n");
  const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
    <entry>
      <title>Memory &amp; Agents &lt;2026&gt;</title>
      <summary>A concise abstract about agent memory.</summary>
      <published>2026-02-10T00:00:00Z</published>
      <author><name>Ada Lovelace</name></author>
      <author><name>Alan Turing</name></author>
      <arxiv:doi>10.1000/arxiv.test</arxiv:doi>
      <category term="cs.AI" />
      <link title="pdf" href="http://arxiv.org/pdf/2501.01234v1" />
    </entry>
  </feed>`;

  const mockFetch = async (url) => {
    if (url.startsWith("https://export.arxiv.org/api/query")) {
      return fakeResponse({ status: 200, body: atomXml });
    }
    if (url === "https://arxiv.org/pdf/2501.01234v1") {
      return fakeResponse({ status: 200, body: pdfBytes });
    }
    if (url.includes("api.crossref.org/works/10.1145%2Fpaywall")) {
      return fakeResponse({
        status: 200,
        body: JSON.stringify({
          message: {
            DOI: "10.1145/paywall",
            title: ["Paywalled Paper"],
            author: [{ given: "Grace", family: "Hopper" }],
            issued: { "date-parts": [[2025]] },
            "container-title": ["CHI"],
          },
        }),
      });
    }
    if (url.includes("api.openalex.org/works/")) {
      return fakeResponse({ status: 404, body: "{}" });
    }
    return fakeResponse({ status: 404, body: "Not found" });
  };

  const db = openDatabase(libDir);
  try {
    const linkStore = createConnectorLinks(db);
    const docs = {};
    const prefs = { cats: ["待分类", "AI/Agent"] };
    const scheduled = [];
    const save = (p, nextPrefs = prefs, after) =>
      db.save(p ? [p] : [], [], nextPrefs, after);
    const library = createLibrary({ docs, prefs, db, save, syncReading() {} });

    const online = createOnlineConnector({
      stagingDir,
      linkStore,
      docs,
      cat: library.cat,
      fetchImpl: mockFetch,
      importPdf: (opts) =>
        importPdfWithResult({
          ...opts,
          pdfDir,
          docs,
          readPaper: fakeReadPaper,
          folders: library.folders,
          schedule: (item) => scheduled.push(item.id),
          save,
          pump() {},
        }),
    });

    // 1. Resolve arXiv paper
    const preview = await online.resolve("https://arxiv.org/abs/2501.01234v1");
    assert.equal(preview.ok, true);
    assert.equal(preview.title, "Memory & Agents <2026>");
    assert.equal(preview.author, "Ada Lovelace, Alan Turing");
    assert.equal(preview.year, "2026");
    assert.equal(preview.doi, "10.1000/arxiv.test");
    assert.equal(preview.pdfAvailable, true);
    assert.equal(preview.importStatus, "new");
    assert.ok(preview.token);

    // 2. Import using token (local: true, custom category)
    const imported = await online.importResolved({
      token: preview.token,
      category: "AI/Agent",
      local: true,
    });
    assert.equal(imported.status, "成功");
    assert.ok(imported.paperId);
    assert.deepEqual(scheduled, []);
    const paper = docs[imported.paperId];
    assert.equal(paper.title, "Memory & Agents <2026>");
    assert.equal(paper.category, "AI/Agent");
    assert.equal(paper.owned, true);
    assert.deepEqual(paper.sources, []); // Temp staging path NOT left in sources
    assert.equal(fs.readdirSync(stagingDir).length, 0); // Staging cleaned up

    // 3. Health check reports 0 unavailable / 0 issues
    const health = await checkFiles(docs, pdfDir);
    assert.equal(health.total, 1);
    assert.equal(health.unavailable, 0);
    assert.equal(health.results.length, 0);

    // 4. Token cannot be reused; re-resolve reports already imported
    await assert.rejects(() => online.importResolved({ token: preview.token }), /过期或无效/);
    const again = await online.resolve("2501.01234v1");
    assert.equal(again.importStatus, "imported");
    assert.equal(again.existingPaperId, imported.paperId);

    // 5. Paywalled DOI returns metadata + pdfAvailable: false (no bypass)
    const paywall = await online.resolve("10.1145/paywall");
    assert.equal(paywall.title, "Paywalled Paper");
    assert.equal(paywall.author, "Grace Hopper");
    assert.equal(paywall.venue, "CHI");
    assert.equal(paywall.pdfAvailable, false);
    assert.equal(paywall.token, null);
    assert.match(paywall.unavailableReason, /付费墙/);
  } finally {
    db.close();
  }
});
