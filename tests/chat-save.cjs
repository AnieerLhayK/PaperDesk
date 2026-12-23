const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { _electron } = require("playwright-core"),
  { PDFDocument } = require("pdf-lib");
const root = path.resolve(__dirname, "..");
fs.mkdirSync(path.join(root, "tmp"), { recursive: true });
const dir = fs.mkdtempSync(path.join(root, "tmp", "chat-test-"));
const data = path.join(dir, "tmp/test"),
  lib = path.join(data, "Library");
for (const file of [
  "main.cjs",
  "package.json",
  "providers.cjs",
  "reading.cjs",
  "preload.cjs",
  "papers.cjs",
  "ai.cjs",
  "codex-bin.cjs",
  "figures.cjs",
  "figure_layout.py",
  "finder.cjs",
])
  fs.copyFileSync(path.join(root, file), path.join(dir, file));
fs.cpSync(path.join(root, "ui"), path.join(dir, "ui"), { recursive: true });
fs.symlinkSync(
  path.join(root, "node_modules"),
  path.join(dir, "node_modules"),
  "junction",
);
fs.appendFileSync(
  path.join(dir, "ai.cjs"),
  [
    'module.exports.profile = id => require("path").join(__dirname,"fixture-"+id);',
    "module.exports.status=()=> 'ChatGPT 已登录';",
    "module.exports.ask=async(prompt,cwd,img,route,signal)=>{if(prompt.includes('候选：'))return JSON.stringify({answer:'找到一篇',matches:[{id:1,reason:'two antennas'}]});if(prompt.includes('整理同一篇'))return '## 合并后的笔记\\n\\n旧笔记与新观点，公式 $x^2$';if(prompt.includes('依据论文用中文回答'))return route.model+' '+route.effort;if(prompt.includes('严格 JSON'))return JSON.stringify({summary:'模拟精读摘要'});if(prompt.includes('第2页')&&!require('fs').existsSync('" +
      path.join(dir, "continue").replaceAll("\\", "/") +
      "'))return new Promise((resolve,reject)=>{const t=setInterval(()=>{if(require('fs').existsSync('" +
      path.join(dir, "continue").replaceAll("\\", "/") +
      "')){clearInterval(t);resolve('模拟译文2')}},100);signal.addEventListener('abort',()=>{clearInterval(t);reject(Error('interrupted'))},{once:true})});return '模拟译文'+(prompt.includes('第2页')?'2':'1')};",
  ].join("\n"),
);
for (const id of ["main", "small"]) {
  const fixture = path.join(dir, "fixture-" + id);
  fs.mkdirSync(fixture);
  fs.writeFileSync(
    path.join(fixture, "config.toml"),
    'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "medium"\n',
  );
}
if (process.argv.includes("--attachments")) {
  const main = path.join(dir, "main.cjs");
  fs.writeFileSync(
    main,
    fs
      .readFileSync(main, "utf8")
      .replace(
        'case "info":',
        'case "info": if(p)return {...p,figures:{1:[{label:1,rect:[0,0,0.8,0.3]}]},translations:{...p.translations,1:"实验结果\\n[[FIG:1]]\\n图 1. 样例"}};',
      ),
  );
  fs.appendFileSync(
    path.join(dir, "ai.cjs"),
    `\nconst mockAsk=module.exports.ask;
  module.exports.ask=async(prompt,cwd,img,route,signal)=>{
    if(img){
      if(route.account==="main")throw Error("已到用量上限");
      return [route.account,img.length,prompt.includes("实验结果")&&prompt.includes("附件 1：图 1")].join(":");
    }
    return mockAsk(prompt,cwd,img,route,signal);
  };`,
  );
}
let app, w;
const errors = [];
async function until(test) {
  for (let i = 0; i < 160; i++) {
    if (await w.evaluate(test)) return;
    await w.waitForTimeout(100);
  }
  throw Error("Timeout: " + test);
}
async function launch() {
  app = await _electron.launch({
    args: [dir, "--paperdesk-test"],
    timeout: 18000,
  });
  w = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false),
  );
  w.setDefaultTimeout(14000);
  w.on("pageerror", (e) => {
    errors.push(e.message);
    console.log(e.message);
  });
  await w.waitForSelector("#nav button");
}
const click = async (k, v) =>
  w
    .locator(
      '[data-do="' +
        k +
        '"]' +
        (v === undefined ? "" : '[data-v="' + v + '"]') +
        ":visible",
    )
    .first()
    .click();
