const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { _electron } = require("playwright-core");
const project = path.resolve(__dirname, "..");
const { stageTestApp, testLaunchOptions } = require("./helpers/stage-app.cjs");
const { migrateLegacyData } = require("../src/main/storage/paths.cjs");
const { dir, dataDir, libDir } = stageTestApp(project, "library-ui-");
const dbDir = path.join(dir, "Library");
fs.mkdirSync(dbDir, { recursive: true });
const db = new DatabaseSync(path.join(dbDir, "paperdesk.db"));
db.exec("CREATE TABLE kv(k TEXT PRIMARY KEY, v TEXT NOT NULL)");
const save = (key, obj) =>
  db.prepare("INSERT INTO kv VALUES (?,?)").run(key, JSON.stringify(obj));
const cats = [
  "通信",
  "深度学习",
  "通信/通感一体化 ISAC",
  "数学与优化",
  "通信/智能通信",
  "待分类",
  "通信/智能通信/信道估计",
];
save("prefs", {
  cats,
  paused: true,
  auto: false,
  theme: "light",
  consent: false,
});
for (let i = 0; i < 5; i++) {
  let id = String(i + 1).padStart(64, "0");
  save(id, {
    id,
    category: "待分类",
    title:
      i === 1
        ? "Random Forests"
        : "Channel measurements in wireless sensor networks and design of next-generation multi-antenna communication systems " +
          i,
    tags: [],
    author: "",
    page: 1,
    lang: "英文",
    added: 10 - i,
    status: i === 1 ? 1 : 0,
    total: 28,
    translations: {},
    pages: ["sample"],
    local: true,
  });
}
db.close();
const legacyDb = path.join(dbDir, "paperdesk.db");
const original = fs.readFileSync(legacyDb);
const migration = migrateLegacyData(dir, dataDir);
assert.equal(migration.status, "migrated");
assert.equal(JSON.parse(fs.readFileSync(migration.marker, "utf8")).from, dir);
assert.deepEqual(fs.readFileSync(path.join(libDir, "paperdesk.db")), original);

