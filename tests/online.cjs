const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const { parseIdentifier } = require("../src/main/connectors/online/parse.cjs");
const {
  validateDownloadUrl,
  assertPublicHost,
  createSafeLookup,
  isNonPublicIp,
  resolveDoi,
  downloadPdf,
  MAX_PDF_CANDIDATES,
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

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

function fakeStreamResponse({ status = 200, chunks = [], headers = {} }) {
  const hdrs = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]),
  );
  let i = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => hdrs.get(String(k).toLowerCase()) || null },
    body: {
      getReader() {
        return {
          async read() {
            if (i >= chunks.length) return { done: true, value: undefined };
            const raw = chunks[i++];
            const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), "utf8");
            return { done: false, value: new Uint8Array(buf) };
          },
          async cancel() {},
        };
      },
    },
  };
}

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

test("IP classification and DNS lookup block mapped IPv6, CGNAT, link-local, and DNS rebinding", async () => {
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "100.64.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.5",
    "224.0.0.1",
    "::1",
    "::",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "fe80::1",
    "febf::1",
    "fc00::1",
    "fd12::1",
  ]) {
    assert.equal(isNonPublicIp(ip), true, "Expected non-public: " + ip);
  }
  assert.equal(isNonPublicIp("93.184.216.34"), false);
  assert.equal(isNonPublicIp("2606:2800:220:1:248:1893:25c8:1946"), false);

  assert.throws(() => validateDownloadUrl("http://arxiv.org/pdf/2501.01234.pdf"), /HTTPS/);
  assert.throws(() => validateDownloadUrl("https://user:pass@arxiv.org/a.pdf"), /凭据/);
  assert.throws(() => validateDownloadUrl("https://[::ffff:127.0.0.1]/a.pdf"), /内网/);

  await assert.rejects(
    () =>
      assertPublicHost("https://evil.example/paper.pdf", {
        lookupImpl: async () => [{ address: "100.64.0.9", family: 4 }],
      }),
    /内网或回环/,
  );

  // DNS rebinding across redirect hop
  let lookups = 0;
  const rebindingLookup = async () => {
    lookups++;
    return lookups === 1
      ? [{ address: "93.184.216.34", family: 4 }]
      : [{ address: "::ffff:127.0.0.1", family: 6 }];
  };
  const tmp = fs.mkdtempSync(path.join(__dirname, "online-rebind-"));
  try {
    await assert.rejects(
      () =>
        downloadPdf("https://public.example/start.pdf", path.join(tmp, "out.pdf"), {
          lookupImpl: rebindingLookup,
          fetchImpl: async () =>
            fakeResponse({
              status: 302,
              headers: { location: "https://rebound.example/secret.pdf" },
            }),
        }),
      /内网或回环/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("downloadPdf streams incrementally, checks %PDF- across chunks, and cleans partial files", async (t) => {
  const tmp = fs.mkdtempSync(path.join(__dirname, "online-dl-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // Valid PDF split across chunk boundary ("%PD" + "F-1.4\n...")
  const okDest = path.join(tmp, "ok.pdf");
  const okRes = await downloadPdf("https://arxiv.org/pdf/2501.01234.pdf", okDest, {
    lookupImpl: publicLookup,
    fetchImpl: async () =>
      fakeStreamResponse({ chunks: ["%PD", "F-1.4\n", "%%EOF\n"] }),
  });
  assert.equal(okRes.bytes, 15);
  assert.equal(fs.readFileSync(okDest, "utf8"), "%PDF-1.4\n%%EOF\n");

  // Non-PDF HTML split across chunks -> aborts & removes partial file
  const htmlDest = path.join(tmp, "html.pdf");
  await assert.rejects(
    () =>
      downloadPdf("https://arxiv.org/pdf/2501.01234.pdf", htmlDest, {
        lookupImpl: publicLookup,
        fetchImpl: async () =>
          fakeStreamResponse({ chunks: ["<ht", "ml>Login</html>"] }),
      }),
    /不是有效的 PDF/,
  );
  assert.equal(fs.existsSync(htmlDest), false);

  // Oversized stream WITHOUT Content-Length -> aborts & removes partial file
  const bigDest = path.join(tmp, "big.pdf");
  await assert.rejects(
    () =>
      downloadPdf("https://arxiv.org/pdf/2501.01234.pdf", bigDest, {
        maxBytes: 20,
        lookupImpl: publicLookup,
        fetchImpl: async () =>
          fakeStreamResponse({ chunks: ["%PDF-1.4\n", "x".repeat(30)] }),
      }),
    /超过/,
  );
  assert.equal(fs.existsSync(bigDest), false);

  // Short EOF (< 5 bytes) -> rejects as nonPdf & removes partial file
  const shortDest = path.join(tmp, "short.pdf");
  await assert.rejects(
    () =>
      downloadPdf("https://arxiv.org/pdf/2501.01234.pdf", shortDest, {
        lookupImpl: publicLookup,
        fetchImpl: async () => fakeStreamResponse({ chunks: ["%PD"] }),
      }),
    /不是有效的 PDF/,
  );
  assert.equal(fs.existsSync(shortDest), false);

  // Exclusive-open (wx) failure must NOT delete a pre-existing file
  const sentinelDest = path.join(tmp, "existing.pdf");
  fs.writeFileSync(sentinelDest, "SENTINEL-DO-NOT-DELETE");
  await assert.rejects(
    () =>
      downloadPdf("https://arxiv.org/pdf/2501.01234.pdf", sentinelDest, {
        lookupImpl: publicLookup,
        fetchImpl: async () => fakeStreamResponse({ chunks: ["%PDF-1.4\n%%EOF\n"] }),
      }),
    (err) => err.code === "EEXIST" && err.localFs === true,
  );
  assert.equal(fs.readFileSync(sentinelDest, "utf8"), "SENTINEL-DO-NOT-DELETE");
});

test("pinned HTTPS transport binds DNS validation to connection lookup and preserves TLS servername", async (t) => {
  const tmp = fs.mkdtempSync(path.join(__dirname, "online-pinned-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1. Mock https.request that invokes opts.lookup at connection time
  const observed = [];
  const makeMockHttps = (bodyChunks) => (opts, onResponse) => {
    observed.push({ hostname: opts.hostname, servername: opts.servername });
    const req = new EventEmitter();
    req.end = () => {
      opts.lookup(opts.hostname, {}, (err, address, family) => {
        if (err) {
          req.emit("error", err);
          return;
        }
        observed[observed.length - 1].connectedAddress = address;
        observed[observed.length - 1].connectedFamily = family;
        const res = Readable.from(bodyChunks.map((c) => Buffer.from(c)));
        res.statusCode = 200;
        res.headers = {};
        onResponse(res);
      });
    };
    return req;
  };

  // Private IP returned at connect time is rejected before any response
  await assert.rejects(
    () =>
      downloadPdf("https://rebind.example/paper.pdf", path.join(tmp, "blocked.pdf"), {
        httpsRequestImpl: makeMockHttps(["%PDF-1.4\n%%EOF\n"]),
        lookupImpl: async () => [{ address: "::ffff:127.0.0.1", family: 6 }],
      }),
    /内网或回环/,
  );
  assert.equal(observed[0].servername, "rebind.example");
  assert.equal(observed[0].connectedAddress, undefined);
  assert.equal(fs.existsSync(path.join(tmp, "blocked.pdf")), false);

  // Public IP returned at connect time succeeds with pinned address and SNI servername
  const okFile = path.join(tmp, "pinned-ok.pdf");
  const ok = await downloadPdf("https://arxiv.org/pdf/2501.01234.pdf", okFile, {
    httpsRequestImpl: makeMockHttps(["%PDF-1.4\nPINNED\n%%EOF\n"]),
    lookupImpl: publicLookup,
  });
  assert.equal(ok.bytes, 22);
  assert.equal(observed[1].servername, "arxiv.org");
  assert.equal(observed[1].connectedAddress, "93.184.216.34");
  assert.equal(observed[1].connectedFamily, 4);

  // Direct createSafeLookup with { all: true } rejects mixed public+private DNS answers
  const safeLookup = createSafeLookup({
    lookupImpl: async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ],
  });
  await assert.rejects(
    () =>
      new Promise((resolve, reject) =>
        safeLookup("mixed.example", { all: true }, (err, res) =>
          err ? reject(err) : resolve(res),
        ),
      ),
    /内网或回环/,
  );
});

test("resolveDoi caps excessive candidates and connector preserves importing tokens during eviction and enforces overall deadline", async (t) => {
  const tmp = fs.mkdtempSync(path.join(__dirname, "online-bounds-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const libDir = path.join(tmp, "Library");
  const stagingDir = path.join(tmp, "staging");
  fs.mkdirSync(libDir, { recursive: true });

  // 1. Candidate count cap
  const manyLinks = Array.from({ length: 12 }, (_, idx) => ({
    URL: `https://mirror-${idx}.example/paper.pdf`,
    "content-type": "application/pdf",
  }));
  const meta = await resolveDoi("10.1000/many", {
    lookupImpl: publicLookup,
    fetchImpl: async (url) => {
      if (url.includes("api.crossref.org")) {
        return fakeResponse({
          status: 200,
          body: JSON.stringify({
            message: {
              DOI: "10.1000/many",
              title: ["Many Candidates"],
              link: manyLinks,
            },
          }),
        });
      }
      return fakeResponse({ status: 404, body: "" });
    },
  });
  assert.equal(meta.pdfCandidates.length, MAX_PDF_CANDIDATES);

  // 2. Eviction preserves importing tokens + capacity error when all slots importing + overall deadline
  let clock = 10_000;
  let releaseT1;
  const t1Gate = new Promise((r) => {
    releaseT1 = r;
  });
  let t1StartedResolve;
  const t1Started = new Promise((r) => {
    t1StartedResolve = r;
  });
  let releaseT3;
  const t3Gate = new Promise((r) => {
    releaseT3 = r;
  });
  let t3StartedResolve;
  const t3Started = new Promise((r) => {
    t3StartedResolve = r;
  });
  let pdfCall = 0;

  const db = openDatabase(libDir);
  try {
    const linkStore = createConnectorLinks(db);
    const docs = {};
    const connector = createOnlineConnector({
      stagingDir,
      linkStore,
      docs,
      importPdf: async () => ({ status: "成功", paper: { id: "a".repeat(64) } }),
      lookupImpl: publicLookup,
      now: () => clock,
      maxPending: 2,
      overallTimeoutMs: 500,
      fetchImpl: async (url) => {
        if (url.includes("export.arxiv.org")) {
          return fakeResponse({
            status: 200,
            body: `<?xml version="1.0"?><feed><entry><title>Eviction Test</title><author><name>A</name></author><published>2025-01-01T00:00:00Z</published><link title="pdf" href="https://arxiv.org/pdf/2501.99999v1"/></entry></feed>`,
          });
        }
        if (url === "https://arxiv.org/pdf/2501.99999v1") {
          pdfCall++;
          if (pdfCall === 1) {
            t1StartedResolve();
            await t1Gate;
            return fakeResponse({ status: 503, body: "retry me" });
          }
          if (pdfCall === 2) {
            t3StartedResolve();
            await t3Gate;
            return fakeResponse({ status: 503, body: "retry me" });
          }
          return fakeStreamResponse({ chunks: ["%PDF-1.4\nOK\n%%EOF\n"] });
        }
        if (url.includes("api.crossref.org/works/10.1000%2Fslow")) {
          return fakeResponse({
            status: 200,
            body: JSON.stringify({
              message: {
                DOI: "10.1000/slow",
                title: ["Slow Candidates"],
                link: [
                  { URL: "https://slow-1.example/a.pdf", "content-type": "application/pdf" },
                  { URL: "https://slow-2.example/b.pdf", "content-type": "application/pdf" },
                ],
              },
            }),
          });
        }
        if (url === "https://slow-1.example/a.pdf") {
          clock += 600; // exhaust overallTimeoutMs=500 during first candidate
          return fakeResponse({ status: 503, body: "slow" });
        }
        return fakeResponse({ status: 404, body: "" });
      },
    });

    const t1 = (await connector.resolve("2501.99999v1")).token;
    const t2 = (await connector.resolve("2501.99999v1")).token;
    // Start importing t1
    const imp1 = connector.importResolved({ token: t1 });
    await t1Started;

    // Resolving t3 must evict idle t2, NOT importing t1!
    const t3 = (await connector.resolve("2501.99999v1")).token;
    await assert.rejects(() => connector.importResolved({ token: t2 }), /过期或无效/);

    // Start importing t3 as well -> all slots are now importing
    const imp3 = connector.importResolved({ token: t3 });
    await t3Started;
    await assert.rejects(
      () => connector.resolve("2501.99999v1"),
      /正在导入的任务过多/,
    );

    // Fail t1 with 503 -> t1 must STILL be in pending and retryable!
    releaseT1();
    await assert.rejects(() => imp1, /HTTP 503/);
    releaseT3();
    await assert.rejects(() => imp3, /HTTP 503/);

    // Retry t1 succeeds now!
    const retryRes = await connector.importResolved({ token: t1 });
    assert.equal(retryRes.status, "成功");

    // Overall deadline stops retrying second candidate
    const slowTok = (await connector.resolve("10.1000/slow")).token;
    await assert.rejects(
      () => connector.importResolved({ token: slowTok }),
      /总耗时超限/,
    );
  } finally {
    db.close();
  }
});

test("online connector enforces token concurrency/retry/expiry, DOI OA fallback, and owned promotion", async (t) => {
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

  let failFirstArxivDownload = true;
  let releaseDownload;
  const downloadStarted = new Promise((r) => (releaseDownload = r));
  let allowFinishDownload;
  const downloadGate = new Promise((r) => (allowFinishDownload = r));
  let gatedOnce = false;

  const mockFetch = async (url) => {
    if (url.startsWith("https://export.arxiv.org/api/query")) {
      return fakeResponse({ status: 200, body: atomXml });
    }
    if (url === "https://arxiv.org/pdf/2501.01234v1") {
      if (failFirstArxivDownload) {
        failFirstArxivDownload = false;
        return fakeResponse({ status: 503, body: "busy" });
      }
      if (!gatedOnce) {
        gatedOnce = true;
        releaseDownload();
        await downloadGate;
      }
      return fakeStreamResponse({ chunks: [pdfBytes] });
    }
    if (url.includes("api.crossref.org/works/10.1145%2Ffallback")) {
      return fakeResponse({
        status: 200,
        body: JSON.stringify({
          message: {
            DOI: "10.1145/fallback",
            title: ["OA Fallback Paper"],
            author: [{ given: "Grace", family: "Hopper" }],
            issued: { "date-parts": [[2025]] },
            "container-title": ["CHI"],
            link: [
              { URL: "https://publisher.example/landing.pdf", "content-type": "application/pdf" },
            ],
          },
        }),
      });
    }
    if (url.includes("api.openalex.org/works/https://doi.org/10.1145%2Ffallback")) {
      return fakeResponse({
        status: 200,
        body: JSON.stringify({
          best_oa_location: { pdf_url: "https://oa.example/real.pdf" },
        }),
      });
    }
    if (url === "https://publisher.example/landing.pdf") {
      return fakeStreamResponse({ chunks: ["<html>Landing</html>"] });
    }
    if (url === "https://oa.example/real.pdf") {
      return fakeStreamResponse({
        chunks: [Buffer.from("%PDF-1.4\nOA-CONTENT\n%%EOF\n")],
      });
    }
    return fakeResponse({ status: 404, body: "Not found" });
  };

  let clock = 1000;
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
      lookupImpl: publicLookup,
      now: () => clock,
      maxPending: 2,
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

    // Guard: keepSource=false without copy=true throws
    await assert.rejects(
      () =>
        importPdfWithResult({
          file: path.join(tmp, "x.pdf"),
          copy: false,
          keepSource: false,
          pdfDir,
          docs,
          readPaper: fakeReadPaper,
          folders: library.folders,
          schedule() {},
          save,
          pump() {},
        }),
      /copy=true/,
    );

    // Pre-seed a reference-only doc (owned: false) with same bytes as arXiv PDF
    const extRef = path.join(tmp, "external-ref.pdf");
    fs.writeFileSync(extRef, pdfBytes);
    const refRes = await importPdfWithResult({
      file: extRef,
      copy: false,
      keepSource: true,
      pdfDir,
      docs,
      readPaper: fakeReadPaper,
      folders: library.folders,
      schedule() {},
      save,
      pump() {},
    });
    assert.equal(docs[refRes.paper.id].owned, false);

    // 1. Resolve arXiv paper
    const preview = await online.resolve("https://arxiv.org/abs/2501.01234v1");
    assert.ok(preview.token);

    // 2. First attempt fails (503) -> token stays retryable!
    await assert.rejects(
      () => online.importResolved({ token: preview.token, local: true }),
      /HTTP 503/,
    );

    // 3. Concurrent second attempt while first is in flight is synchronously rejected!
    const p1 = online.importResolved({
      token: preview.token,
      category: "AI/Agent",
      local: true,
    });
    await downloadStarted;
    await assert.rejects(
      () => online.importResolved({ token: preview.token, local: true }),
      /正在导入中/,
    );
    allowFinishDownload();
    const res = await p1;
    assert.equal(res.status, "重复");
    // Promoted reference-only doc to owned copy!
    assert.equal(docs[refRes.paper.id].owned, true);
    fs.unlinkSync(extRef); // Even if external ref disappears, owned copy passes health check
    const health = await checkFiles(docs, pdfDir);
    assert.equal(health.unavailable, 0);

    // 4. Token cannot be replayed after success
    await assert.rejects(
      () => online.importResolved({ token: preview.token }),
      /过期或无效/,
    );

    // 5. DOI multi-candidate fallback: Crossref HTML fails, OpenAlex PDF succeeds
    const doiPrev = await online.resolve("10.1145/fallback");
    assert.equal(doiPrev.pdfAvailable, true);
    const doiImp = await online.importResolved({
      token: doiPrev.token,
      category: "AI/Agent",
      local: true,
    });
    assert.equal(doiImp.status, "成功");
    assert.equal(docs[doiImp.paperId].owned, true);
    assert.deepEqual(docs[doiImp.paperId].sources, []);

    // 6. Expiry & maxPending bound
    const t1 = (await online.resolve("2501.01234v1")).token;
    const t2 = (await online.resolve("2501.01234v1")).token;
    const t3 = (await online.resolve("2501.01234v1")).token;
    assert.equal(online._pendingSize(), 2); // t1 evicted by maxPending=2
    await assert.rejects(() => online.importResolved({ token: t1 }), /过期或无效/);
    clock += 20 * 60 * 1000; // advance past 15m TTL
    await assert.rejects(() => online.importResolved({ token: t2 }), /过期或无效/);
    await assert.rejects(() => online.importResolved({ token: t3 }), /过期或无效/);
    assert.equal(online._pendingSize(), 0);
  } finally {
    db.close();
  }
});
