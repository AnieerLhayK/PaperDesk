export function mountPaperMenu({ call, flash, show, close, action, docs }) {
  const selected = new Set();
  let anchor;
  const rows = () =>
    Array.from(document.querySelectorAll("#shelf .item[data-id]"));
  const hide = () => document.getElementById("paperMenu")?.remove();
  function paint() {
    for (const row of rows())
      row.classList.toggle("chosen", selected.has(row.dataset.id));
  }
  const current = () =>
    rows()
      .map((x) => x.dataset.id)
      .filter((id) => selected.has(id));
  async function perform(ids, op, format, fields) {
    try {
      const ok = await call("paperFiles", { ids, op, format, fields });
      if (ok)
        flash(
          ["copy", "copyText", "paths"].includes(op) ? "已复制" : "操作完成",
        );
    } catch (e) {
      flash(e.message);
    }
  }
  document.addEventListener(
    "click",
    (e) => {
      if (e.target.closest("#paperMenu")) return;
      hide();
      const row = e.target.closest("#shelf .item[data-id]");
      if (!row) {
        if (!e.target.closest("dialog")) selected.clear();
        paint();
        return;
      }
      const id = row.dataset.id;
      if (!e.ctrlKey && !e.shiftKey) {
        selected.clear();
        paint();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const items = rows(),
        a = items.findIndex((x) => x.dataset.id === anchor),
        b = items.indexOf(row);
      if (e.shiftKey && a >= 0)
        for (const item of items.slice(Math.min(a, b), Math.max(a, b) + 1))
          selected.add(item.dataset.id);
      else {
        if (selected.has(id)) selected.delete(id);
        else selected.add(id);
        anchor = id;
      }
      paint();
    },
    true,
  );
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hide();
    if (
      !e.ctrlKey ||
      e.key.toLowerCase() !== "c" ||
      document.querySelector("dialog[open]") ||
      document.getElementById("library").hidden ||
      e.target.closest("input,textarea,select,[contenteditable]") ||
      getSelection().toString()
    )
      return;
    const ids = current();
    if (ids.length) {
      e.preventDefault();
      perform(ids, "copy");
    }
  });
  window.addEventListener("resize", hide);
  document.addEventListener("contextmenu", (e) => {
    hide();
    const row = e.target.closest("#shelf .item[data-id]");
    if (!row || row.dataset.do === "restore") return;
    e.preventDefault();
    const id = row.dataset.id;
    if (!selected.has(id)) {
      selected.clear();
      selected.add(id);
      anchor = id;
    }
    paint();
    const ids = current();
    const menu = document.createElement("div");
    menu.id = "paperMenu";
    menu.setAttribute("role", "menu");
    function option(label, fn, parent = menu) {
      const b = document.createElement("button");
      b.textContent = label;
      b.setAttribute("role", "menuitem");
      b.onclick = (event) => {
        event.stopPropagation();
        hide();
        Promise.resolve(fn()).catch((err) => flash(err.message));
      };
      parent.append(b);
    }
    if (ids.length === 1) {
      option("打开论文", () => action("read", id));
      option("系统默认程序打开", () => perform(ids, "open"));
      option("打开文件所在位置", () => perform(ids, "show"));
      option("重新定位原文", () => action("locatePdf", id));
      option("另存为 PDF…", () => perform(ids, "export"));
      option("编辑文献信息", () => action("edit", id));
    }
    option("复制 PDF 文件 · " + ids.length + " 篇", () => perform(ids, "copy"));
    option("复制文件路径", () => perform(ids, "paths"));
    const details = document.createElement("details");
    details.innerHTML = "<summary>复制题录或引用</summary>";
    menu.append(details);
    for (const [format, title] of Object.entries({
      title: "标题",
      doi: "DOI",
      bib: "BibTeX",
      gb: "GB/T 7714",
      ieee: "IEEE",
      apa: "APA",
    }))
      option("复制 " + title, () => perform(ids, "copyText", format), details);
    option("选择清理内容…", () => {
      show(
        "clean",
        "清理 " + ids.length + " 篇文献",
        Object.entries({
          cache: "插图缓存",
          summary: "摘要",
          translations: "译文",
          chat: "问答",
          notes: "笔记",
          marks: "高亮",
        })
          .map(
            ([k, label]) =>
              '<label class="row"><input type="checkbox" name="clean" value="' +
              k +
              '">' +
              label +
              "</label>",
          )
          .join("") +
          '<p>保留 PDF。清理阅读数据后需通过备份找回。</p><button id="doClear" class="warn">继续确认</button>',
      );
      document.getElementById("doClear").onclick = () => {
        const fields = Array.from(
          document.querySelectorAll('[name="clean"]:checked'),
          (x) => x.value,
        );
        if (!fields.length) return flash("请选择清理项目");
        close();
        perform(ids, "clear", undefined, fields);
      };
    });
    if (ids.every((k) => docs().some((p) => p.id === k && p.owned !== false)))
      option("库内 PDF 移入 Windows 回收站…", () => perform(ids, "recycle"));
    document.body.append(menu);
    menu.style.left =
      Math.max(4, Math.min(e.clientX, innerWidth - menu.offsetWidth - 10)) +
      "px";
    menu.style.top =
      Math.max(4, Math.min(e.clientY, innerHeight - menu.offsetHeight - 10)) +
      "px";
    menu.style.maxHeight = innerHeight - menu.offsetTop - 8 + "px";
    menu.querySelector("button").focus({ preventScroll: true });
  });
}
