// The database is authoritative. Markdown files are replaceable, per-paper copies.
const fs = require("node:fs"),
  path = require("node:path");
function directory(lib, p) {
  if (!/^[0-9a-f]{64}$/.test(p.id)) throw Error("无效的论文标识");
  return path.join(lib, "reading", p.id);
}
function write(file, text) {
  const tmp = file + ".tmp";
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return;
  fs.writeFileSync(tmp, text, { encoding: "utf8", flush: true });
  fs.renameSync(tmp, file);
}
function mirror(lib, p, part) {
  const dir = directory(lib, p);
  const save = (name, body) => {
    fs.mkdirSync(dir, { recursive: true });
    write(
      path.join(dir, name + ".md"),
      "# " +
        p.title +
        "\n\n[查看原始 PDF](../../originals/" +
        p.id +
        ".pdf)\n\n" +
        body +
        "\n",
    );
  };
  if ((!part || part === "摘要") && p.summary) save("摘要", p.summary);
  if ((!part || part === "翻译") && Object.keys(p.translations || {}).length) {
    const content = Object.entries(p.translations)
      .map(
        ([page, text]) =>
          "## 第 " +
          page +
          " 页\n\n" +
          text.replace(/\[\[FIG:(\d+)\]\]/g, (_, label) => {
            const image = "figures/figure-" + label + ".png";
            return /^(0|[1-9]\d*)$/.test(label) &&
              fs.existsSync(path.join(dir, image))
              ? "![图 " + label + "](" + image + ")"
              : "> 图 " + label + "可在工作台打开。";
          }),
      )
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
