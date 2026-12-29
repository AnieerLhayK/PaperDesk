const { spawnSync } = require("node:child_process");
const path = require("node:path");
for (const suite of [
  "phase4",
  "unit",
  "online",
  "zotero",
  "zotero-ui",
  "library-ui",
  "chat-save",
]) {
  console.log("Running", suite);
  const result = spawnSync(
    process.execPath,
    [path.join(__dirname, suite + ".cjs")],
    { stdio: "inherit" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
