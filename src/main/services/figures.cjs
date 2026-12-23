const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

async function extract(file) {
  const run = promisify(execFile);
  const args = ["-I", path.join(__dirname, "figure_layout.py"), file];
  const commands =
    process.platform === "win32"
      ? [
          ["py", ["-3", ...args]],
          ["python", args],
        ]
      : [["python3", args]];
  for (const [command, parameters] of commands) {
    try {
      const { stdout } = await run(command, parameters, {
        cwd: __dirname,
        windowsHide: true,
        timeout: 30000,
        maxBuffer: 20 * 1024 * 1024,
        encoding: "utf8",
      });
      return JSON.parse(stdout);
    } catch (error) {
      if (error.killed) break;
    }
  }
  return null;
}

module.exports = { extract };
