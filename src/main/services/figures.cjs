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

const layouts = new Map();
async function cached(id, file) {
  if (layouts.has(id)) return layouts.get(id);
  const layout = await extract(file);
  if (layout) {
    if (layouts.size >= 16) layouts.delete(layouts.keys().next().value);
    layouts.set(id, layout);
  }
  return layout;
}
module.exports = { extract, cached, clear: (id) => layouts.delete(id) };
