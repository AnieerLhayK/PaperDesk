const { createZoteroDb } = require("./helpers/zotero-db.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { openDatabase } = require("../src/main/storage/database.cjs");
const {
  createConnectorLinks,
} = require("../src/main/storage/connector-links.cjs");
const {
  createConnectorRegistry,
} = require("../src/main/connectors/registry.cjs");
const {
  probeZoteroDir,
  resolveStoredPdfPath,
} = require("../src/main/connectors/zotero/sqlite.cjs");
const {
  createZoteroConnector,
} = require("../src/main/connectors/zotero/index.cjs");
const { importPdfWithResult } = require("../src/main/services/import.cjs");
const { createLibrary } = require("../src/main/services/library.cjs");
const { backupLibrary } = require("../src/main/services/backup.cjs");

function createFakeZoteroFixture(baseDir) {
  fs.mkdirSync(path.join(baseDir, "storage"), { recursive: true });
  const { db, setField } = createZoteroDb(baseDir);
  const writePdf = (key, filename, body = "pdf-v1") => {
    const dir = path.join(baseDir, "storage", key);
    fs.mkdirSync(dir, { recursive: true });
    const full = path.join(dir, filename);
    fs.writeFileSync(
      full,
      Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from(body)]),
    );
    return full;
  };

  // Collections: AI -> Agents
  db.prepare("INSERT INTO collections VALUES (1, 'AI', NULL, 1, 'COL1')").run();
  db.prepare(
    "INSERT INTO collections VALUES (2, 'Agents', 1, 1, 'COL2')",
  ).run();
  db.prepare("INSERT INTO tags VALUES (1, 'llm'), (2, 'memory')").run();

  // Parent 10 with TWO stored PDF attachments (linkMode 0 and 1) + 1 HTML snapshot
  db.prepare("INSERT INTO items VALUES (10, 2, 1, 'PAR00010', 3)").run();
  setField(10, 1, "Memory Systems for Agents");
  setField(10, 2, "2026-05-01");
  setField(10, 3, "10.1000/agent.mem");
  setField(10, 4, "ICML");
  db.prepare("INSERT INTO creators VALUES (1, 'Ada', 'Lovelace', 0)").run();
  db.prepare("INSERT INTO itemCreators VALUES (10, 1, 0)").run();
  db.prepare("INSERT INTO collectionItems VALUES (2, 10)").run();
  db.prepare("INSERT INTO itemTags VALUES (10, 1), (10, 2)").run();

  db.prepare("INSERT INTO items VALUES (11, 14, 1, 'ATT00011', 3)").run();
  db.prepare(
    "INSERT INTO itemAttachments VALUES (11, 10, 0, 'application/pdf', 'storage:paper.pdf')",
  ).run();
  writePdf("ATT00011", "paper.pdf", "content-A");

  db.prepare("INSERT INTO items VALUES (12, 14, 1, 'ATT00012', 3)").run();
  db.prepare(
    "INSERT INTO itemAttachments VALUES (12, 10, 1, 'application/pdf', 'storage:appendix.pdf')",
  ).run();
  writePdf("ATT00012", "appendix.pdf", "content-B");

  db.prepare("INSERT INTO items VALUES (13, 14, 1, 'ATT00013', 3)").run();
  db.prepare(
    "INSERT INTO itemAttachments VALUES (13, 10, 1, 'text/html', 'storage:snap.html')",
  ).run();

  // Parent 20 sharing IDENTICAL PDF bytes as ATT00011
  db.prepare("INSERT INTO items VALUES (20, 2, 1, 'PAR00020', 2)").run();
  setField(20, 1, "Duplicate Byte Paper");
  db.prepare("INSERT INTO items VALUES (21, 14, 1, 'ATT00021', 2)").run();
  db.prepare(
    "INSERT INTO itemAttachments VALUES (21, 20, 0, 'application/pdf', 'storage:dup.pdf')",
  ).run();
  writePdf("ATT00021", "dup.pdf", "content-A");

  // Standalone PDF (parentItemID NULL)
  db.prepare("INSERT INTO items VALUES (30, 14, 1, 'ATT00030', 1)").run();
  setField(30, 1, "Standalone Note PDF");
  db.prepare(
    "INSERT INTO itemAttachments VALUES (30, NULL, 0, 'application/pdf', 'storage:solo.pdf')",
  ).run();
  writePdf("ATT00030", "solo.pdf", "content-C");

  // Missing file attachment
  db.prepare("INSERT INTO items VALUES (40, 14, 1, 'ATT00040', 1)").run();
  setField(40, 1, "Missing File PDF");
  db.prepare(
    "INSERT INTO itemAttachments VALUES (40, NULL, 0, 'application/pdf', 'storage:gone.pdf')",
  ).run();

  // Deleted PDF attachment (must be excluded)
  db.prepare("INSERT INTO items VALUES (50, 14, 1, 'ATT00050', 1)").run();
  db.prepare(
    "INSERT INTO itemAttachments VALUES (50, NULL, 0, 'application/pdf', 'storage:del.pdf')",
  ).run();
  db.prepare("INSERT INTO deletedItems VALUES (50)").run();
  writePdf("ATT00050", "del.pdf", "content-DEL");

  db.close();
  return { writePdf };
}

