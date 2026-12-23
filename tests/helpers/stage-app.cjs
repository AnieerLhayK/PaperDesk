const fs = require("node:fs"),
  path = require("node:path");
function stageTestApp(projectRoot, prefix) {
  const dir = fs.mkdtempSync(path.join(projectRoot, "tests", prefix));
  const dataDir = path.join(dir, "tmp", "test"),
    libDir = path.join(dataDir, "Library");
  process.once("exit", () =>
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 }),
  );
  for (const file of fs
    .readdirSync(projectRoot)
    .filter((name) => name.endsWith(".cjs"))
    .concat("package.json", "main", "ui")) {
    fs.cpSync(path.join(projectRoot, file), path.join(dir, file), {
      recursive: true,
    });
  }
  const providerFile = path.join(dir, "providers.cjs");
  const providers = fs.readFileSync(providerFile, "utf8");
  const isolated = providers.replace(
    'path.join(os.homedir(), ".codex")',
    'path.join(__dirname, ".codex")',
  );
  if (isolated === providers) throw Error("Cannot isolate Codex profile");
  fs.writeFileSync(providerFile, isolated);
  fs.appendFileSync(
    path.join(dir, "ai.cjs"),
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
    if (key.toUpperCase() === "PAPERDESK_DATA_DIR") delete env[key];
  }
  return {
    env: { ...env, PAPERDESK_DATA_DIR: "" },
    args: [dir, "--paperdesk-test"],
    cwd: dir,
  };
}
module.exports = { stageTestApp, testLaunchOptions };
