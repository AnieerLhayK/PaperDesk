const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

async function extract(file, cwd) {
  const run = promisify(execFile);
  const args = [path.join(__dirname, "figure_layout.py"), file];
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
        cwd,
        windowsHide: true,
        timeout: 30000,
        maxBuffer: 20 * 1024 * 1024,
        encoding: "utf8",
        env: { ...process.env, PYTHONIOENCODING: "utf8" },
      });
      const layout = JSON.parse(stdout);
      return {
        figures: layout.figures,
        figureSources: Object.fromEntries(
          Object.keys(layout.figures).map((page) => [
            page,
            layout.sources[page],
          ]),
        ),
      };
    } catch {}
  }
  return null;
}

function stageUpdates(lib, docs, jobs, commit) {
  const folder = path.join(lib, "translation-updates");
  if (!fs.existsSync(folder)) return;
  for (const name of fs.readdirSync(folder)) {
    if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
    const file = path.join(folder, name);
    const update = JSON.parse(fs.readFileSync(file, "utf8"));
    const paper = docs[update.id];
    if (!paper || name !== paper.id + ".json") continue;
    const previous = file.replace(/\.json$/, ".previous.json");
    if (!fs.existsSync(previous))
      fs.writeFileSync(
        previous,
        JSON.stringify({
          translations: paper.translations,
          figures: paper.figures,
          figureSources: paper.figureSources,
        }),
        { flag: "wx", flush: true },
      );
    paper.figures = update.figures;
    paper.figureSources = Object.fromEntries(
      Object.keys(update.figures).map((page) => [
        page,
        update.figureSources[page],
      ]),
    );
    Object.assign(paper.translations, update.translations);
    for (const job of jobs)
      if (job.id === paper.id && job.type === "翻译") {
        job.offset = 0;
        job.partial = "";
        delete job.part;
      }
    commit(paper);
    fs.renameSync(file, file.replace(/\.json$/, ".applied.json"));
  }
}

function translationSource(paper, page) {
  return paper.figureSources?.[page] || paper.pages[page - 1];
}
module.exports = { extract, stageUpdates, translationSource };
