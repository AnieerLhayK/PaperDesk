const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { PDFDocument } = require("pdf-lib");
const { _electron } = require("playwright-core");
const { stageTestApp, testLaunchOptions } = require("./helpers/stage-app.cjs");
const { createZoteroDb } = require("./helpers/zotero-db.cjs");
const { dir, libDir } = stageTestApp(
  path.resolve(__dirname, ".."),
  "zotero-ui-",
);
const source = path.join(dir, "fixture"),
  file = path.join(libDir, "paperdesk.db");
const title = 'Study <img src=x onerror=1> & "quotes"';

async function fixture() {
  fs.mkdirSync(source);
  const { db, setField } = createZoteroDb(source);
  try {
    for (const [i, name] of [
      title,
      "Second PDF",
      "Missing PDF",
      "HTML snapshot",
    ].entries()) {
      const id = i + 1,
        key = "ATT0000" + id;
      const pdf = id !== 4,
        filename = pdf ? "paper.pdf" : "snap.html";
      db.prepare("INSERT INTO items VALUES (?,14,1,?,1)").run(id, key);
      db.prepare("INSERT INTO itemAttachments VALUES (?,NULL,0,?,?)").run(
        id,
        pdf ? "application/pdf" : "text/html",
        "storage:" + filename,
      );
      setField(id, 1, name);
      if (id === 3) continue;
      const folder = path.join(source, "storage", key);
      fs.mkdirSync(folder, { recursive: true });
      const doc = await PDFDocument.create();
      doc.addPage().drawText("PaperDesk test " + id);
      fs.writeFileSync(
        path.join(folder, filename),
        pdf ? await doc.save() : "<html></html>",
      );
    }
  } finally {
    db.close();
  }
  fs.mkdirSync(libDir, { recursive: true });
  const deskDb = new DatabaseSync(file);
  try {
    deskDb.exec("CREATE TABLE kv(k TEXT PRIMARY KEY,v TEXT NOT NULL)");
    deskDb.prepare("INSERT INTO kv VALUES ('prefs',?)").run(
      JSON.stringify({
        cats: ["待分类"],
        theme: "light",
        auto: true,
        consent: false,
        paused: false,
        zoteroDir: source,
      }),
    );
  } finally {
    deskDb.close();
  }
}
async function checkLateResponses(w) {
  const result = await w.evaluate(async () => {
    const { mountZotero } = await import("./connectors/zotero.js");
    const dialog = document.createElement("dialog");
    const delayedStatus = Promise.withResolvers(),
      delayedPreview = Promise.withResolvers(),
      previewStarted = Promise.withResolvers();
    let statusCalls = 0,
      previewCalls = 0;
    const ok = { ok: true, pdfCount: 0, dir: "current" };
    const ui = mountZotero({
      $: () => dialog,
      esc: String,
      show(key, title, body) {
        dialog.open = true;
        dialog.innerHTML = body;
      },
      call(op) {
        if (op === "zotero.status")
          return ++statusCalls === 1 ? delayedStatus.promise : ok;
        if (op === "zotero.preview") {
          if (++previewCalls === 1) {
            previewStarted.resolve();
            return delayedPreview.promise;
          }
          return { sourceId: "current", items: [] };
        }
        throw Error(op);
      },
    });
    const first = ui.open();
    ui.invalidate();
    dialog.open = false;
    delayedStatus.resolve(ok);
    await first;
    const stayedClosed = !dialog.open && previewCalls === 0;
    const second = ui.open();
    await previewStarted.promise;
    ui.invalidate();
    dialog.open = false;
    await ui.open();
    const current = dialog.innerHTML;
    delayedPreview.resolve({
      sourceId: "old",
      items: [{ title: "stale", selectionId: "1:old", available: true }],
    });
    await second;
    return [stayedClosed, dialog.innerHTML === current, previewCalls];
  });
  assert.deepEqual(result, [true, true, 2]);
}
async function checkRetryLifecycle(w) {
  const result = await w.evaluate(async () => {
    const { mountZotero } = await import("./connectors/zotero.js");
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    const deferred = Promise.withResolvers();
    let broken = false,
      sourceId = "first";
    const requests = [];
    const ui = mountZotero({
      $: () => dialog,
      esc: String,
      flash() {},
      refreshLibrary() {
        throw Error("shelf failed");
      },
      show(key, title, body) {
        dialog.open = true;
        dialog.innerHTML = body;
      },
      call(op, a) {
        if (op === "zotero.status") return { ok: true, pdfCount: 2 };
        if (op === "zotero.preview") {
          if (broken) throw Error("preview failed");
          return {
            sourceId,
            items: ["1:shared", "2:shared"].map((selectionId) => ({
              selectionId,
              title: selectionId,
              available: true,
              importStatus: "new",
            })),
          };
        }
        if (op === "zotero.import") {
          requests.push(a);
          return deferred.promise;
        }
        throw Error(op);
      },
    });
    const get = (selector) => dialog.querySelector(selector);
    const refresh = async () => {
      await get("#zoteroRefresh").onclick();
    };
    await ui.open();
    get("input[data-zkey]").click();
    get('[data-zkey="2:shared"]').click();
    const send = get("#zoteroImportBtn").onclick;
    const pending = send();
    const busy = get("#zoteroImportBtn").disabled;
    await send();
    deferred.resolve({
      imported: 1,
      reused: 0,
      skipped: 0,
      failed: 1,
      results: [{ status: "failed", selectionId: "2:shared", error: "retry" }],
    });
    await pending;
    const checked = () =>
      Array.from(
        dialog.querySelectorAll("input[data-zkey]:checked"),
        (x) => x.dataset.zkey,
      );
    const retry = checked();
    broken = true;
    await refresh();
    const disabled = get("#zoteroImportBtn").disabled;
    broken = false;
    await refresh();
    const recovered = checked();
    sourceId = "second";
    await refresh();
    dialog.remove();
    return { requests, busy, retry, disabled, recovered, switched: checked() };
  });
  assert.deepEqual(result, {
    requests: [
      {
        sourceId: "first",
        selections: ["1:shared", "2:shared"],
        local: true,
        read: false,
      },
    ],
    busy: true,
    retry: ["2:shared"],
    disabled: true,
    recovered: ["2:shared"],
    switched: [],
  });
}