const get = async () =>
  w.evaluate(async () => {
    const s = await desk.call("state");
    return desk.call("info", { id: s.list[0].id });
  });
function mockServer() {
  globalThis.fetch = async (url, o) => {
    if (
      url === "https://api.deepseek.com/models" &&
      o.headers.Authorization === "Bearer fake-for-test-only"
    )
      return Response.json({ data: [{ id: "deepseek-flash" }] });
    if (
      url === "https://api.deepseek.com/anthropic/v1/messages" &&
      o.headers["x-api-key"] === "fake-for-test-only" &&
      JSON.parse(o.body).model === "deepseek-flash"
    ) {
      const events = [
        {
          type: "message_start",
          message: { usage: { input_tokens: 5, output_tokens: 0 } },
        },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: JSON.parse(o.body).messages[0].content[0].text.includes(
              "候选：",
            )
              ? JSON.stringify({
                  answer: "DSH 找到了",
                  matches: [{ id: 1, reason: "two antennas" }],
                })
              : "DSH 成功",
          },
        },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 5 },
        },
        { type: "message_stop" },
      ];
      return new Response(
        events
          .map(
            (e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n",
          )
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    if (
      url === "https://example.invalid/v1/chat/completions" &&
      o.headers.Authorization === "Bearer fake-custom"
    )
      return Response.json({
        choices: [{ message: { content: "custom OK" } }],
      });
    throw Error("Unexpected URL");
  };
}
(async () => {
  try {
    const f = path.join(dir, "sample.pdf"),
      pdf = await PDFDocument.create();
    pdf.setTitle("PaperDesk Demonstration");
    for (let n = 1; n <= 2; n++)
      pdf
        .addPage()
        .drawText(
          "This is a local demonstration of two wireless antennas. Page " + n,
          { x: 40, y: 670, size: 14 },
        );
    fs.writeFileSync(f, await pdf.save());
    await launch();
    await w.evaluate(async (file) => {
      await desk.call("drop", { files: [file] });
      await desk.call("prefs", { consent: true });
      await desk.call("import", { file });
    }, f);
    await until(async () => {
      const s = await desk.call("state");
      return s.jobs[0]?.page === 2 && s.list[0].translated === 1;
    });
    const original = await get();
    assert.equal(original.summary, "模拟精读摘要");
    await click("finder");
    await w.fill("#memory", "记得有一篇论文提到了两根无线天线，请帮我找出来");
    await click("seek");
    await w.waitForSelector("#matches .hit", { timeout: 90000 });
    console.log(await w.innerText("#matches"));
    await click("found");
    await w.waitForSelector(".textLayer span");
    if (process.argv.includes("--attachments")) {
      await click("mode", 1);
      await w.locator("[data-figure]").first().click({ button: "right" });
      await click("addFigure");
      await w.waitForSelector(".attachment img");
      assert(
        await w.evaluate(
          () => document.querySelector(".attachment img").naturalWidth >= 1300,
        ),
      );
      await click("removeImage");
      await w.evaluate(() => {
        const range = document.createRange();
        range.selectNodeContents(
          document.querySelector("#translationPage .md"),
        );
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      });
      await w
        .locator("#paper")
        .dispatchEvent("mouseup", { clientX: 400, clientY: 230 });
      await click("quote");
      await w.waitForSelector(".attachment img");
      await w.evaluate(async () => {
        const c = document.createElement("canvas");
        const data = new DataTransfer();
        data.items.add(
          new File(
            [await new Promise((resolve) => c.toBlob(resolve))],
            "test.png",
            { type: "image/png" },
          ),
        );
        document
          .querySelector("#question")
          .dispatchEvent(new ClipboardEvent("paste", { clipboardData: data }));
      });
      await w.waitForFunction(
        () => document.querySelectorAll(".attachment").length === 2,
      );
      await w.fill("#question", "图文测试");
      await click("send");
      await click("switchAccount", "small");
      await until(async () => {
        const s = await desk.call("state");
        return (
          s.account === "small" &&
          (await desk.call("info", { id: s.list[0].id })).chat.length > 0
        );
      });
      assert.equal((await get()).chat[0].a, "small:2:true");
      fs.writeFileSync(path.join(dir, "continue"), "ok");
      await until(async () => !(await desk.call("state")).jobs.length);
      assert.equal((await get()).translations[2].trim(), "模拟译文2");
      await app.close();
      await launch();
      assert.equal(
        await w.evaluate(async () => (await desk.call("state")).account),
        "small",
      );
      assert.deepEqual(errors, []);
      console.log(
        "image selection, paste, quota switch, resume and restart passed",
      );
      return;
    }
    await click("next");
    await click("mode", 1);
    await w.waitForSelector(".jobInfo");
    console.log(await w.innerText(".jobInfo"));
    await w.evaluate(() => desk.call("prefs", { paused: true }));
    await click("mode", 0);
    await click("prev");
    await w.waitForSelector(".textLayer span");
    assert.equal(await w.inputValue("#chatLevel"), "medium");
    assert.equal(
      await w.locator("#chatModel option:checked").innerText(),
      "GPT-6.2-Sol",
    );
    await w.screenshot({ path: path.join(root, "tmp", "picker-test.png") });
    await w.selectOption("#chatModel", { label: "跟随 Codex 默认" });
    await click("refreshModels");
    await w.waitForTimeout(250);
    console.log("follow:", await w.innerText("#modelHint"));
    await w.selectOption("#chatModel", { label: "GPT-6.2-Sol" });
    await click("api");
    await w.fill("#apiKey", "fake-for-test-only");
    await app.evaluate(mockServer);
    await click("discover");
    await w.waitForFunction(() =>
      document.querySelector("#apiNotice").innerText.includes("成功"),
    );
    await click("saveApi");
    await w.waitForFunction(() => !document.querySelector("dialog").open);
    assert(
      !fs
        .readFileSync(path.join(data, "Connections", "api.bin"))
        .includes("fake-for-test-only"),
    );
    assert(
      !JSON.stringify(await w.evaluate(() => desk.call("models"))).includes(
        "fake-for-test-only",
      ),
    );
    await w.selectOption("#chatModel", { label: "deepseek-flash" });
    await click("back");
    await click("finder");
    await w.fill("#memory", "two antennas");
    await click("seek");
    await w.waitForFunction(() =>
      document.querySelector("#matches")?.textContent.includes("DSH 找到了"),
    );
    await click("found");
    await w.waitForSelector(".textLayer span");
    await w.fill("#question", "模拟测试");
    await click("send");
    await click("confirmAI");
    async function markWords() {
      await w.waitForSelector(".textLayer span");
      await w.evaluate(() => {
        const text = document.querySelector(".textLayer span").firstChild;
        const range = document.createRange();
        range.setStart(text, 5);
        range.setEnd(text, 15);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
      await w
        .locator("#paper")
        .dispatchEvent("mouseup", { clientX: 300, clientY: 250 });
      await click("mark");
    }
    await click("side", 2);
    await markWords();
    await w.waitForSelector(".highlightOverlay span");
    const colored = w.locator(".highlightOverlay span");
    const originalText = w.locator(".textLayer span").first();
    assert(
      (await colored.boundingBox()).width <
        (await originalText.boundingBox()).width,
    );
    const height = (await colored.boundingBox()).height;
    await click("in");
    await w.waitForFunction(
      (h) =>
        document
          .querySelector(".highlightOverlay span")
          ?.getBoundingClientRect().height > h,
      height,
    );
    await markWords();
    assert.equal(await w.locator('[data-do="unmark"]').count(), 1);
    await click("unmark");
    await w.waitForSelector(".highlightOverlay", { state: "detached" });
    assert.equal(await w.locator('[data-do="unmark"]').count(), 0);
    await markWords();
    await w.waitForSelector(".highlightOverlay span");
    await click("side", 1);
    await click("sideNoteEdit");
    await w.fill("#notes", "即时保存测试");
    await w.locator("#notes").press("End");
    await w.keyboard.type("123");
    await w.waitForFunction(() =>
      document.querySelector("#saved").textContent.includes("已保存"),
    );
    const rd = path.join(lib, "reading", original.id);
    assert(
      fs
        .readFileSync(path.join(rd, "笔记与高亮.md"), "utf8")
        .includes("即时保存测试123"),
    );
    assert(
      fs
        .readFileSync(path.join(rd, "摘要.md"), "utf8")
        .includes("模拟精读摘要"),
    );
    assert(
      fs
        .readFileSync(path.join(rd, "中文译文.md"), "utf8")
        .includes("模拟译文1"),
    );
    const isolated = app.process();
    const instance = await app.evaluate(({ app }) => [
      app.getAppPath(),
      app.getPath("userData"),
      process.pid,
    ]);
    assert.deepEqual(instance.slice(0, 2), [dir, path.join(data, "Cache")]);
    const died = new Promise((r) => isolated.once("exit", r));
    await app
      .evaluate(({ app }, expected) => {
        if (
          app.getAppPath() === expected &&
          process.argv.includes("--paperdesk-test")
        )
          process.kill(process.pid, "SIGKILL");
      }, dir)
      .catch(() => {});
    await died;
    app = null;
    console.log("abrupt exit after first page and last edit");
    fs.writeFileSync(
      path.join(dir, "main.cjs"),
      "(" +
        mockServer.toString() +
        ")();\n" +
        fs.readFileSync(path.join(dir, "main.cjs"), "utf8"),
    );

    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(path.join(lib, "paperdesk.db"));
    const row = db.prepare("select v from kv where k=?").get(original.id);
    const record = JSON.parse(row.v);
    const legacyMark = { page: 1, text: "wireless antennas" };
    record.marks.push(legacyMark, legacyMark);
    db.prepare("update kv set v=? where k=?").run(
      JSON.stringify(record),
      original.id,
    );
    db.close();
    await launch();
    await app.evaluate(mockServer);
    let p = await get();
    assert.equal(p.notes, "即时保存测试123");
    assert.equal(p.marks.length, 2);
    assert.equal(p.translations[1].trim(), "模拟译文1");
    assert.equal(p.summary, original.summary);
    console.log("recovered notes, highlights, translation, summary");
    await until(async () => {
      const s = await desk.call("state");
      return s.jobs[0]?.page === 2 || s.jobs.some((j) => j.error);
    });
    const state = await w.evaluate(() => desk.call("state"));
    console.log(
      "queue",
      state.jobs.map((j) => j.error || j.type),
    );
    p = await get();
    assert.equal(p.chat[0]?.a, "DSH 成功");
    await click("read");
    await w.waitForSelector(".textLayer span");
    await w.waitForFunction(
      () => document.querySelectorAll(".highlightOverlay span").length === 2,
    );
    await click("side", 2);
    await click("unmark", p.marks.find((m) => !m.source).id);
    await w.waitForFunction(
      () => document.querySelectorAll(".highlightOverlay span").length === 1,
    );
    assert.equal((await get()).marks.length, 1);
    await click("side", 0);
    assert.equal(
      await w.locator("#chatModel option:checked").innerText(),
      "deepseek-flash",
    );
    assert.equal(await w.inputValue("#notes"), "即时保存测试123");
    await w.selectOption("#chatModel", { label: "GPT-6.2-Sol" });
    fs.writeFileSync(path.join(dir, "continue"), "ok");
    await w.evaluate(() => desk.call("prefs", { paused: false }));

    await until(async () => !(await desk.call("state")).jobs.length);
    assert.equal((await get()).translations[2].trim(), "模拟译文2");
    await w.selectOption("#chatModel", { label: "GPT-6.2-Sol" });
    await w.fill("#question", "测试路由");
    await click("send");
    await until(async () => {
      let s = await desk.call("state");
      return (await desk.call("info", { id: s.list[0].id })).chat.length === 2;
    });
    assert.equal((await get()).chat[1].a, "gpt-6.2-sol medium");
    await click("saveAnswer");
    await until(async () => {
      const s = await desk.call("state");
      return (await desk.call("info", { id: s.list[0].id })).notes.includes(
        "合并后的笔记",
      );
    });
    await click("back");
    await click("view", "7");
    await click("fullNote");
    await w.waitForSelector("#wholeNote .katex");
    await click("editFullNote");
    await w.fill("#fullNoteText", "## 手动编辑\n\n$x_1$");
    await click("saveFullNote");
    await w.waitForSelector("#wholeNote .katex");
    await click("notePaper");
    await w.waitForSelector(".textLayer span");
    const before = await w
      .locator("#assistant")
      .evaluate((el) => el.offsetWidth);
    const divider = await w.locator("#assistantDivider").boundingBox();
    await w.mouse.move(divider.x + divider.width / 2, divider.y + 40);
    await w.mouse.down();
    await w.mouse.move(divider.x - 150, divider.y + 40, { steps: 5 });
    await w.mouse.up();
    assert(
      (await w.locator("#assistant").evaluate((el) => el.offsetWidth)) > before,
    );
    await click("api");
    await w.selectOption("#apiProvider", "custom");
    await w.fill("#apiBase", "https://example.invalid/v1");
    await w.fill("#apiModels", "demo");
    await w.fill("#apiKey", "fake-custom");
    await click("saveApi");
    await w.selectOption("#chatModel", { label: "demo" });
    await w.fill("#question", "测试兼容");
    await click("send");
    await click("confirmAI");
    await until(async () => {
      let s = await desk.call("state");
      return (await desk.call("info", { id: s.list[0].id })).chat.length === 3;
    });
    assert.equal((await get()).chat[2].a, "custom OK");
    const backup = await w.evaluate(() => desk.call("backup"));
    assert(fs.existsSync(path.join(backup, "reading", p.id, "笔记与高亮.md")));
    assert(
      !fs
        .readFileSync(path.join(backup, "paperdesk.db"))
        .includes("fake-for-test-only"),
    );
    await w.selectOption("#chatModel", { label: "deepseek-flash" });
    const second = await PDFDocument.load(fs.readFileSync(f));
    second.setTitle("Second demonstration");
    const fresh = path.join(dir, "second.pdf");
    fs.writeFileSync(fresh, await second.save());
    await w.evaluate(async (file) => {
      await desk.call("drop", { files: [file] });
      await desk.call("import", { file });
    }, fresh);
    await until(async () => {
      const s = await desk.call("state");
      const p = s.list.find((d) => d.title === "Second demonstration");
      return p?.translated === 2;
    });
    const state2 = await w.evaluate(() => desk.call("state"));
    const freshDoc = await w.evaluate(
      (id) => desk.call("info", { id }),
      state2.list.find((d) => d.title === "Second demonstration").id,
    );
    assert.equal(freshDoc.translations[1].trim(), "DSH 成功");
    assert.deepEqual(errors, []);
    console.log(
      "PASS: codex, encrypted storage, mock DSH and compatible endpoint, recovery, resume and backup",
    );
  } finally {
    if (app) await app.close();
    fs.unlinkSync(path.join(dir, "node_modules"));
    console.log(dir);
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