function fakeReadPaper(file, pdfDir) {
  const buf = fs.readFileSync(file);
  const id = crypto.createHash("sha256").update(buf).digest("hex");
  const target = path.join(pdfDir, id + ".pdf");
  fs.mkdirSync(pdfDir, { recursive: true });
  if (!fs.existsSync(target)) fs.writeFileSync(target, buf);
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

test("connector registry validates shape and rejects duplicates", () => {
  const reg = createConnectorRegistry();
  reg.register({
    id: "zotero",
    label: "Zotero",
    capabilities: ["probe", "preview", "import"],
    probe: () => ({ ok: true }),
  });
  assert.deepEqual(reg.list(), [
    {
      id: "zotero",
      label: "Zotero",
      capabilities: ["probe", "preview", "import"],
    },
  ]);
  assert.throws(
    () =>
      reg.register({
        id: "zotero",
        label: "Dup",
        capabilities: [],
        probe: () => {},
      }),
    /Duplicate/,
  );
  assert.throws(() =>
    reg.register({ id: "", label: "X", capabilities: [], probe: () => {} }),
  );
});

test("resolveStoredPdfPath rejects traversal, junctions, ADS, non-storage paths and non-PDF content", (t) => {
  const root = fs.mkdtempSync(path.join(__dirname, "zotero-path-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const badDir = path.join(root, "storage", "ABC123");
  const outside = path.join(root, "outside");
  fs.mkdirSync(badDir, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(badDir, "fake.pdf"), "NOT A PDF");
  fs.writeFileSync(path.join(outside, "secret.pdf"), "%PDF-1.4\nsecret");
  fs.symlinkSync(outside, path.join(root, "storage", "JUNC01"), "junction");

  assert.equal(
    resolveStoredPdfPath(root, "../evil", "storage:a.pdf").ok,
    false,
  );
  assert.equal(
    resolveStoredPdfPath(root, "ABC123", "storage:../a.pdf").ok,
    false,
  );
  assert.equal(
    resolveStoredPdfPath(root, "ABC123", "storage:a.pdf:stream").ok,
    false,
  );
  assert.equal(
    resolveStoredPdfPath(root, "ABC123", "attachments:a.pdf").ok,
    false,
  );
  assert.equal(
    resolveStoredPdfPath(root, "ABC123", "storage:fake.pdf").ok,
    false,
  );
  assert.equal(
    resolveStoredPdfPath(root, "JUNC01", "storage:secret.pdf").ok,
    false,
  );
});

test("Zotero rejects stale sourceId and ambiguous attachmentKey across libraries", async (t) => {
  const tmp = fs.mkdtempSync(path.join(__dirname, "zotero-scope-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const zDir = path.join(tmp, "zotero");
  const libDir = path.join(tmp, "Library");
  const pdfDir = path.join(libDir, "originals");
  fs.mkdirSync(pdfDir, { recursive: true });
  createFakeZoteroFixture(zDir);

  // Add a second library (libraryID = 2) with the SAME attachmentKey 'ATT00011'
  const zdb = new DatabaseSync(path.join(zDir, "zotero.sqlite"));
  zdb.prepare("INSERT INTO items VALUES (99, 14, 2, 'ATT00011', 1)").run();
  zdb
    .prepare(
      "INSERT INTO itemAttachments VALUES (99, NULL, 0, 'application/pdf', 'storage:paper.pdf')",
    )
    .run();
  zdb.close();

  const db = openDatabase(libDir);
  try {
    const linkStore = createConnectorLinks(db);
    const docs = {};
    const prefs = { cats: ["待分类"], zoteroDir: zDir };
    const save = (p) => db.save(p ? [p] : [], [], prefs);
    const library = createLibrary({ docs, prefs, db, save, syncReading() {} });
    const zotero = createZoteroConnector({
      getDir: () => prefs.zoteroDir,
      setDir: (d) => {
        prefs.zoteroDir = d;
      },
      linkStore,
      docs,
      cat: library.cat,
      importPdf: (opts) =>
        importPdfWithResult({
          ...opts,
          pdfDir,
          docs,
          readPaper: fakeReadPaper,
          folders: library.folders,
          schedule() {},
          save,
          pump() {},
        }),
    });

    const prev = zotero.preview();
    await assert.rejects(
      () =>
        zotero.importSelected({
          sourceId: "stale-source",
          selections: ["1:ATT00011"],
        }),
      /目录已变更/,
    );
    await assert.rejects(
      () =>
        zotero.importSelected({
          sourceId: prev.sourceId,
          attachmentKeys: ["ATT00011"],
        }),
      /多个库中重复/,
    );
    const ok = await zotero.importSelected({
      sourceId: prev.sourceId,
      selections: ["2:ATT00011"],
      local: true,
    });
    assert.equal(ok.imported, 1);
  } finally {
    db.close();
  }
});

test("Zotero probe, preview, import, dedup, byte-change preservation, and backup", async (t) => {
  const tmp = fs.mkdtempSync(path.join(__dirname, "zotero-e2e-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const zDir = path.join(tmp, "zotero");
  const libDir = path.join(tmp, "Library");
  const pdfDir = path.join(libDir, "originals");
  const backups = path.join(tmp, "Backups");
  fs.mkdirSync(pdfDir, { recursive: true });
  fs.mkdirSync(backups, { recursive: true });

  const { writePdf } = createFakeZoteroFixture(zDir);

  const probe = probeZoteroDir(zDir);
  assert.equal(probe.ok, true);
  assert.equal(probe.schemaVersion, 131);
  assert.equal(probe.pdfCount, 5); // ATT00011, 12, 21, 30, 40 (excludes deleted 50 & html 13)
  assert.equal(probe.skippedHtmlCount, 1);

  const db = openDatabase(libDir);
  try {
    const linkStore = createConnectorLinks(db);
    const docs = {};
    const prefs = { cats: ["待分类"], zoteroDir: zDir };
    const scheduled = [];
    const save = (p) => db.save(p ? [p] : [], [], prefs);
    const library = createLibrary({
      docs,
      prefs,
      db,
      save,
      syncReading() {},
    });

    const zotero = createZoteroConnector({
      getDir: () => prefs.zoteroDir,
      setDir: (d) => {
        prefs.zoteroDir = d;
      },
      linkStore,
      docs,
      cat: library.cat,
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

    const prev1 = zotero.preview();
    assert.equal(prev1.items.length, 5);
    assert.equal(prev1.skippedHtmlCount, 1);
    const att11 = prev1.items.find((x) => x.attachmentKey === "ATT00011");
    assert.equal(att11.title, "Memory Systems for Agents");
    assert.equal(att11.author, "Ada Lovelace");
    assert.equal(att11.year, "2026");
    assert.equal(att11.doi, "10.1000/agent.mem");
    assert.equal(att11.venue, "ICML");
    assert.equal(att11.primaryCategory, "AI/Agents");
    assert.deepEqual(att11.tags, ["llm", "memory"]);
    assert.equal(att11.importStatus, "new");
    const att40 = prev1.items.find((x) => x.attachmentKey === "ATT00040");
    assert.equal(att40.importStatus, "missing");

    // First import: ATT00011, ATT00012 (multi-PDF parent), ATT00021 (same bytes as 11), ATT00030 (standalone), ATT00040 (missing)
    const res1 = await zotero.importSelected({
      attachmentKeys: [
        "ATT00011",
        "ATT00012",
        "ATT00021",
        "ATT00030",
        "ATT00040",
      ],
      local: true,
    });
    assert.equal(res1.imported, 3); // 11, 12, 30
    assert.equal(res1.reused, 1); // 21 shares bytes with 11
    assert.equal(res1.failed, 1); // 40 missing
    assert.equal(res1.skipped, 0);
    assert.deepEqual(scheduled, []); // local: true skipped AI queue

    const id11 = res1.results.find(
      (r) => r.attachmentKey === "ATT00011",
    ).paperId;
    const id21 = res1.results.find(
      (r) => r.attachmentKey === "ATT00021",
    ).paperId;
    assert.equal(id11, id21);
    assert.equal(docs[id11].category, "AI/Agents");
    assert.ok(prefs.cats.includes("AI"));
    assert.ok(prefs.cats.includes("AI/Agents"));
    assert.equal(linkStore.listByPaper(id11).length, 2); // Both ATT00011 and ATT00021 linked

    // User manually edits local notes and category; re-import MUST NOT overwrite
    docs[id11].notes = "My precious note";
    docs[id11].category = "Custom/Folder";
    docs[id11].manual = true;
    save(docs[id11]);

    const res2 = await zotero.importSelected({
      attachmentKeys: ["ATT00011"],
      local: true,
    });
    assert.equal(res2.reused, 1);
    assert.equal(docs[id11].notes, "My precious note");
    assert.equal(docs[id11].category, "Custom/Folder");

    // Source PDF bytes change -> imports as NEW document, preserving old document & notes
    writePdf("ATT00011", "paper.pdf", "content-A-revised-v2");
    const res3 = await zotero.importSelected({
      attachmentKeys: ["ATT00011"],
      local: true,
    });
    assert.equal(res3.imported, 1);
    const id11v2 = res3.results[0].paperId;
    assert.notEqual(id11v2, id11);
    assert.equal(docs[id11].notes, "My precious note");
    assert.equal(docs[id11v2].notes, "");

    // Backup includes connector_links table
    const backupDest = await backupLibrary({
      db,
      lib: libDir,
      pdfDir,
      backups,
    });
    const backupDb = new DatabaseSync(path.join(backupDest, "paperdesk.db"), {
      open: true,
      readOnly: true,
    });
    try {
      const linkCount = backupDb
        .prepare("SELECT COUNT(*) AS cnt FROM connector_links")
        .get().cnt;
      assert.equal(linkCount, 4); // ATT00011, 12, 21, 30
    } finally {
      backupDb.close();
    }
  } finally {
    db.close();
  }
});

test("Zotero scope starts with a preview baseline and imports only newly enabled collections", async (t) => {
  const root = fs.mkdtempSync(path.join(__dirname, "sync-"));
  const dir = path.join(root, "source");
  createFakeZoteroFixture(dir);
  const db = openDatabase(root);
  t.after(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const linkStore = createConnectorLinks(db),
    docs = {},
    prefs = {};
  const {
    computeSourceId: sourceId,
  } = require("../src/main/connectors/zotero/index.cjs");
  const save = (p, unused, extra) => db.save(p ? [p] : [], [], prefs, extra);
  const pdfDir = path.join(root, "originals");
  fs.mkdirSync(pdfDir);
  const zotero = createZoteroConnector({
    getDir: () => dir,
    docs,
    linkStore,
    cat: (x) => x,
    importPdf: (opts) =>
      importPdfWithResult({
        ...opts,
        pdfDir,
        docs,
        readPaper: fakeReadPaper,
        folders() {},
        save,
        pump() {},
      }),
  });
  const sync = require("../src/main/connectors/zotero/sync.cjs").createSync({
    zotero,
    linkStore,
    docs,
    prefs,
    save,
    sourceId,
  });
  const rules = { include: ["1:COL1"], exclude: [] };
  await sync.check({ rules, history: false });
  await sync.check();
  assert.equal(Object.keys(docs).length, 0);
  await sync.check({ rules: { ...rules, exclude: ["1:COL2"] } });
  await sync.check({ rules, history: true });
  assert.equal(Object.keys(docs).length, 2);
  await sync.check();
  assert.equal(Object.keys(docs).length, 2);
  const originals = linkStore.listByConnector("zotero", sourceId(dir));
  assert.ok(originals.length);
  for (const link of originals)
    linkStore.upsertLink({ ...link, itemKey: "OTHER" });
  const changed = await sync.check();
  assert.ok(changed.changes.some((c) => c.status.includes("库身份")));
  assert.ok(
    Object.values(docs).every((p) => p.local && p.zoteroTags.includes("llm")),
  );
});
