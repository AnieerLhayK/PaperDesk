const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const test = require("node:test");
const { resolveCodexBin } = require("../codex-bin.cjs");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(__dirname, "codex-bin-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function put(relative) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "fixture");
    return fs.realpathSync(file);
  }
  return { root, put };
}
const x64 =
  "@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe";
const arm64 =
  "@openai/codex-win32-arm64/vendor/aarch64-pc-windows-msvc/bin/codex.exe";
const nested = "node_modules/@openai/codex/node_modules/";

test("default discovery selects the running Node architecture", (t) => {
  const { root, put } = fixture(t);
  const binaries = { x64: put(nested + x64), arm64: put(nested + arm64) };
  const env = { PATH: root };
  if (binaries[process.arch]) {
    assert.equal(resolveCodexBin(env), binaries[process.arch]);
  } else {
    assert.throws(() => resolveCodexBin(env), /Codex CLI/);
  }
});

test("an explicit executable wins and an invalid override never falls back", (t) => {
  const { root, put } = fixture(t);
  const env = { PATH: path.dirname(put("path/codex.exe")) };
  const override = put("custom CLI/codex.exe");
  assert.equal(
    resolveCodexBin({ ...env, PAPERDESK_CODEX_BIN: override }),
    override,
  );
  for (const value of [
    "relative.exe",
    root,
    path.join(root, "missing.exe"),
    put("codex.cmd"),
  ]) {
    assert.throws(
      () => resolveCodexBin({ ...env, PAPERDESK_CODEX_BIN: value }),
      /PAPERDESK_CODEX_BIN/,
    );
  }
});
test("PATH skips relative directories and uses the first native installation", (t) => {
  const { root, put } = fixture(t);
  const first = put("with spaces/codex.exe"),
    last = put("other/codex.exe");
  put("codex.exe");
  const dirs = [
    "",
    path.relative(process.cwd(), root),
    '"' + path.dirname(first) + '"',
    path.dirname(last),
  ];
  assert.equal(resolveCodexBin({ PATH: dirs.join(path.delimiter) }), first);
});
test("npm nested and hoisted packages use the process architecture, never the shim", (t) => {
  const { root, put } = fixture(t);
  const env = { PATH: root };
  put("codex.cmd");
  assert.throws(() => resolveCodexBin(env, "x64"), /Codex CLI/);
  const hoisted = put("node_modules/" + x64);
  assert.equal(resolveCodexBin(env, "x64"), hoisted);
  const native = put(nested + arm64);
  assert.equal(resolveCodexBin(env, "arm64"), native);
  fs.unlinkSync(path.join(root, "codex.cmd"));
  const nestedX64 = put(nested + x64);
  assert.equal(resolveCodexBin(env, "x64"), nestedX64);
  assert.throws(() => resolveCodexBin(env, "ia32"), /Codex CLI/);
});
test("legacy APPDATA is a fallback and missing environment variables are safe", (t) => {
  const { root, put } = fixture(t);
  assert.throws(() => resolveCodexBin({}), /Codex CLI/);
  for (const [arch, suffix] of [
    ["x64", x64],
    ["arm64", arm64],
  ]) {
    const file = put("npm/" + nested + suffix);
    assert.equal(resolveCodexBin({ APPDATA: root }, arch), file);
  }
  const direct = put("codex.exe");
  assert.equal(resolveCodexBin({ APPDATA: root, PATH: root }, "x64"), direct);
});
test("login, status and exec keep separate account homes and use the same native binary", async (t) => {
  const { root, put } = fixture(t);
  const bin = put("codex.exe");
  const cp = require("node:child_process");
  const calls = [];
  const previous = process.env;
  process.env = { ...previous, LOCALAPPDATA: root, PAPERDESK_CODEX_BIN: bin };
  t.after(() => {
    process.env = previous;
    delete require.cache[require.resolve("../ai.cjs")];
  });
  t.mock.method(require("node:os"), "homedir", () => root);
  t.mock.method(cp, "execFileSync", () => "0");
  function record(file, args, options) {
    assert.equal(file, bin);
    assert.equal(options.shell, false);
    calls.push([args.slice(0, 2).join(" "), options.env.CODEX_HOME]);
  }
  t.mock.method(cp, "spawnSync", (...args) => {
    record(...args);
    return { status: 0, stdout: "Logged in using ChatGPT", stderr: "" };
  });
  t.mock.method(cp, "spawn", (file, args, options) => {
    record(file, args, options);
    if (args[0] === "exec") throw Error("mock execution");
    const child = new (require("node:events").EventEmitter)();
    queueMicrotask(() => child.emit("close", 0));
    return child;
  });
  const ai = require("../ai.cjs");
  const extra = "extra-00000000-0000-0000-0000-000000000001";
  for (const [account, home] of [
    ["main", path.join(root, ".codex")],
    ["small", path.join(root, "Codex-Small")],
    [extra, path.join(root, "PaperDesk", extra)],
  ]) {
    await ai.login(root, account);
    assert.equal(ai.status(root, account), "ChatGPT 已登录");
    await assert.rejects(
      ai.ask("test", root, null, { account }),
      /mock execution/,
    );
    assert.deepEqual(calls.splice(0), [
      ["login", home],
      ["login status", home],
      ["login status", home],
      ["exec --ephemeral", home],
    ]);
  }
});
