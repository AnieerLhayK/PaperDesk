const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");

function resolveCodexHome(env = process.env, homedir = os.homedir) {
  const override = env.PAPERDESK_CODEX_HOME?.trim();
  if (override) return { home: override, source: "paperdesk_env" };
  const home = env.CODEX_HOME?.trim();
  return home
    ? { home, source: "codex_home" }
    : { home: path.join(homedir(), ".codex"), source: "default" };
}

// On Windows, a single leading slash still depends on the current drive.
function absolute(file) {
  return (
    path.isAbsolute(file) &&
    (process.platform !== "win32" || path.parse(file).root.length > 1)
  );
}

function resolveCodexBin({
  env = process.env,
  arch = process.arch,
  appData = env.APPDATA,
  existsSync = fs.existsSync,
  lstatSync = fs.lstatSync,
  realpathSync = fs.realpathSync,
} = {}) {
  let unusable = false;
  const invalid = {
    ok: false,
    state: "cli_unusable",
    error: "Codex CLI 配置不可用",
  };
  function native(file, source) {
    try {
      if (!absolute(file) || !existsSync(file)) return;
      unusable = true;
      if (!/\.exe$/i.test(file) || !lstatSync(file).isFile()) return;
      const bin = realpathSync(file);
      if (absolute(bin) && /\.exe$/i.test(bin))
        return { ok: true, bin, source };
    } catch {
      unusable = true;
    }
  }
  const explicit = env.PAPERDESK_CODEX_BIN?.trim();
  if (explicit !== undefined)
    return (explicit && native(explicit, "paperdesk_env")) || invalid;
  const target =
    arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : null;
  function vendor(modules, source) {
    if (!target) return;
    return native(
      path.join(
        modules,
        "@openai",
        "codex-win32-" + arch,
        "vendor",
        target + "-pc-windows-msvc",
        "bin",
        "codex.exe",
      ),
      source,
    );
  }
  for (const raw of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    const entry = raw.trim().replace(/^"(.+)"$/, "$1");
    if (!absolute(entry)) continue;
    const direct = native(path.join(entry, "codex.exe"), "path");
    if (direct) return direct;
    const modules = path.join(entry, "node_modules"),
      pkg = path.join(modules, "@openai", "codex");
    if (existsSync(path.join(entry, "codex.cmd")) || existsSync(pkg)) {
      const found =
        vendor(path.join(pkg, "node_modules"), "npm_nested") ||
        vendor(modules, "npm_hoisted");
      if (found) return found;
    }
  }
  if (appData && absolute(appData)) {
    const legacy = vendor(
      path.join(
        appData,
        "npm",
        "node_modules",
        "@openai",
        "codex",
        "node_modules",
      ),
      "legacy",
    );
    if (legacy) return legacy;
  }
  return unusable
    ? invalid
    : { ok: false, state: "cli_missing", error: "未找到可用的 Codex CLI" };
}

function buildCodexEnv(cwd, env = process.env, homedir = os.homedir) {
  const result = { ...env };
  for (const key of Object.keys(result))
    if (/^(OPENAI_|ELECTRON_|CODEX_|NODE_OPTIONS$|TEMP$|TMP$)/i.test(key))
      delete result[key];
  return {
    ...result,
    CODEX_HOME: resolveCodexHome(env, homedir).home,
    TEMP: cwd,
    TMP: cwd,
  };
}
module.exports = { resolveCodexHome, resolveCodexBin, buildCodexEnv };
