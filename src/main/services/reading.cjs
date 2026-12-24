// The database is authoritative. Markdown files are replaceable, per-paper copies.
const fs = require("node:fs"),
  path = require("node:path");
function directory(lib, p) {
  if (!/^[0-9a-f]{64}$/.test(p.id)) throw Error("无效的论文标识");
  const dir = path.join(lib, "reading", p.id);
  for (const current of [lib, path.dirname(dir), dir]) {
    const info = fs.lstatSync(current, { throwIfNoEntry: false });
    if (info && (!info.isDirectory() || info.isSymbolicLink()))
      throw Error("阅读目录不安全");
  }
  return dir;
}
function write(file, text) {
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
    throw Error("阅读文件不安全");
  const tmp = path.join(
    path.dirname(file),
    require("node:crypto").randomBytes(8).toString("hex") + ".tmp",
  );
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return;
  fs.writeFileSync(tmp, text, { encoding: "utf8", flush: true, flag: "wx" });
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.unlinkSync(tmp);
    throw error;
  }
}
function mirror(lib, p, part) {
  const dir = directory(lib, p);
  const save = (name, body) => {
    fs.mkdirSync(dir, { recursive: true });
    write(
      path.join(dir, name + ".md"),
      "# " +
        p.title +
        "\n\n" +
        (p.owned === false
          ? "请在 PaperDesk 中打开已校验的外部原文"
          : "[查看原始 PDF](../../originals/" + p.id + ".pdf)") +
        "\n\n" +
        body +
        "\n",
    );
  };
  if ((!part || part === "摘要") && p.summary) save("摘要", p.summary);
  if ((!part || part === "翻译") && Object.keys(p.translations || {}).length) {
    const content = Object.entries(p.translations)
      .map(([page, text]) => "## 第 " + page + " 页\n\n" + text)
      .join("\n\n");
    save("中文译文", content);
  }
  if (!part || part === "标注") {
    if (
      p.notes ||
      p.marks?.length ||
      fs.existsSync(path.join(dir, "笔记与高亮.md"))
    )
      save(
        "笔记与高亮",
        "## 笔记\n\n" +
          (p.notes || "") +
          "\n\n## 高亮\n\n" +
          (p.marks || [])
            .map((m) => "### 第 " + m.page + " 页\n\n" + m.text)
            .join("\n\n"),
      );
  }
}
module.exports = { directory, mirror };
