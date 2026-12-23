const fs = require("node:fs"),
  path = require("node:path");
function stageTestApp(projectRoot, prefix) {
  const dir = fs.mkdtempSync(path.join(projectRoot, "tests", prefix));
  const dataDir = path.join(dir, "tmp", "test"),
    libDir = path.join(dataDir, "Library");
  process.once("exit", () =>
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 }),
  );
  for (const file of ["package.json", "src"]) {
    fs.cpSync(path.join(projectRoot, file), path.join(dir, file), {
      recursive: true,
    });
  }
  fs.appendFileSync(
    path.join(dir, "src", "main", "ai", "ai.cjs"),
    '\nmodule.exports.status = () => "";\n',
  );
  fs.symlinkSync(
    path.join(projectRoot, "node_modules"),
    path.join(dir, "node_modules"),
    "junction",
  );
  return { dir, dataDir, libDir };
}

function testLaunchOptions(dir) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      [
        "PAPERDESK_DATA_DIR",
        "PAPERDESK_CODEX_HOME",
        "PAPERDESK_CODEX_BIN",
      ].includes(key.toUpperCase())
    )
      delete env[key];
  }
  return {
    env: {
      ...env,
      PAPERDESK_DATA_DIR: "",
      PAPERDESK_CODEX_HOME: path.join(dir, ".codex"),
      PAPERDESK_CODEX_BIN: path.join(dir, "no-cli.exe"),
    },
    args: [dir, "--paperdesk-test"],
    cwd: dir,
  };
}
module.exports = { stageTestApp, testLaunchOptions };