(async () => {
  let app;
  try {
    app = await _electron.launch({
      ...testLaunchOptions(dir),
      timeout: 16000,
    });
    const w = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(
        false,
      ),
    );
    w.setDefaultTimeout(14000);
    w.on("pageerror", (err) => console.error(err));
    await w.waitForSelector(".item[data-id]");
    const first = w.locator(".item[data-id]").first();
    await first.click({ button: "right" });
    assert.equal(await w.locator("#paperMenu").count(), 1);
    await w.keyboard.press("Escape");
    await w.waitForSelector("#paperMenu", { state: "detached" });
    const metrics = () =>
      w.evaluate(() => {
        const el = document.querySelector("#shelf");
        return {
          top: el.scrollTop,
          max: el.scrollHeight - el.clientHeight,
          bottom: el.getBoundingClientRect().bottom,
          viewport: innerHeight,
          last: document
            .querySelector(".item:last-child")
            .getBoundingClientRect().bottom,
        };
      });
    const wheel = async (delta) => {
      const before = await metrics();
      const target = Math.min(before.max, Math.max(0, before.top + delta));
      await w.mouse.move(660, 530);
      await w.mouse.wheel(0, delta);
      await w.waitForFunction(
        (t) => Math.abs(document.querySelector("#shelf").scrollTop - t) < 1,
        target,
        { polling: 50 },
      );
      return metrics();
    };
    const edit = w.locator("[data-do=edit]").nth(1);
    for (const [width, height] of [
      [1440, 890],
      [1040, 680],
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, size) =>
          BrowserWindow.getAllWindows()[0].setContentSize(...size),
        [width, height],
      );
      await w.waitForTimeout(200);
      const start = await metrics(),
        small = await wheel(12),
        end = await wheel(2100);
      console.log({ start, small, end });
      {
        assert.equal(start.bottom, start.viewport);
        assert(small.top > 0);
        assert(
          end.top > small.top &&
            Math.abs(end.top - end.max) < 1 &&
            end.last <= end.bottom,
        );
        assert.equal((await wheel(-2100)).top, 0);
      }
    }
    const paths = await w
      .locator("[data-cat]")
      .evaluateAll((els) => els.map((el) => el.dataset.cat));
    await w.locator("[data-do=fold]").first().click();
    await edit.click();
    const select = w.locator("#fcategory");
    console.log(
      "category control:",
      await select.evaluate((el) => [
        el.tagName,
        el.value,
        Array.from(el.options || [], (o) => o.value),
      ]),
    );
    assert.equal(paths.length, cats.length);
    assert.deepEqual(
      await select.evaluate((el) =>
        Array.from(el.options, (o) => o.value).filter(Boolean),
      ),
      paths,
    );
    assert.equal(await select.inputValue(), "待分类");
    const target = "通信/智能通信/信道估计";
    await select.selectOption(target);
    await w.click("[data-do=save]");
    await w.waitForSelector("dialog:not([open])", { state: "attached" });
    await edit.click();
    assert.equal(await select.inputValue(), target);
    await select.selectOption("");
    await w.fill("#newCategory", "深度学习/图模型");
    await w.click("[data-do=save]");
    await w.waitForSelector('[data-cat="深度学习/图模型"]');
    await edit.click();
    assert.equal(await select.inputValue(), "深度学习/图模型");
    await w.click('dialog [data-do="close"]');
    const paper = w.locator(".item[data-id]").nth(1);
    const id = await paper.getAttribute("data-id");
    const row = w.locator('.item[data-id="' + id + '"]');
    await row.locator('[data-do="editTags"]').first().click();
    await w.fill("#tagInput", "组会，待复现,组会");
    await w.locator("#tagInput").press("Enter");
    await row.getByRole("button", { name: "待复现", exact: true }).waitFor();
    assert.deepEqual(
      await w.evaluate(
        async (id) => (await desk.call("info", { id })).tags,
        id,
      ),
      ["组会", "待复现"],
    );
    await row.getByRole("button", { name: "待复现", exact: true }).click();
    await w.waitForFunction(
      () => document.querySelectorAll(".item[data-id]").length === 1,
    );
    await w.click('[data-do="clearTag"]');
    assert.equal(await w.locator(".item[data-id]").count(), 5);
    await w.fill("#query", "组会");
    await w.waitForFunction(
      () => document.querySelectorAll(".item[data-id]").length === 1,
    );
    await row.locator('button[data-do="editTags"]').click();
    assert.equal(await w.inputValue("#tagInput"), "组会, 待复现");
    await w.fill("#tagInput", "组会");
    await w.locator("#tagInput").press("Enter");
    await row
      .getByRole("button", { name: "待复现", exact: true })
      .waitFor({ state: "detached" });
    const saved = new DatabaseSync(path.join(libDir, "paperdesk.db"), {
      readOnly: true,
    });
    assert.deepEqual(
      JSON.parse(saved.prepare("select v from kv where k=?").get(id).v).tags,
      ["组会"],
    );
    saved.close();
    await w.click('[data-do="settings"]');
    await w.click('[data-do="health"]');
    await w.getByText(/已检查 5 篇 · 无可用原文 5 篇/).waitFor();
    assert.equal(await w.locator("#healthRows button").count(), 5);
    await w.click('dialog [data-do="close"]');
    await w.click('[data-do="settings"]');
    await w.click('[data-do="backup"]');
    assert.equal(await w.inputValue("#days"), "0");
    await w.selectOption("#days", "7");
    await w.click("#schedule");
    await w
      .locator("#history")
      .getByText(/自动 · 轻量/)
      .waitFor();
    assert.equal(await w.inputValue("#days"), "7");
    await w.click("#schedule");
    await w.waitForFunction(() => !document.querySelector("#backupView").inert);
    assert.equal(await w.locator("#history button").count(), 1);
    console.log("PASS: file health report and scheduled light snapshot");
    console.log(
      "PASS: tag editing, filtering, persistence, dropdown order, collapsed subfolders, save, reopen and scroll",
    );
  } finally {
    if (app) await app.close();
  }
  await largeShelf();
  assert.deepEqual(fs.readFileSync(legacyDb), original);
  assert.throws(() => migrateLegacyData(dir, dataDir), /Ambiguous/);
  console.log(
    "PASS: SQLite migration, original preserved and conflict refused",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

async function largeShelf() {
  const stage = stageTestApp(project, "large-shelf-");
  fs.mkdirSync(stage.libDir, { recursive: true });
  const store = require("../src/main/storage/database.cjs").openDatabase(
    stage.libDir,
  );
  const folders = Array.from({ length: 100 }, (_, i) => "Group/" + i);
  try {
    store.save(
      Array.from({ length: 10000 }, (_, i) => ({
        id: (i + 1).toString(16).padStart(64, "0"),
        title: "Paper " + i,
        category: folders[i % 100],
        added: i,
        status: 0,
        local: true,
        owned: false,
        tags: [],
        total: 1,
        page: 1,
        pages: [i === 0 ? "Last-page needle" : "short sample"],
        translations: {},
      })),
      [],
      {
        paused: true,
        auto: false,
        consent: false,
        cats: ["Group", ...folders],
      },
    );
  } finally {
    store.close();
  }
  const app = await _electron.launch(testLaunchOptions(stage.dir));
  try {
    const w = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(
        false,
      ),
    );
    const rows = w.locator("#shelf .item[data-id]");
    await rows.first().waitFor();
    assert.equal(await rows.count(), 100);
    assert.equal(
      await w.locator('[data-cat="Group"] small').innerText(),
      "10000",
    );
    await w.locator('#shelf [data-page="1"]').first().click();
    assert.equal(await rows.first().locator("h3").innerText(), "Paper 9899");
    await w.fill("#query", "NEEDLE");
    await w.waitForFunction(
      () => document.querySelectorAll("#shelf .item[data-id]").length === 1,
    );
    assert.equal(await rows.first().locator("h3").innerText(), "Paper 0");
    await w.fill("#query", "");
    await w.waitForFunction(
      () =>
        document.querySelector("#shelf .item[data-id] h3")?.textContent ===
        "Paper 9999",
    );
    assert.equal(await rows.count(), 100);
    console.log(
      "PASS: 10,000 records, nested counts, 100 rows per page, cross-page text search and reset",
    );
  } finally {
    await app.close();
  }
}