async function run() {
  await fixture();
  const app = await _electron.launch({
    ...testLaunchOptions(dir),
    timeout: 30000,
  });
  try {
    const w = await app.firstWindow();
    w.setDefaultTimeout(15000);
    const errors = [];
    w.on("pageerror", (e) => errors.push(e.message));
    const modal = w.locator("#modal"),
      button = w.locator('[data-do="zotero"]');
    const box = (id) => modal.locator('[data-zkey="1:ATT0000' + id + '"]');
    const submit = modal.locator("#zoteroImportBtn");
    await w.waitForSelector("#nav button");
    await button.click();
    await box(1).waitFor();
    assert.equal(await modal.locator("h2").innerText(), "从 Zotero 导入");
    assert.equal(await modal.locator('[data-do="close"]').count(), 1);
    assert.doesNotMatch(await modal.innerText(), /undefined|HTML snapshot/);
    assert.equal(await modal.locator(".zoteroItem").count(), 3);
    assert.equal(await modal.locator("img").count(), 0);
    assert.equal(await modal.getByText(title, { exact: true }).count(), 1);
    assert.ok((await modal.boundingBox()).width > 760, "宽弹窗");
    await box(2).click();
    await modal.locator("#zoteroSearch").fill("onerror");
    assert.match(await modal.locator("#zCount").innerText(), /隐藏 1/);
    await modal.locator("#zReview").click();
    assert.ok(await box(2).isChecked());
    await modal.locator("#zReview").click();
    await modal.locator("#zoteroClear").click();
    await modal.locator("#zoteroSearch").fill("");
    assert.ok(await box(3).isDisabled());
    assert.ok(await box(2).isEnabled());
    assert.ok(await modal.locator("#zoteroLocalOnly").isChecked());
    assert.ok(await submit.isDisabled());
    await box(1).click();
    await submit.click();
    await modal.locator(".zoteroSummary").waitFor();
    assert.match(
      await modal.locator(".zoteroSummary").innerText(),
      /新增 1 篇.*失败 0 篇/,
    );
    await modal.locator('[data-do="close"]').click();
    await w.locator(".item[data-id]").waitFor();
    assert.match(
      await w.locator(".item[data-id]").innerText(),
      /Study <img src=x onerror=1> & "quotes"/,
    );
    assert.ok(
      await w.evaluate(async () => {
        const id = (await desk.call("state")).list[0].id;
        return (await desk.call("pdf", { id })).length > 0;
      }),
    );
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const rows = db.prepare("SELECT * FROM connector_links").all();
      assert.equal(rows.length, 1);
      const link = rows[0];
      assert.equal(link.connector, "zotero");
      assert.equal(link.library_id, "1");
      assert.equal(link.attachment_key, "ATT00001");
      const get = (k) =>
        JSON.parse(db.prepare("SELECT v FROM kv WHERE k=?").get(k).v);
      const paper = get(link.paper_id);
      assert.equal(paper.title, title);
      assert.equal(paper.local, true);
      assert.deepEqual(get("jobs"), []);
      assert.ok(
        !fs.existsSync(path.join(libDir, "originals", paper.id + ".pdf")),
        "引用导入不应复制原件",
      );
    } finally {
      db.close();
    }
    await button.click();
    await box(1).waitFor();
    assert.equal(
      await modal
        .locator(".zoteroItem")
        .filter({ hasText: title })
        .locator(".zoteroBadge")
        .innerText(),
      "已导入",
    );
    // A file can disappear after preview. Retain the exact failed selection for retry.
    const pdf = path.join(source, "storage", "ATT00002", "paper.pdf");
    const bytes = fs.readFileSync(pdf);
    await box(1).click();
    await box(2).click();
    fs.unlinkSync(pdf);
    await submit.click();
    await modal.locator('[role="alert"]').waitFor();
    assert.match(
      await modal.locator(".zoteroSummary").innerText(),
      /失败 1 篇/,
    );
    assert.equal(await box(1).isChecked(), false);
    assert.ok(await box(2).isChecked());
    assert.ok(await submit.isDisabled());
    // A failed status check must not discard the pending retry.
    const sqlite = path.join(source, "zotero.sqlite");
    fs.renameSync(sqlite, sqlite + ".offline");
    await modal.locator("#zoteroRefresh").click();
    await modal.locator(".zoteroEmpty[role=alert]").waitFor();
    assert.equal(await modal.locator(".zoteroItem").count(), 0);
    assert.ok(await submit.isDisabled());
    fs.renameSync(sqlite + ".offline", sqlite);
    fs.writeFileSync(pdf, bytes);
    await modal.locator("#zoteroRefresh").click();
    await w.waitForFunction(
      () => !document.querySelector("#zoteroImportBtn").disabled,
    );
    assert.ok(await box(2).isChecked());
    await submit.click();
    await modal.getByText(/新增 1 篇.*失败 0 篇/).waitFor();
    await modal.locator('[data-do="close"]').click();
    await checkLateResponses(w);
    await checkRetryLifecycle(w);
    assert.deepEqual(errors, []);
    console.log(
      "PASS Zotero modal, escaping, real PDFs, SQLite links, imported badge and failed selection retry",
    );
  } finally {
    await app.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
