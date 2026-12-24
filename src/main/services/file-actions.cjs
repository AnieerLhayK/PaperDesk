const fs = require("node:fs"),
  path = require("node:path");
const { ownedPath, resolvePdf, readSource, inside } = require("./sources.cjs");
const reading = require("./reading.cjs");
const figures = require("./figures.cjs");
function citation(p, format, index) {
  const title = p.title || "",
    venue = p.venue || "",
    year = p.year || "",
    doi = (p.doi || "").replace(/^https?:\/\/doi\.org\//i, "");
  const url = doi ? "https://doi.org/" + doi : "";
  const names = (p.author || "")
    .split(/[,，;；]| and /)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((name) => {
      const tokens = name.split(/\s+/);
      if (tokens.length < 2 || /[\u3400-\u9fff]/.test(name)) return name;
      const surname = tokens.pop(),
        initials = tokens.map((x) => x[0].toUpperCase());
      if (format === "gb")
        return surname.toUpperCase() + " " + initials.join(" ");
      const given = initials.map((x) => x + ".").join(" ");
      return format === "apa" ? surname + ", " + given : given + " " + surname;
    });
  const join = (items, sep) => items.filter(Boolean).join(sep);
  const end = (s) => (s && !/[.!?。]$/.test(s) ? s + "." : s);
  const authors =
    names.length < 2
      ? names.join("")
      : names.slice(0, -1).join(", ") +
        (format === "apa" ? ", & " : " and ") +
        names.at(-1);
  if (format === "apa")
    return join(
      [
        end(authors),
        "(" + (year || "n.d.") + ").",
        end(title),
        end(venue),
        url,
      ],
      " ",
    );
  if (format === "ieee")
    return (
      "[" +
      index +
      "] " +
      end(
        join(
          [authors, "“" + title + "”", venue, year, doi && "doi: " + doi],
          ", ",
        ),
      )
    );
  if (format === "gb")
    return (
      "[" +
      index +
      "] " +
      join(
        [
          end(
            names.length > 3
              ? names.slice(0, 3).join(", ") + ", et al"
              : names.join(", "),
          ),
          end(title + (venue ? "[J]" : "[Z]")),
          end(join([venue, year], ", ")),
          doi && "DOI:" + doi,
        ],
        " ",
      )
    );
  if (format === "title" || format === "doi") return p[format] || "";
  throw Error("无效的复制格式");
}
async function copyFiles(files) {
  if (process.platform !== "win32") throw Error("请在 Windows 使用文件复制");
  const script =
    '$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.Windows.Forms; $paths=New-Object System.Collections.Specialized.StringCollection; $data=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())); foreach($f in ($data | ConvertFrom-Json)){[void]$paths.Add($f)}; [Windows.Forms.Clipboard]::SetFileDropList($paths)';
  const exe = path.join(
    process.env.SystemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  await new Promise((resolve, reject) => {
    const child = require("node:child_process").execFile(
      exe,
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", script],
      { windowsHide: true, timeout: 15000 },
      (err) => (err ? reject(Error("Windows 文件剪贴板不可用")) : resolve()),
    );
    child.stdin.on("error", reject);
    child.stdin.end(
      Buffer.from(JSON.stringify(files)).toString("base64") + "\n",
    );
  });
}
function fileActions({
  docs,
  lib,
  pdfDir,
  library,
  dialog,
  win,
  shell,
  tasks,
  save,
  syncReading,
}) {
  return async ({ ids, op, fields, format }) => {
    if (!Array.isArray(ids) || !ids.length) throw Error("请选择论文");
    const rows = [...new Set(ids)].map((id) => {
      if (
        typeof id !== "string" ||
        !Object.hasOwn(docs, id) ||
        docs[id].id !== id ||
        docs[id].trash
      )
        throw Error("未找到论文");
      return docs[id];
    });
    const one = rows[0];
    if (op === "recycle" || op === "clear") {
      const labels = {
        cache: "插图缓存",
        summary: "摘要",
        translations: "译文",
        chat: "问答",
        notes: "笔记",
        marks: "高亮",
      };
      if (op === "recycle" && rows.some((p) => p.owned === false))
        throw Error("禁止删除外部 PDF");
      if (
        op === "clear" &&
        (!Array.isArray(fields) ||
          !fields.length ||
          fields.some((f) => !Object.hasOwn(labels, f)))
      )
        throw Error("请选择清理项目");
      const message =
        op === "clear"
          ? "清理以下数据：" + fields.map((f) => labels[f]).join("、")
          : "将库内 PDF 移入 Windows 回收站，保留阅读记录";
      const { response } = await dialog.showMessageBox(win, {
        type: "warning",
        message,
        detail:
          rows.length +
          " 篇 · " +
          rows
            .slice(0, 4)
            .map((x) => x.title)
            .join("、"),
        buttons: ["取消", "确认"],
        defaultId: 0,
        cancelId: 0,
      });
      if (response !== 1) return false;
      if (tasks.jobs.some((j) => ids.includes(j.id)))
        throw Error("请先完成或取消相关任务");
      if (op === "recycle") {
        for (const p of rows) {
          if (p.owned === false) throw Error("禁止删除外部 PDF");
          const file = ownedPath(pdfDir, p.id);
          const src = await readSource(file);
          if (src.id !== p.id || path.relative(src.file, file))
            throw Error("文件身份不符，已停止");
          save({ ...p, pendingRecycle: true });
          p.pendingRecycle = true;
          try {
            await shell.trashItem(file);
          } catch (error) {
            save({ ...p, pendingRecycle: false });
            delete p.pendingRecycle;
            throw error;
          }
          const next = { ...p, owned: false, pendingRecycle: false };
          save(next);
          Object.assign(p, next);
          syncReading(p);
        }
      } else {
        for (const p of rows) reading.directory(lib, p);
        const revisions = rows.map((p) => {
          const next = { ...p };
          for (const field of fields)
            if (field !== "cache")
              next[field] =
                field === "translations"
                  ? {}
                  : ["marks", "chat"].includes(field)
                    ? []
                    : "";
          return next;
        });
        save(revisions);
        revisions.forEach((next, j) => Object.assign(rows[j], next));
        for (const p of rows) {
          if (fields.includes("cache")) figures.clear(p.id);
          for (const field of ["summary", "translations"])
            if (fields.includes(field))
              fs.rmSync(
                path.join(
                  reading.directory(lib, p),
                  field === "summary" ? "摘要.md" : "中文译文.md",
                ),
                { force: true },
              );
          syncReading(p);
        }
      }
      return true;
    }
    if (op === "format" || op === "copyText") {
      const text =
        format === "bib"
          ? library.bib(rows)
          : rows
              .map((p, i) => citation(p, format, i + 1))
              .filter(Boolean)
              .join("\n");
      if (!text) throw Error("没有可复制的内容");
      if (op === "format") return text;
      require("electron").clipboard.writeText(text);
      return true;
    }
    const files = [];
    for (const row of rows) files.push((await resolvePdf(row, pdfDir)).file);
    if (op === "copy") await copyFiles(files);
    else if (op === "paths")
      require("electron").clipboard.writeText(files.join("\r\n"));
    else if (op === "show") shell.showItemInFolder(files[0]);
    else if (op === "open") {
      const error = await shell.openPath(files[0]);
      if (error) throw Error(error);
    } else if (op === "export") {
      const target = await dialog.showSaveDialog(win, {
        defaultPath:
          (one.title || one.id)
            .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
            .slice(0, 140) + ".pdf",
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (target.canceled) return false;
      const dest = target.filePath;
      if (
        !dest.toLowerCase().endsWith(".pdf") ||
        inside(lib, await fs.promises.realpath(path.dirname(dest))) ||
        fs.existsSync(dest)
      )
        throw Error("请在文献库外选择新的 PDF 文件名");
      const src = await resolvePdf(one, pdfDir);
      await fs.promises.writeFile(dest, src.data, { flag: "wx", flush: true });
    } else throw Error("未知文件操作");
    return true;
  };
}
module.exports = { fileActions };
