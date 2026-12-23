const fs = require("node:fs");
const path = require("node:path");

// A rooted Windows path without a drive still depends on the current drive.
function absolute(file) {
  return (
    path.isAbsolute(file) &&
    (process.platform !== "win32" || path.parse(file).root.length > 1)
  );
}

function executable(file) {
  if (!absolute(file) || !/\.exe$/i.test(file)) return;
  try {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
    const bin = fs.realpathSync(file);
    if (/\.exe$/i.test(bin)) return bin;
  } catch {
    // An inaccessible PATH entry should not hide later installations.
  }
}

function resolveCodexBin(env = process.env, arch = process.arch) {
  const override = env.PAPERDESK_CODEX_BIN?.trim();
  if (override !== undefined) {
    const bin = executable(override);
    if (!bin) throw Error("PAPERDESK_CODEX_BIN 必须指向可用的 .exe 绝对路径");
    return bin;
  }

  const target =
    arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : null;
  function vendor(modules) {
    if (!target) return;
    return executable(
      path.join(
        modules,
        "@openai",
        "codex-win32-" + arch,
        "vendor",
        target + "-pc-windows-msvc",
        "bin",
        "codex.exe",
      ),
    );
  }

  for (const raw of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    const dir = raw.trim().replace(/^"(.+)"$/, "$1");
    if (!absolute(dir)) continue;
    const direct = executable(path.join(dir, "codex.exe"));
    if (direct) return direct;

    // npm shims are discovery hints only. Never execute a batch script.
    const modules = path.join(dir, "node_modules");
    const pkg = path.join(modules, "@openai", "codex");
    if (fs.existsSync(path.join(dir, "codex.cmd")) || fs.existsSync(pkg)) {
      const bin = vendor(path.join(pkg, "node_modules")) || vendor(modules);
      if (bin) return bin;
    }
  }
  if (env.APPDATA && absolute(env.APPDATA)) {
    const legacy = vendor(
      path.join(
        env.APPDATA,
        "npm",
        "node_modules",
        "@openai",
        "codex",
        "node_modules",
      ),
    );
    if (legacy) return legacy;
  }
  throw Error("未找到可用的 Codex CLI");
}

module.exports = { resolveCodexBin };
