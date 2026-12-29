import * as pdfjs from "../../node_modules/pdfjs-dist/build/pdf.mjs";
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "../../node_modules/pdfjs-dist/build/pdf.worker.mjs",
  import.meta.url,
).href;
const $ = (id) => document.getElementById(id),
  call = desk.call,
  esc = (x) =>
    String(x ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const icon = (n) => (n ? '<i data-lucide="' + n + '"></i>' : ""),
  icons = () => lucide.createIcons(),
  btn = (action, label = "", ic = "", cls = "", value = "", title = "") =>
    '<button data-do="' +
    action +
    '" data-v="' +
    esc(value) +
    '" class="' +
    cls +
    '" title="' +
    esc(title || label) +
    '">' +
    icon(ic) +
    esc(label) +
    "</button>";
import { modelControls } from "./models.js";
import { mountZotero } from "./connectors/zotero.js";
import { mountOnlineImport } from "./connectors/online.js";
const modelUI = modelControls({ $, call, esc, show, close, flash, btn });
const zoteroUI = mountZotero({
  $,
  call,
  esc,
  show,
  close,
  flash,
  refreshLibrary: () => load(),
});
const onlineUI = mountOnlineImport({
  $,
  call,
  esc,
  show,
  close,
  flash,
  refreshLibrary: () => load(),
  getCategories: () => state?.prefs?.cats || [],
});
const statuses = ["未读", "在读", "已读"],
  views = [
    ["全部论文", "library-big"],
    ["未读", "circle"],
    ["正在阅读", "book-open"],
    ["已读归档", "circle-check"],
    ["我的收藏", "star"],
    ["最近阅读", "history"],
    ["回收站", "trash-2"],
    ["论文笔记", "notebook-pen"],
  ];
let state,
  view = 0,
  category = "",
  zoteroFilter = "",
  tagFilter = "",
  q = "",
  sort = "added",
  modal = "",
  focusId = "",
  p = null,
  mode = 0,
  pdf,
  zoom = 1,
  side = 0,
  quote = "",
  attachments = [],
  pendingImages = 0,
  draftVersion = 0,
  drawing = false,
  serial = 0,
  files = [],
  importing = false,
  timer,
  callback,
  oldCat = "",
  refresh = 0;
let collapsed = new Set();
const visible = (d, v = view) =>
  v === 6
    ? d.trash
    : !d.trash &&
      [
        true,
        d.status === 0,
        d.status === 1,
        d.status === 2,
        d.star,
        d.visited,
        false,
        d.hasNotes,
      ][v];
function flash(t) {
  clearTimeout(timer);
  $("toast").textContent = t;
  $("toast").hidden = false;
  timer = setTimeout(() => ($("toast").hidden = true), 3800);
}
function show(key, title, body) {
  modal = key;
  $("modal").innerHTML =
    '<div class="row"><h2>' +
    esc(title) +
    "</h2>" +
    btn("close", "", "x", "", "", "关闭") +
    "</div>" +
    body;
  if (!$("modal").open) $("modal").showModal();
  icons();
}
function noteCanClose() {
  const draft = $("fullNoteText");
  return (
    modal !== "fullNote" ||
    !draft ||
    draft.value === (fullNote.notes || "") ||
    window.confirm("放弃尚未保存的笔记修改？")
  );
}
function close() {
  if (!noteCanClose()) return false;
  if (modal === "zotero") zoteroUI.invalidate();
  if (modal === "figure") openedFigure = undefined;
  if (modal === "finder") call("stopFind");
  $("modal").close();
  if (modal === "api") $("modal").replaceChildren();
  modal = "";
  return true;
}
$("modal").oncancel = (event) => {
  if (!noteCanClose()) {
    event.preventDefault();
    return;
  }
  if (modal === "zotero") zoteroUI.invalidate();
  if (modal === "finder") call("stopFind");
  if (modal === "api") $("modal").replaceChildren();
  modal = "";
};
function options(items, k) {
  return items
    .map(
      (x) =>
        "<option " + (k === x ? "selected" : "") + ">" + esc(x) + "</option>",
    )
    .join("");
}
function folderPaths(respectCollapse = false) {
  const children = new Map();
  for (const path of state.prefs.cats) {
    const parent = path.substring(0, path.lastIndexOf("/"));
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(path);
  }
  const walk = (parent) =>
    (children.get(parent) || []).flatMap((path) =>
      respectCollapse && collapsed.has(path) ? [path] : [path, ...walk(path)],
    );
  return walk("");
}
function folderLine(k, counts, parents) {
  const depth = k.split("/").length - 1,
    child = parents.has(k);
  return (
    '<div class="row" style="padding-left:' +
    depth * 13 +
    'px" data-cat="' +
    esc(k) +
    '"><button data-do="filter" data-v="' +
    esc(k) +
    '" class="' +
    (category === k ? "active" : "") +
    '" title="' +
    esc(k) +
    '">' +
    (child
      ? '<span data-do="fold" data-v="' +
        esc(k) +
        '">' +
        icon(collapsed.has(k) ? "chevron-right" : "chevron-down") +
        "</span>"
      : icon("folder")) +
    '<span class="clip">' +
    esc(k.split("/").pop()) +
    "</span><small>" +
    (counts.get(k) || 0) +
    "</small></button>" +
    btn("folder", "", "ellipsis", "more", k, "管理分类") +
    "</div>"
  );
}
function sidebar() {
  $("nav").innerHTML =
    views
      .slice(0, 6)
      .map(
        ([name, i], v) =>
          '<button data-do="view" data-v="' +
          v +
          '" class="' +
          (view === v && !category ? "active" : "") +
          '">' +
          icon(i) +
          name +
          "<small>" +
          state.list.filter((d) => visible(d, v)).length +
          "</small></button>",
      )
      .join("") +
    btn(
      "view",
      "论文笔记",
      "notebook-pen",
      view === 7 && !category ? "active" : "",
      7,
    );
  const counts = new Map(),
    parents = new Set();
  for (const k of state.prefs.cats)
    parents.add(k.substring(0, k.lastIndexOf("/")));
  for (const d of state.list) {
    if (d.trash || (view === 7 && !d.hasNotes)) continue;
    for (let k = d.category; k; k = k.substring(0, k.lastIndexOf("/")))
      counts.set(k, (counts.get(k) || 0) + 1);
  }
  $("folders").innerHTML = folderPaths(true)
    .map((k) => folderLine(k, counts, parents))
    .join("");
  $("bottom").innerHTML =
    btn("view", "回收站", "trash-2", view === 6 ? "active" : "", 6) +
    btn("settings", "设置", "settings-2");
  $("globalModel").textContent = state.selectedRoute?.label || "选择 AI 模型";
  $("tasks").innerHTML =
    icon(state.prefs.paused ? "circle-pause" : "list-checks") +
    (state.prefs.paused ? "任务已暂停" : "任务中心") +
    (state.jobs.length ? " · " + state.jobs.length : "");
}
function notesShelf() {
  const papers = state.list.filter(
    (d) =>
      visible(d) &&
      (!category ||
        d.category === category ||
        d.category.startsWith(category + "/")),
  );
  const groups = Map.groupBy(papers, (d) => d.category);
  const paths = [...groups.keys()].sort((a, b) => a.localeCompare(b, "zh"));
  $("shelf").innerHTML =
    '<div><div class="titleRow row"><h1>论文笔记</h1><small>' +
    esc(category || papers.length + " 篇") +
    "</small></div>" +
    (paths.length
      ? paths
          .map(
            (path) =>
              '<section class="notesGroup"><h2>' +
              esc(path) +
              "</h2>" +
              groups
                .get(path)
                .map(
                  (d) =>
                    '<button class="hit" data-do="fullNote" data-v="' +
                    esc(d.id) +
                    '"><b>' +
                    esc(d.title) +
                    "</b><small>查看或编辑笔记</small></button>",
                )
                .join("") +
              "</section>",
          )
          .join("")
      : '<div class="empty">这里还没有笔记</div>') +
    "</div>";
}
let fullNote;
async function showNote(id) {
  fullNote = await call("info", { id });
  const heading =
    "<small>" +
    esc(fullNote.category) +
    "</small><h2>" +
    esc(fullNote.title) +
    "</h2>";
  show(
    "fullNote",
    "论文笔记",
    '<div class="noteTools row">' +
      btn("notePaper", "打开原文", "book-open", "border", id) +
      btn("editFullNote", "编辑笔记", "pencil", "border", id) +
      '</div><article class="article">' +
      heading +
      '<div id="wholeNote">' +
      md(fullNote.notes || "") +
      "</div></article>",
  );
  math($("wholeNote"));
}
function editNote() {
  show(
    "fullNote",
    "编辑论文笔记",
    '<form method="dialog" id="fullNoteForm"><div class="row"><h3>' +
      esc(fullNote.title) +
      '</h3><div class="space"></div>' +
      btn("saveFullNote", "保存并预览", "check", "primary") +
      '</div><textarea class="line" aria-label="Markdown 笔记" id="fullNoteText"></textarea><h3>预览</h3><div id="wholeNote"></div></form>',
  );
  $("fullNoteForm").onsubmit = (e) => e.preventDefault();
  const editor = $("fullNoteText");
  editor.value = fullNote.notes || "";
  editor.oninput = () => {
    $("wholeNote").innerHTML = md(editor.value);
    math($("wholeNote"));
  };
  editor.oninput();
  editor.focus();
}
async function globalModel() {
  const catalog = await call("models"),
    selected = catalog.selection || catalog.defaults;
  const entries = catalog.desktop.models.map((m) => ({
    provider: "codex",
    model: m.id,
    label: m.name,
    levels: m.levels,
  }));
  if (catalog.desktop.model)
    entries.push({
      provider: "codex",
      model: "auto",
      label: "跟随 Codex 默认",
      levels: [],
    });
  for (const [provider, api] of Object.entries(catalog.apis))
    for (const model of api.models)
      entries.push({
        provider,
        model,
        label: (provider === "dsh" ? "DeepSeek · " : "兼容 API · ") + model,
        levels: [],
      });
  show(
    "globalModel",
    "全局 AI 模型",
    '<label>模型<select id="globalPick">' +
      entries
        .map(
          (e, i) => '<option value="' + i + '">' + esc(e.label) + "</option>",
        )
        .join("") +
      '</select></label><label id="globalEffortLabel">推理强度<select id="globalEffort"></select></label><p>摘要、翻译、找论文、问答和笔记整理均使用此设置。选择外部模型后，后台任务也会向该服务发送相关论文内容，由服务商计费。</p><div class="row actions">' +
      btn("api", "配置 API", "key-round", "border") +
      btn("close", "取消") +
      btn("setGlobal", "切换模型", "check", "primary") +
      "</div>",
  );
  const pick = $("globalPick"),
    effort = $("globalEffort");
  const index = entries.findIndex(
    (e) => e.provider === selected.provider && e.model === selected.model,
  );
  if (index >= 0) pick.value = index;
  function levels() {
    const entry = entries[+pick.value];
    const labels = { low: "低", medium: "中", high: "高", xhigh: "极高" };
    effort.replaceChildren(
      ...entry.levels.map((x) => new Option(labels[x] || x, x)),
    );
    effort.value = entry.levels.includes(selected.effort)
      ? selected.effort
      : entry.levels[0] || "";
    $("globalEffortLabel").hidden = !entry.levels.length;
  }
  pick.onchange = levels;
  levels();
  $("modal").querySelector('[data-do="setGlobal"]').onclick = async () => {
    try {
      const { provider, model } = entries[+pick.value];
      await call("pickModel", {
        provider,
        model,
        effort: effort.value || "medium",
      });
      close();
      await load();
      flash("已切换全局模型");
    } catch (e) {
      flash(e.message);
    }
  };
}
function welcome() {
  return (
    '<div class="welcome"><div class="hero"><div><div class="eyebrow">PAPERDESK &nbsp; / &nbsp; 文献库</div><h2>从第一篇论文开始</h2><p>将 PDF 拖到这里，或从电脑中选择文件。<br>导入后自动分类、生成摘要，并翻译英文论文。</p><div class="row">' +
    btn("add", "选择 PDF", "file-plus-2", "primary") +
    btn("dir", "导入文件夹", "folder-open", "border") +
    '</div></div><div class="welcomeArt" aria-hidden="true"><i data-lucide="book-open"></i></div></div><div class="features">' +
    [
      ["folders", "按研究方向归类", "自动归档，也能拖动调整"],
      ["languages", "中英对照阅读", "原文、译文与摘要随时切换"],
      ["messages-square", "边读边问", "选中段落，追问公式与方法"],
    ]
      .map(
        ([i, a, b]) =>
          '<div class="row"><div class="tile">' +
          icon(i) +
          "</div><div><h3>" +
          a +
          "</h3><small>" +
          b +
          "</small></div></div>",
      )
      .join("") +
    '</div></div><div class="row tip">' +
    icon("hard-drive") +
    '论文和阅读记录保存在本机<div class="space"></div>' +
    btn("settings", state.auth, "circle-user-round") +
    "</div>"
  );
}
const tagKey = (tag) => tag.normalize("NFKC").toLowerCase();
function tagsCell(paper) {
  const tags = paper.tags || [];
  return (
    '<div class="paperTags" data-do="' +
    (paper.trash ? "restore" : "editTags") +
    '" data-v="' +
    esc(paper.id) +
    '">' +
    (paper.zoteroTags || [])
      .map((tag) =>
        btn("tagFilter", tag, "", "paperTag sourceTag", tag, "Zotero 只读标签"),
      )
      .join("") +
    tags
      .map((tag) =>
        btn("tagFilter", tag, "", "paperTag", tag, "筛选标签 " + tag),
      )
      .join("") +
    (!paper.trash
      ? btn(
          "editTags",
          tags.length ? "" : "添加",
          tags.length ? "pencil" : "plus",
          "tagEdit",
          paper.id,
          "编辑标签",
        )
      : "") +
    "</div>"
  );
}
function splitTags(text) {
  return text.split(/[,，]/);
}
function editTags(paper) {
  show(
    "tags",
    "编辑标签",
    "<p>" +
      esc(paper.title) +
      "</p>" +
      '<form id="tagForm"><label>自定义标签<input class="line" id="tagInput" placeholder="例如 组会，待复现，综述"></label>' +
      "<small>多个标签用逗号分隔。删除输入框里的标签后保存即可移除。</small>" +
      '<div class="row actions"><button type="button" data-do="close">取消</button><button class="primary" type="submit">保存标签</button></div></form>',
  );
  $("tagInput").value = (paper.tags || []).join(", ");
  $("tagInput").focus();
  $("tagForm").onsubmit = async (event) => {
    event.preventDefault();
    try {
      await call("paperTags", {
        id: paper.id,
        tags: splitTags($("tagInput").value),
      });
      close();
      await load();
    } catch (error) {
      flash(error.message);
    }
  };
}
let shelfPage = 0,
  pageKey;
const pageSize = 100;
function shelf() {
  const key = JSON.stringify([
    view,
    category,
    q,
    sort,
    tagFilter,
    zoteroFilter,
  ]);
  if (pageKey !== key) {
    pageKey = key;
    shelfPage = 0;
    $("shelf").scrollTop = 0;
  }
  if (view === 7) return notesShelf();
  const list = state.list
    .filter(
      (d) =>
        visible(d) &&
        (!zoteroFilter ||
          d.zoteroCollections?.some(
            (c) => c === zoteroFilter || c.startsWith(zoteroFilter + "/"),
          )) &&
        (!tagFilter ||
          [...(d.tags || []), ...(d.zoteroTags || [])].some(
            (tag) => tagKey(tag) === tagKey(tagFilter),
          )) &&
        (!category ||
          d.category === category ||
          d.category.startsWith(category + "/")),
    )
    .sort((a, b) =>
      sort === "title"
        ? a.title.localeCompare(b.title)
        : (Number(b[sort]) || 0) - (Number(a[sort]) || 0),
    );
  let body =
    '<div class="titleRow row"><h1 class="clip">' +
    esc(category || views[view][0]) +
    "</h1><small>" +
    list.length +
    ' 篇</small><div class="space"></div>';
  const zPaths = [
    ...new Set(state.list.flatMap((x) => x.zoteroCollections || [])),
  ].sort();
  if (zPaths.length || zoteroFilter)
    body +=
      '<select id="sourceCategory" aria-label="Zotero 来源分类" style="max-width:180px"><option value="">Zotero 全部分类</option>' +
      zPaths
        .map(
          (c) =>
            "<option " +
            (c === zoteroFilter ? "selected" : "") +
            ">" +
            esc(c) +
            "</option>",
        )
        .join("") +
      "</select>";
  if (tagFilter)
    body += btn("clearTag", tagFilter, "x", "paperTag", "", "清除标签筛选");
  if (list.length)
    body +=
      '<select id="sort">' +
      [
        ["added", "最近添加"],
        ["visited", "最近阅读"],
        ["year", "发表年份"],
        ["title", "论文标题"],
      ]
        .map(
          ([v, t]) =>
            '<option value="' +
            v +
            '" ' +
            (v === sort ? "selected" : "") +
            ">" +
            t +
            "</option>",
        )
        .join("") +
      "</select>";
  body += "</div>";
  const pages = Math.ceil(list.length / pageSize);
  shelfPage = Math.max(0, Math.min(pages - 1, shelfPage));
  const jobsById = Map.groupBy(state.jobs, (j) => j.id);
  const pager =
    pages > 1
      ? '<div class="row"><button class="border" data-page="-1" ' +
        (!shelfPage ? "disabled" : "") +
        ">上一页</button><span>第 " +
        (shelfPage + 1) +
        " / " +
        pages +
        ' 页</span><button class="border" data-page="1" ' +
        (shelfPage === pages - 1 ? "disabled" : "") +
        ">下一页</button></div>"
      : "";
  body += pager;
  const resume = list
    .filter((d) => d.status === 1)
    .sort((a, b) => b.visited - a.visited)
    .slice(0, 2);
  if (!view && !category && !q && !tagFilter && resume.length)
    body +=
      '<div><h3>继续阅读</h3><div class="grid">' +
      resume
        .map(
          (d) =>
            '<div class="resume" data-do="read" data-v="' +
            d.id +
            '"><small class="green">' +
            esc(d.category) +
            '</small><h3 class="clip">' +
            esc(d.chinese || d.title) +
            "</h3><small>第 " +
            d.page +
            " 页 / 共 " +
            d.total +
            ' 页</small><div class="bar"><b style="width:' +
            (d.page / d.total) * 100 +
            '%"></b></div></div>',
        )
        .join("") +
      "</div><h3>论文列表</h3></div>";
  if (!list.length)
    body +=
      !q && !view && !category && !tagFilter
        ? welcome()
        : '<div class="empty">' +
          icon("files") +
          "<p>" +
          (q || tagFilter ? "没有找到匹配的论文" : "这里还没有论文") +
          "</p></div>";
  else
    body +=
      '<div class="table"><div class="item top"><div>论文标题</div><div>研究方向</div><div>标签</div><div>年份</div><div>阅读状态</div></div>' +
      list
        .slice(shelfPage * pageSize, (shelfPage + 1) * pageSize)
        .map((d) => {
          const jobs = jobsById.get(d.id) || [];
          let inf = d.scan
            ? "无文字层"
            : jobs.some((j) => j.error)
              ? "任务待重试"
              : jobs.length
                ? jobLabel(jobs[0])
                : d.translated
                  ? "已译 " + d.translated + " 页"
                  : d.done
                    ? "已有摘要"
                    : d.local
                      ? "仅本地"
                      : "";
          return (
            '<div class="item" draggable="true" data-id="' +
            d.id +
            '" data-do="' +
            (d.trash ? "restore" : "read") +
            '" data-v="' +
            d.id +
            '"><div><h3>' +
            esc((d.missing ? "[待重新定位] " : "") + d.title) +
            '</h3><small class="clip">' +
            esc(
              [d.chinese || d.author, d.lang, d.total + " 页", inf]
                .filter(Boolean)
                .join("  ·  "),
            ) +
            '</small></div><div class="clip" title="' +
            esc(d.category) +
            '">' +
            esc(d.category.split("/").pop()) +
            "</div>" +
            tagsCell(d) +
            '<span class="muted">' +
            esc(d.year || "—") +
            "</span>" +
            btn(
              d.trash ? "restore" : "status",
              d.trash ? "恢复" : statuses[d.status],
              "",
              "pill s" + d.status,
              d.id,
              "点击切换已读 / 未读",
            ) +
            btn("star", "", "star", d.star ? "star" : "", d.id, "收藏") +
            btn("edit", "", "ellipsis", "", d.id, "编辑论文") +
            "</div>"
          );
        })
        .join("") +
      "</div>";
  $("shelf").innerHTML = body + pager;
  for (const button of $("shelf").querySelectorAll("[data-page]"))
    button.onclick = () => {
      shelfPage += Number(button.dataset.page);
      $("shelf").scrollTop = 0;
      shelf();
      icons();
    };
  if ($("sort"))
    $("sort").onchange = (e) => {
      sort = e.target.value;
      shelf();
      icons();
    };
}
async function load(id) {
  const rev = ++refresh;
  const was = state;
  const s = await call("state", { q });
  if (rev !== refresh) return;
  state = s;
  document.documentElement.classList.toggle("dark", s.prefs.theme === "dark");
  if (!p) {
    sidebar();
    shelf();
  } else if (id === p.id || !id || mode) {
    let d = await call("info", { id: p.id });
    if (!p || p.id !== d.id || rev !== refresh) return;
    const workState = (s) =>
      s.jobs
        .filter((j) => j.id === d.id && j.type !== "问答")
        .map((j) => j.key + jobLabel(j, s) + j.priorityPage)
        .join("") + s.prefs.paused;
    let changed =
      p.summary !== d.summary ||
      p.translations[p.page] !== d.translations[d.page] ||
      workState(was) !== workState(s);
    if (!dirty && p.notes !== d.notes) $("notes").value = d.notes || "";
    p = d;
    topbar();
    chat();
    if (changed && mode) render(false);
  }
  if (modal === "tasks") tasks();
  icons();
}
desk.update((id) => load(id));
document.addEventListener("change", (e) => {
  if (e.target.id === "sourceCategory") {
    zoteroFilter = e.target.value;
    shelf();
    icons();
  }
});
let searchTimer;
$("query").oninput = (e) => {
  q = e.target.value.trim();
  clearTimeout(searchTimer);
  refresh++;
  searchTimer = setTimeout(() => load(), q ? 160 : 0);
};
function prefs(a) {
  return call("prefs", a);
}
function jobLabel(j, s = state) {
  const position =
    s.jobs
      .filter((x) => !x.error && !x.trash)
      .findIndex((x) => x.key === j.key) + 1;
  const stage = j.trash
    ? "回收站内暂停"
    : j.error
      ? "待重试"
      : !j.route
        ? "等待配置模型"
        : s.prefs.paused && ["翻译", "摘要"].includes(j.type)
          ? "已暂停"
          : j.active
            ? j.type === "翻译"
              ? "正在译第 " + j.page + " 页"
              : "处理中"
            : "队列第 " + position + " 项";
  return (
    j.type +
    " · " +
    stage +
    (j.type === "翻译" ? " · 已译 " + j.done + "/" + j.total + " 页" : "")
  );
}
function tasks() {
  show(
    "tasks",
    "任务中心",
    '<div class="row"><small>问答和 AI 找论文优先。后台任务保留进度并自动恢复。</small><div class="space"></div>' +
      btn(
        "pause",
        state.prefs.paused ? "继续后台任务" : "暂停后台任务",
        state.prefs.paused ? "play" : "pause",
        "border",
      ) +
      "</div><br>" +
      (state.searching ? "<p>AI 正在找论文</p>" : "") +
      state.jobs
        .map(
          (j) =>
            '<div class="block row"><div class="space"><h3 class="clip">' +
            esc(j.title) +
            "</h3><small>" +
            jobLabel(j) +
            (" · " + esc(j.route ? modelUI.label(j.route) : "需要选择模型")) +
            (j.priorityPage ? " · 优先第 " + j.priorityPage + " 页" : "") +
            '</small><small class="warn">' +
            esc(j.error) +
            "</small></div>" +
            (j.error ? btn("retry", "重试", "", "", j.key) : "") +
            btn("cancel", "", "x", "", j.key, "取消任务") +
            "</div>",
        )
        .join("") +
      (!state.jobs.length ? "<p>所有任务均已完成。</p>" : ""),
  );
}
let lastQuery = "",
  results = "",
  finding = 0;
function finder() {
  show(
    "finder",
    "AI 找论文",
    '<textarea id="memory" rows="3" class="line" maxlength="1200" placeholder="记不清标题也没关系。例如，哪篇论文用通信信号估计降雨量，还提到了 ISAC？"></textarea><div class="row findRow">' +
      btn("keywords", "仅本地搜索", "search", "border") +
      btn("seek", "让 AI 找", "sparkles", "primary") +
      "</div><small>使用当前全局模型筛选候选。仅本地论文只参与本地匹配。当前模型 " +
      esc(state.selectedRoute?.label || "未配置") +
      ' </small><div id="matches">' +
      results +
      "</div>",
  );
  $("memory").value = lastQuery || q;
  $("memory").focus();
  $("memory").onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      find(true);
    }
  };
}
function cards(hits) {
  return hits
    .map(
      (h) =>
        '<button class="hit" data-do="found" data-v="' +
        esc(h.id) +
        '"><small>' +
        esc(
          [h.category, h.year, h.local ? "仅本地" : ""]
            .filter(Boolean)
            .join(" · "),
        ) +
        "</small><b>" +
        esc(h.title) +
        "</b><span>" +
        esc(h.reason) +
        '</span><small class="green">打开论文 →</small></button>',
    )
    .join("");
}
async function find(ai) {
  const text = $("memory").value.trim();
  if (!text) {
    $("memory").focus();
    return;
  }
  lastQuery = text;
  const n = ++finding,
    el = $("matches");
  el.innerHTML = "<p>正在检索文献库…</p>";
  try {
    await call("stopFind");
    const local = await call("findPaper", { q: text, ai: false });
    if (n !== finding || modal !== "finder" || !el.isConnected) return;
    el.innerHTML =
      "<p>" +
      (ai ? "AI 正在筛选，先看本地匹配…" : esc(local.answer)) +
      "</p>" +
      cards(local.hits);
    if (!ai) {
      results = el.innerHTML;
      return;
    }
    const r = await call("findPaper", {
      q: text,
      ai: true,
      confirmed: state.selectedRoute?.revision,
    });
    if (n !== finding || modal !== "finder" || !el.isConnected) return;
    results = el.innerHTML =
      "<p>" +
      esc(r.answer) +
      "</p>" +
      cards(r.hits) +
      (r.extra?.length ? "<p>本地补充匹配</p>" + cards(r.extra) : "");
  } catch (e) {
    el.textContent = e.message;
  }
}
import { fileHealth } from "./health.js";
import { mountBackups } from "./backups.js";
const backupPanel = mountBackups({ $, esc, call, show, flash });
function settings() {
  show(
    "settings",
    "工作台设置",
    '<div class="block"><h3>Codex · ' +
      esc(state.auth) +
      '</h3><p>首页可切换全局模型。选择外部 API 时，后台任务和交互请求均由对应服务计费。</p><div class="row">' +
      btn("api", "配置 API", "key-round", "border") +
      btn("check", "检查登录", "refresh-cw", "border") +
      btn(
        "pause",
        state.prefs.paused ? "继续任务" : "暂停任务",
        state.prefs.paused ? "play" : "pause",
        "border",
      ) +
      '</div></div><label><input id="auto" type="checkbox" ' +
      (state.prefs.auto ? "checked" : "") +
      '> 新导入的英文论文自动翻译</label><label><input id="dark" type="checkbox" ' +
      (state.prefs.theme === "dark" ? "checked" : "") +
      '> 深色模式</label><div class="block"><h3>本地文献库</h3><p>' +
      esc(state.lib) +
      '</p><div class="row">' +
      btn("reveal", "打开目录", "folder-open", "border") +
      btn("health", "文件健康检查", "file-check", "border") +
      btn("backup", "备份与恢复", "archive", "border") +
      btn("bib", "导出 BibTeX", "", "border") +
      "</div></div>",
  );
  $("auto").onchange = (e) => prefs({ auto: e.target.checked });
  $("dark").onchange = (e) =>
    prefs({ theme: e.target.checked ? "dark" : "light" });
}
function edit(d) {
  focusId = d.id;
  const paths = folderPaths();
  if (!paths.includes(d.category)) paths.push(d.category);
  const categoryField =
    '<label>研究方向<select id="fcategory">' +
    paths
      .map(
        (path) =>
          '<option value="' +
          esc(path) +
          '"' +
          (d.category === path ? " selected" : "") +
          ">" +
          esc(path.split("/").join(" / ")) +
          "</option>",
      )
      .join("") +
    '<option value="">＋ 新建分类…</option></select></label>' +
    '<label id="newCategoryRow" hidden>新分类路径<input id="newCategory" class="line" placeholder="例如 通信/ISAC/波束赋形"></label>';
  show(
    "edit",
    "编辑论文",
    [
      ["title", "论文标题", d.title],
      ["author", "作者", d.author],
      ["year", "发表年份", d.year],
      ["doi", "DOI", d.doi],
      ["venue", "期刊或会议", d.venue],
      ["category"],
      ["tags", "标签，用逗号分隔", d.tags.join(", ")],
    ]
      .map(([k, l, v]) =>
        k === "category"
          ? categoryField
          : "<label>" +
            l +
            '<input class="line" id="f' +
            k +
            '" value="' +
            esc(v) +
            '"></label>',
      )
      .join("") +
      '<div class="row"><select id="lang">' +
      options(["英文", "中文", "未知"], d.lang) +
      '</select><select id="status">' +
      options(statuses, statuses[d.status]) +
      '</select></div><div class="row actions">' +
      btn(
        d.trash ? "restore" : "trash",
        d.trash ? "恢复" : "移至回收站",
        "trash-2",
        "warn",
        d.id,
      ) +
      '<div class="space"></div>' +
      btn("save", "保存修改", "", "primary") +
      "</div>",
  );
  $("fcategory").onchange = () => {
    const creating = !$("fcategory").value;
    $("newCategoryRow").hidden = !creating;
    if (creating) $("newCategory").focus();
  };
}
function folder(k) {
  oldCat = k;
  show(
    "folder",
    k ? "管理分类" : "新建分类",
    '<label>分类路径<input class="line" id="fname" value="' +
      esc(k || (category ? category + "/" : "")) +
      '"></label><p>用 / 分隔层级，如「通信/ISAC/资源分配」。同名分类将合并。' +
      (k ? "移除分类会将其论文放入待分类。" : "") +
      '</p><div class="row actions">' +
      (k && k !== "待分类" ? btn("delCat", "移除分类", "", "warn") : "") +
      '<div class="space"></div>' +
      (k ? btn("child", "新建子分类", "", "border") : "") +
      btn("saveCat", "保存", "", "primary") +
      "</div>",
  );
  $("fname").focus();
}
function confirmFiles(arr) {
  if (!arr.length) return;
  files = arr;
  show(
    "import",
    "导入 " + files.length + " 篇论文",
    '<p class="clip">' +
      esc(files[0].split("\\").pop()) +
      (files.length > 1 ? " 等 " + files.length + " 个文件" : "") +
      '</p><label><input id="copyPdf" type="checkbox"> 复制到文献库（默认引用，移动原件可能导致失效）</label><label><input id="read" type="checkbox"> 这些论文已经读过</label><label><input id="local" type="checkbox"> 仅本地保存，不发送给 AI</label><div class="block"><small>使用当前全局模型处理正文，自动分类、生成摘要' +
      (state.prefs.auto ? "、翻译英文论文" : "") +
      '，消耗套餐额度。原始文件保持不变，重复文件自动跳过。</small></div><div class="row actions">' +
      btn("close", "取消") +
      btn("import", "确认导入", "download", "primary") +
      "</div>",
  );
}
async function importAll() {
  if (importing) return;
  const read = $("read").checked,
    copy = $("copyPdf").checked,
    local = $("local").checked,
    arr = [...files];
  close();
  importing = true;
  try {
    if (!local) await prefs({ consent: true });
    let count = 0,
      issues = [];
    for (let [i, file] of arr.entries()) {
      flash("正在导入 " + (i + 1) + " / " + arr.length);
      try {
        const r = await call("import", { file, read, local, copy });
        if (r === "成功") count++;
        else issues.push(file.split("\\").pop() + " · " + r);
      } catch (e) {
        issues.push(file.split("\\").pop() + " · " + e.message.slice(0, 200));
      }
    }
    view = 0;
    tagFilter = category = q = $("query").value = "";
    await load();
    flash("已导入 " + count + " 篇论文");
    if (issues.length)
      show(
        "issues",
        "以下文件已跳过",
        issues.map((x) => "<p>" + esc(x) + "</p>").join(""),
      );
  } finally {
    importing = false;
  }
}
const modes = ["原文", "中文翻译", "双语对照", "AI 摘要"];
function md(text) {
  const formulas = [];
  const src = (text || "").replace(
    /\$\$[\s\S]+?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^$\n]+?\$/g,
    (m) => "PDQMATH" + (formulas.push(m) - 1) + "END",
  );
  const safe = DOMPurify.sanitize(marked.parse(src), {
    ALLOWED_TAGS: [
      "p",
      "em",
      "strong",
      "b",
      "pre",
      "code",
      "blockquote",
      "br",
      "ol",
      "li",
      "ul",
      "h1",
      "h2",
      "h3",
      "h4",
      "hr",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
    ],
    ALLOWED_ATTR: [],
    ALLOW_DATA_ATTR: false,
  });
  return (
    '<div class="md">' +
    safe
      .replace(/\[\s*第\s*(\d+)\s*页\s*\]/g, (_, n) =>
        btn("cite", "第 " + n + " 页", "", "", n),
      )
      .replace(/PDQMATH(\d+)END/g, (_, i) => esc(formulas[+i])) +
    "</div>"
  );
}
let figureRequest,
  selectedFigures = [],
  pageFigures = [];
async function showFigures(doc, page) {
  const article = $("translationPage")?.querySelector(".md");
  if (!article || !doc) return;
  figureRequest ??= call("figures", { id: p.id });
  const layout = await figureRequest;
  if (!article.isConnected || pdf !== doc || p?.page !== page) return;
  if (!layout) {
    figureRequest = Promise.resolve({});
    return flash("未能提取插图，可在原文中框选截图提问");
  }
  pageFigures = (layout[page] || []).filter(
    ({ label, rect }) =>
      Number.isSafeInteger(label) &&
      Array.isArray(rect) &&
      rect.length === 4 &&
      rect.every((v) => Number.isFinite(v) && v >= 0 && v <= 1) &&
      rect[2] > 0 &&
      rect[3] > 0,
  );
  const paragraphs = [...article.querySelectorAll("p, h1, h2, h3, h4")];
  for (const { label } of pageFigures) {
    const pattern = new RegExp(
      "(?:^|\\n)\\s*(?:图|Fig\\.|Figure)\\s*" + label + "(?=[.。:：．\\s]|$)",
      "i",
    );
    const caption = paragraphs.find((el) => pattern.test(el.textContent));
    const figure = document.createElement("figure");
    figure.className = "translationFigure";
    figure.innerHTML =
      '<button class="figureThumb" data-do="openFigure" data-v="' +
      label +
      '" aria-label="打开图 ' +
      label +
      '"><canvas data-figure="' +
      label +
      '"></canvas></button>';
    figure.dataset.caption = "图 " + label + " · 点击查看原图，右键提问";
    if (caption) caption.before(figure);
    else article.append(figure);
  }
  drawThumbnails(page);
}
async function drawFigure(canvas, doc, page, figure, width, scale = 1) {
  const original = await doc.getPage(page);
  if (!canvas.isConnected && (canvas.id || canvas.hasAttribute("data-figure")))
    return;
  const [x, y, w, h] = figure.rect;
  const dimensions = original.getViewport({ scale: 1 });
  const cropWidth = w * dimensions.width,
    cropHeight = h * dimensions.height;
  const base = Math.max(1, width) / cropWidth;
  const resolution = Math.min(
    base * scale * Math.min(2, devicePixelRatio || 1),
    Math.sqrt(16000000 / (cropWidth * cropHeight)),
  );
  const viewport = original.getViewport({ scale: resolution });
  canvas.width = Math.ceil(w * viewport.width);
  canvas.height = Math.ceil(h * viewport.height);
  canvas.style.width = Math.round(width * scale) + "px";
  canvas.style.height = "auto";
  await original.render({
    canvasContext: canvas.getContext("2d"),
    viewport,
    transform: [1, 0, 0, 1, -x * viewport.width, -y * viewport.height],
  }).promise;
}
function drawThumbnails(page) {
  for (const canvas of $("paper").querySelectorAll("[data-figure]")) {
    const figure = pageFigures.find(
      (item) => item.label === +canvas.dataset.figure,
    );
    if (!figure) continue;
    const width = Math.min(920, canvas.closest("figure").clientWidth - 18);
    drawFigure(canvas, pdf, page, figure, width).catch(() => {
      if (canvas.isConnected)
        canvas.replaceWith(
          Object.assign(document.createElement("span"), {
            textContent: "打开原图",
          }),
        );
    });
  }
}
let openedFigure;
function openFigure(label) {
  const figure = pageFigures.find((item) => item.label === +label);
  if (!figure || !pdf) return;
  openedFigure = { doc: pdf, page: p.page, figure, zoom: 1 };
  show(
    "figure",
    "图 " + label,
    '<div class="row figureControls">' +
      btn("figureOut", "缩小", "minus", "border") +
      btn("figureFit", "适合窗口", "maximize", "border") +
      btn("figureIn", "放大", "plus", "border") +
      '<small id="figureScale"></small></div><div id="figureScroller"><canvas id="largeFigure"></canvas></div>',
  );
  const scroller = $("figureScroller");
  scroller.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      adjustFigure(event.deltaY < 0 ? 1.25 : 0.8);
    },
    { passive: false },
  );
  adjustFigure(0);
}
function adjustFigure(multiplier) {
  const scroller = $("figureScroller");
  if (!openedFigure || !scroller) return;
  const { doc, page, figure } = openedFigure;
  const fit = Math.min(
    scroller.clientWidth - 24,
    ((((scroller.clientHeight - 24) * figure.rect[2]) / figure.rect[3]) * 612) /
      792,
  );
  const zoom = (openedFigure.zoom = multiplier
    ? Math.max(0.75, Math.min(5, openedFigure.zoom * multiplier))
    : 1);
  $("figureScale").textContent = Math.round(zoom * 100) + "%";
  // Each render gets a fresh canvas so rapid clicks cannot overlap on PDF.js.
  const canvas = document.createElement("canvas");
  canvas.id = "largeFigure";
  $("largeFigure").replaceWith(canvas);
  drawFigure(canvas, doc, page, figure, fit, zoom).catch(() => {
    if (canvas.isConnected) flash("暂时无法显示此图");
  });
}
function math(el) {
  renderMathInElement(el, {
    throwOnError: false,
    trust: false,
    delimiters: [
      { left: "$$", right: "$$", display: true },
      { left: "$", right: "$", display: false },
      { left: "\\(", right: "\\)", display: false },
      { left: "\\[", right: "\\]", display: true },
    ],
  });
}
async function open(id) {
  await call("edit", { id, visit: true });
  p = await call("info", { id });
  $("library").hidden = true;
  $("reader").hidden = false;
  $("discussion").replaceChildren();
  figureRequest = openedFigure = undefined;
  selectedFigures = [];
  mode = 0;
  side = 0;
  zoom = 1;
  draftVersion++;
  attachments = [];
  quote = $("question").value = "";
  $("notes").value = p.notes;
  dirty = false;
  $("saved").textContent = "保存在本地";
  await modelUI.refresh();
  $("outline").hidden = innerWidth < 1250;
  $("assistant").hidden = $("assistantDivider").hidden = false;
  editingSideNote = false;
  applyAssistantWidth();
  topbar();
  chat();
  icons();
  $("paper").textContent = "正在打开原文…";
  try {
    const bytes = await call("pdf", { id }),
      r = new URL("../../node_modules/pdfjs-dist/", import.meta.url).href;
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(bytes),
      isEvalSupported: false,
      cMapUrl: r + "cmaps/",
      cMapPacked: true,
      standardFontDataUrl: r + "standard_fonts/",
      wasmUrl: r + "wasm/",
    }).promise;
    if (p?.id !== id) {
      doc.destroy();
      return;
    }
    pdf = doc;
    render();
  } catch (e) {
    if (p?.id !== id) return;
    $("paper").innerHTML =
      esc("原文无法打开。" + e.message) +
      btn("locatePdf", "重新定位", "", "border", id);
    if (Object.keys(p.translations).length)
      $("paper").innerHTML += Object.entries(p.translations)
        .map(([page, text]) => "<h3>第 " + esc(page) + " 页</h3>" + md(text))
        .join("");
  }
}
function topbar() {
  if (!p) return;
  $("rTop").innerHTML =
    btn("back", "文献库", "arrow-left") +
    btn("outline", "", "panel-left", "", "", "目录") +
    '<strong class="clip" title="' +
    esc(p.title) +
    '">' +
    esc(p.title) +
    "</strong>" +
    btn("star", "", "star", p.star ? "star" : "", p.id, "收藏") +
    btn("versions", "版本", "", "", p.id, "查看文献版本") +
    btn("edit", "", "ellipsis", "", p.id, "编辑论文") +
    btn(
      "status",
      p.status === 2 ? "标为未读" : "标记已读",
      p.status === 2 ? "rotate-ccw" : "check",
      "border",
      p.id,
    ) +
    btn(
      "assistant",
      "论文助手",
      "messages-square",
      $("assistant").hidden ? "" : "active",
    );
  $("modes").innerHTML =
    modes
      .map((x, i) => btn("mode", x, "", mode === i ? "active" : "", i))
      .join("") +
    (mode === 0 || mode === 2
      ? btn(
          "crop",
          "",
          "scan-line",
          drawing ? "active" : "",
          "",
          "框选图片或公式提问",
        )
      : "");
  $("outline").innerHTML =
    "<h3>目录</h3>" +
    (p.outline.length
      ? p.outline.map((o) => btn("cite", o.title, "", "", o.page)).join("")
      : Array.from({ length: p.total }, (_, i) =>
          btn(
            "cite",
            "第 " + (i + 1) + " 页",
            "",
            p.page === i + 1 ? "active" : "",
            i + 1,
          ),
        ).join(""));
  $("pages").innerHTML =
    mode === 3
      ? "<small>AI 生成内容请对照原文核实</small>"
      : btn("prev", "", "chevron-left", "", "", "上一页") +
        '<input id="number" value="' +
        p.page +
        '"> / ' +
        p.total +
        btn("next", "", "chevron-right", "", "", "下一页") +
        '<div style="width:20px"></div>' +
        btn("out", "", "minus", "", "", "缩小") +
        btn("reset", Math.round(zoom * 100) + "%", "", "", "", "重置缩放") +
        btn("in", "", "plus", "", "", "放大");
  if ($("number"))
    $("number").onkeydown = (e) => {
      if (e.key === "Enter") go(Number(e.target.value));
    };
  $("scope").textContent =
    "第 " + p.page + " 页 · " + (p.local ? "仅本地收录" : "当前论文");
  icons();
}
function work(type) {
  const j = state.jobs.find((j) => j.id === p.id && j.type === type);
  if (j)
    return (
      '<div class="jobInfo"><p>' +
      esc(jobLabel(j)) +
      '</p><div class="row">' +
      btn("tasks", "任务中心", "list-checks", "border") +
      (type === "翻译" &&
      !j.error &&
      !state.prefs.paused &&
      !(j.active && j.page === p.page)
        ? j.priorityPage === p.page
          ? "<small>本页已优先</small>"
          : btn("firstPage", "优先翻译本页", "arrow-up", "primary")
        : "") +
      "</div></div>"
    );
  if (!p.pages.some((t) => t.trim()))
    return "<p>未检测到文字层。可在原文中框选页面提问。</p>";
  return btn(
    "start",
    type === "摘要" ? "生成精读摘要" : "翻译全文",
    "sparkles",
    "border",
    type,
  );
}
async function render(reset = true) {
  if (!p || !pdf) return;
  const n = ++serial,
    el = $("paper"),
    pg = p.page;
  drawing = false;
  topbar();
  $("selection").hidden = true;
  if (reset) {
    el.scrollTop = 0;
    el.scrollLeft = 0;
  }
  let content = "";
  if (mode === 3)
    content =
      '<div class="article"><small>' +
      esc(p.category) +
      "</small><h2>" +
      esc(p.chinese || p.title) +
      '</h2><p class="sm">' +
      esc(p.tags.join("  ·  ")) +
      "</p>" +
      (p.summary
        ? md(p.summary)
        : "<br>" + work("摘要") + "<br><h3>原文摘录</h3>" + esc(p.excerpt)) +
      "</div>";
  else {
    if (mode !== 1) content = '<div id="sheet" class="sheet"></div>';
    if (mode > 0)
      content +=
        '<div class="article" id="translationPage" style="font-size:' +
        16 * zoom +
        'px"><small>中文译文 · 第 ' +
        pg +
        " 页</small>" +
        (p.translations[pg]
          ? md(p.translations[pg])
          : p.pages[pg - 1]?.trim()
            ? "<br>" + work("翻译")
            : "<p>本页没有可提取文字，请查看原文。</p>") +
        "</div>";
    if (mode === 2) content = '<div class="split">' + content + "</div>";
  }
  el.innerHTML = content;
  icons();
  math(el);
  pageFigures = [];
  showFigures(pdf, pg).catch(() => {
    if (n === serial) flash("未能显示插图，请查看原文");
  });
  paintMarks();
  const sheet = $("sheet");
  if (!sheet) return;
  try {
    const page = await pdf.getPage(pg);
    if (serial !== n) return;
    const width =
      (el.clientWidth - 38 - (mode === 2 ? 16 : 0)) / (mode === 2 ? 2 : 1);
    const scale = (width / page.getViewport({ scale: 1 }).width) * zoom;
    const viewport = page.getViewport({ scale }),
      dpr = Math.min(
        2,
        Math.max(1.45, devicePixelRatio),
        Math.sqrt(16000000 / (viewport.width * viewport.height)),
      );
    if (mode === 2)
      sheet.parentElement.style.gridTemplateColumns =
        viewport.width + "px minmax(280px,1fr)";
    sheet.style.width = viewport.width + "px";
    sheet.style.height = viewport.height + "px";
    sheet.style.setProperty("--total-scale-factor", scale);
    sheet.style.setProperty("--scale-factor", scale);
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width * dpr;
    canvas.height = viewport.height * dpr;
    sheet.append(canvas);
    await page.render({
      canvasContext: canvas.getContext("2d"),
      transform: [dpr, 0, 0, dpr, 0, 0],
      viewport,
    }).promise;
    if (serial !== n) return;
    const layer = document.createElement("div");
    layer.className = "textLayer";
    sheet.append(layer);
    await new pdfjs.TextLayer({
      textContentSource: await page.getTextContent(),
      container: layer,
      viewport,
    }).render();
    if (serial !== n) return;
    paintMarks();
    sheet.onpointerdown = crop;
  } catch (e) {
    if (n === serial) flash("页面加载失败 " + e.message);
  }
}
function findMarkRange(root, text) {
  if (!root) return null;
  const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const offsets = [];
  let haystack = "",
    node;
  while ((node = nodes.nextNode())) {
    if (node.parentElement.closest(".katex")) continue;
    for (let index = 0; index < node.length; index++) {
      const part = node.data[index].normalize("NFKC").replace(/\s/g, "");
      haystack += part;
      for (let i = 0; i < part.length; i++) offsets.push([node, index]);
    }
  }
  const needle = text.normalize("NFKC").replace(/\s/g, "");
  const at = needle ? haystack.indexOf(needle) : -1;
  if (at < 0) return null;
  const range = document.createRange();
  range.setStart(...offsets[at]);
  const [end, offset] = offsets[at + needle.length - 1];
  range.setEnd(end, offset + 1);
  return range;
}
function translationRange(root, mark) {
  if (!root) return null;
  if (!Number.isInteger(mark.start) || !Number.isInteger(mark.end))
    return findMarkRange(root, mark.text);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0,
    started = false,
    node;
  while ((node = walker.nextNode())) {
    const next = offset + node.length;
    if (!started && mark.start < next) {
      range.setStart(node, mark.start - offset);
      started = true;
    }
    if (started && mark.end <= next) {
      range.setEnd(node, mark.end - offset);
      return range.toString().trim() === mark.text
        ? range
        : findMarkRange(root, mark.text);
    }
    offset = next;
  }
  return findMarkRange(root, mark.text);
}
function pageRects(range, sheet) {
  const box = sheet.getBoundingClientRect();
  if (!box.width || !box.height) return [];
  return [...range.getClientRects()]
    .map((r) => {
      const left = Math.max(r.left, box.left),
        right = Math.min(r.right, box.right);
      const top = Math.max(r.top, box.top),
        bottom = Math.min(r.bottom, box.bottom);
      return [
        (left - box.left) / box.width,
        (top - box.top) / box.height,
        (right - left) / box.width,
        (bottom - top) / box.height,
      ];
    })
    .filter(([, , width, height]) => width > 0 && height > 0);
}
function paintMarks() {
  CSS.highlights.delete("paperdesk");
  if (!p) return;
  const sheet = $("sheet"),
    layer = sheet?.querySelector(".textLayer");
  sheet?.querySelector(".highlightOverlay")?.remove();
  const overlay = document.createElement("div");
  overlay.className = "highlightOverlay";
  overlay.setAttribute("aria-hidden", "true");
  const visibleRanges = [];
  for (const mark of p.marks.filter((mark) => mark.page === p.page)) {
    if (sheet && mark.source !== "translation") {
      const legacy = mark.source ? null : findMarkRange(layer, mark.text);
      for (const [x, y, width, height] of mark.rects ||
        (legacy ? pageRects(legacy, sheet) : [])) {
        const box = document.createElement("span");
        Object.assign(box.style, {
          left: x * 100 + "%",
          top: y * 100 + "%",
          width: width * 100 + "%",
          height: height * 100 + "%",
        });
        overlay.append(box);
      }
    }
    if (mark.source !== "original") {
      const range = translationRange(
        $("translationPage")?.querySelector(".md"),
        mark,
      );
      if (range) visibleRanges.push(range);
    }
  }
  if (overlay.childElementCount) sheet.append(overlay);
  if (visibleRanges.length)
    CSS.highlights.set("paperdesk", new Highlight(...visibleRanges));
}
let selectedMark;
async function updateMark(id, operation) {
  const marks = await call("highlight", { id, ...operation });
  if (p?.id === id) {
    p.marks = marks;
    paintMarks();
    chat();
  }
}
function crop(e) {
  if (!drawing) return;
  e.preventDefault();
  const sheet = e.currentTarget,
    canvas = sheet.querySelector("canvas"),
    rect = sheet.getBoundingClientRect(),
    x = e.clientX - rect.x,
    y = e.clientY - rect.y;
  const box = document.createElement("div");
  box.id = "crop";
  sheet.append(box);
  sheet.setPointerCapture(e.pointerId);
  let left, top, w, h;
  sheet.onpointermove = (m) => {
    let a = Math.max(0, Math.min(rect.width, m.clientX - rect.x)),
      b = Math.max(0, Math.min(rect.height, m.clientY - rect.y));
    left = Math.min(x, a);
    top = Math.min(y, b);
    w = Math.abs(x - a);
    h = Math.abs(y - b);
    Object.assign(box.style, {
      left: left + "px",
      top: top + "px",
      width: w + "px",
      height: h + "px",
    });
  };
  sheet.onpointerup = () => {
    sheet.onpointermove = sheet.onpointerup = null;
    drawing = false;
    sheet.classList.remove("draw");
    box.remove();
    topbar();
    if (w > 8 && h > 8) {
      const c = document.createElement("canvas"),
        ratio = canvas.width / rect.width;
      c.width = w * ratio;
      c.height = h * ratio;
      c.getContext("2d").drawImage(
        canvas,
        left * ratio,
        top * ratio,
        c.width,
        c.height,
        0,
        0,
        c.width,
        c.height,
      );
      addImages([
        async () => ({ data: c.toDataURL(), name: "第 " + p.page + " 页截图" }),
      ]);
    }
  };
}
async function addImages(items) {
  if (attachments.length + pendingImages + items.length > 8) {
    flash("一次最多添加 8 张图片");
    return false;
  }
  const version = draftVersion;
  pendingImages += items.length;
  try {
    const added = [];
    for (const make of items) added.push(await make());
    if (version !== draftVersion || !p) return false;
    for (const item of added)
      if (!attachments.some((x) => x.data === item.data))
        attachments.push(item);
    compose();
    return true;
  } catch (e) {
    flash("图片读取失败：" + e.message);
    return false;
  } finally {
    pendingImages -= items.length;
  }
}
$("question").onpaste = (e) => {
  const files = Array.from(e.clipboardData.files).filter((f) =>
    f.type.startsWith("image/"),
  );
  if (!files.length) return;
  e.preventDefault();
  addImages(
    files.map((file) => async () => {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      const scale = Math.min(
        1,
        Math.sqrt(8000000 / (bitmap.width * bitmap.height)),
      );
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas
        .getContext("2d")
        .drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      return { data: canvas.toDataURL(), name: "粘贴截图" };
    }),
  );
};

function figureSource(canvas) {
  const label = +canvas.dataset.figure,
    page = p.page,
    doc = pdf;
  const figure = pageFigures.find((f) => f.label === label);
  const caption =
    canvas
      .closest("figure")
      .nextElementSibling?.textContent.trim()
      .split("\n")[0]
      .slice(0, 450) || "";
  return async () => {
    const target = document.createElement("canvas");
    await drawFigure(target, doc, page, figure, 1400);
    return {
      data: target.toDataURL(),
      name: "图 " + label + " · 第 " + page + " 页",
      caption,
    };
  };
}
$("paper").oncontextmenu = (e) => {
  const canvas = e.target
    .closest(".translationFigure")
    ?.querySelector("canvas[data-figure]");
  if (!canvas) return;
  e.preventDefault();
  selectedFigures = [figureSource(canvas)];
  const menu = $("selection");
  menu.innerHTML =
    btn("askFigure", "针对此图提问") +
    btn("addFigure", "添加到提问") +
    btn("copyFigure", "复制图片") +
    btn("openFigure", "查看大图", "", "", canvas.dataset.figure);
  menu.hidden = false;
  const half = menu.offsetWidth / 2 + 6;
  menu.style.left =
    Math.max(half, Math.min(innerWidth - half, e.clientX)) + "px";
  menu.style.top = Math.max(8, e.clientY - 52) + "px";
};

function compose() {
  side = 0;
  const hidden = $("assistant").hidden;
  $("assistant").hidden = $("assistantDivider").hidden = false;
  chat();
  if (hidden) render(false);
  $("question").focus();
}
async function go(num) {
  if (!p || !Number.isInteger(num) || num < 1 || num > p.total) {
    if ($("number") && p) $("number").value = p.page;
    return;
  }
  p.page = num;
  if (mode === 3) mode = 0;
  render();
  await call("edit", { id: p.id, page: num });
}
let editingSideNote = false;
const divider = $("assistantDivider");
let assistantWidth = Number(localStorage.getItem("assistantWidth")) || 0;
function applyAssistantWidth() {
  if (!assistantWidth) return;
  const max = Math.max(
    300,
    innerWidth - ($("outline").hidden ? 0 : $("outline").offsetWidth) - 270,
  );
  $("assistant").style.width =
    Math.min(max, Math.max(290, assistantWidth)) + "px";
}
divider.onpointerdown = (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  divider.setPointerCapture(e.pointerId);
  divider.classList.add("dragging");
};
divider.onpointermove = (e) => {
  if (!divider.hasPointerCapture(e.pointerId)) return;
  assistantWidth = innerWidth - e.clientX;
  applyAssistantWidth();
};
function finishResize() {
  divider.classList.remove("dragging");
  assistantWidth = $("assistant").offsetWidth || assistantWidth;
  localStorage.setItem("assistantWidth", String(assistantWidth));
  render(false);
}
divider.onlostpointercapture = finishResize;
divider.onkeydown = (e) => {
  if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
  e.stopPropagation();
  e.preventDefault();
  assistantWidth =
    $("assistant").offsetWidth + (e.key === "ArrowLeft" ? 32 : -32);
  applyAssistantWidth();
  finishResize();
};
function chat() {
  const el = $("discussion"),
    bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
  $("sideTabs").innerHTML = ["论文助手", "笔记", "高亮"]
    .map((s, i) => btn("side", s, "", side === i ? "active" : "", i))
    .join("");
  $("notes").hidden = side !== 1 || !editingSideNote;
  el.hidden = side === 1 && editingSideNote;
  $("compose").hidden = $("modelBar").hidden = side !== 0;
  $("saveBar").hidden = side === 0;
  const noteJob = state.jobs.find(
    (j) => j.id === p.id && j.type === "整理笔记",
  );
  if (noteJob || !dirty)
    $("saved").textContent = noteJob
      ? noteJob.error
        ? "整理失败 · 任务中心可重试"
        : noteJob.active
          ? "正在整理笔记…"
          : "笔记整理已排队"
      : "已保存到本地";
  if (side === 1) {
    if (!editingSideNote) {
      el.innerHTML = md(p.notes || "暂无笔记");
      math(el);
    }
    $("sideNoteEdit").hidden = false;
    $("sideNoteEdit").textContent = editingSideNote ? "预览" : "编辑";
    $("sideFull").hidden = false;
    icons();
    return;
  }
  $("sideNoteEdit").hidden = $("sideFull").hidden = true;
  if (side === 2) {
    el.innerHTML =
      p.marks
        .map(
          (m) =>
            '<div class="block"><div class="row">' +
            btn(
              "showMark",
              "第 " +
                m.page +
                " 页" +
                (m.source === "translation" ? " · 译文" : ""),
              "highlighter",
              "green",
              m.id,
            ) +
            '<div class="space"></div>' +
            btn("unmark", "", "trash-2", "", m.id, "移除高亮") +
            "</div>" +
            esc(m.text) +
            "</div>",
        )
        .join("") || "<small>选中原文中的文字即可添加高亮。</small>";
    icons();
    return;
  }
  const jobs = state.jobs.filter((j) => j.id === p.id && j.type === "问答");
  el.innerHTML =
    (p.chat.length || jobs.length
      ? ""
      : '<div class="intro"><div class="row green">' +
        icon("sparkles") +
        "<h3>从这篇论文开始提问</h3></div><p>选中文字，或用原文上方的框选工具截取图表与公式。回答会保存在这篇论文中。</p>" +
        [
          "这篇论文解决了什么问题？",
          "解释当前页的关键公式",
          "实验结果支持作者的结论吗？",
        ]
          .map((s) => btn("suggest", s, "arrow-up-right", "border", s))
          .join("") +
        "</div>") +
    p.chat
      .map(
        (c, i) =>
          '<div class="bubble"><small>第 ' +
          c.page +
          " 页 " +
          esc(c.quote.slice(0, 55)) +
          "</small>" +
          esc(c.q) +
          "</div>" +
          '<small class="responseLabel">' +
          esc(modelUI.label(c.route)) +
          "</small>" +
          md(c.a) +
          btn("saveAnswer", "存入笔记", "notebook-pen", "sm", i),
      )
      .join("") +
    jobs
      .map(
        (j) =>
          '<div class="bubble">' +
          "<small>" +
          esc(modelUI.label(j.route)) +
          "</small>" +
          esc(j.q) +
          "</div>" +
          btn(
            "tasks",
            j.error
              ? "未完成 · 查看任务"
              : state.prefs.paused
                ? "已暂停"
                : "正在等待回答…",
            "clock",
            "sm",
          ),
      )
      .join("");
  $("attachments").innerHTML = attachments
    .map(
      (x, i) =>
        '<div class="attachment"><img src="' +
        x.data +
        '"><small class="clip" title="' +
        esc(x.caption || x.name) +
        '">' +
        esc(x.name) +
        "</small>" +
        btn("removeImage", "", "x", "", String(i), "移除图片") +
        "</div>",
    )
    .join("");
  $("quoted").innerHTML = quote
    ? '<div class="row"><small class="clip">' +
      esc(quote) +
      "</small>" +
      btn("clear", "", "x", "", "", "移除引用") +
      "</div>"
    : "";
  icons();
  math(el);
  if (bottom || !p.chat.length) el.scrollTop = el.scrollHeight;
}
function enableAI(fn, permission) {
  if (p.local || !state.prefs.consent || permission?.needed) {
    callback = fn;
    show(
      "consent",
      permission ? "使用外部 API 问答" : "使用 Codex 处理本次请求",
      (permission
        ? "<p>将问题、相关论文正文和此服务的近期对话发送到 <b>" +
          esc(permission.base) +
          "</b>，由服务商单独计费。" +
          (p.local
            ? "仅对此次提问授权。"
            : "本次启动期间使用该连接将不再重复提示。") +
          "</p>"
        : "<p>继续将把相关正文、问题和选中的截图发送给 Codex，并使用套餐额度。</p>") +
        '<div class="actions row">' +
        btn("close", "取消") +
        btn("confirmAI", "继续", "", "primary") +
        "</div>",
    );
  } else return fn();
}
function send() {
  if (pendingImages) return flash("图片正在载入，请稍候");
  const image = attachments.length ? attachments.map((x) => x.data) : undefined;
  const question =
    $("question").value.trim() || (image ? "请结合论文解释所附图片" : "");
  if (!question) return;
  if (
    state.jobs.some(
      (j) => j.type === "问答" && j.id === p.id && j.q === question,
    )
  )
    return flash("这个问题正在处理中");
  let selection;
  try {
    selection = modelUI.current();
  } catch (e) {
    return flash(e.message);
  }
  const permission = modelUI.permission(selection);
  if (permission && image)
    return flash("外部 API 仅支持文字，请移除截图或切换至 Codex");
  const id = p.id;
  return enableAI(async () => {
    permission?.approve();
    try {
      await call("start", {
        id,
        selection,
        confirmed: permission?.revision,
        type: "问答",
        q: question,
        quote: [
          quote,
          ...attachments.map(
            (x, i) =>
              "附件 " + (i + 1) + "：" + x.name + " " + (x.caption || ""),
          ),
        ]
          .filter(Boolean)
          .join("\n"),
        image,
        page: p.page,
      });
    } catch (e) {
      return flash(e.message.replace(/^.*Error: /, ""));
    }
    if (p?.id !== id) return;
    draftVersion++;
    attachments = [];
    quote = $("question").value = "";
    chat();
    $("discussion").scrollTop = $("discussion").scrollHeight;
  }, permission);
}
let saving = 0,
  dirty = false,
  lastWrite = Promise.resolve(true);
desk.onStorageError(flash);
function saveNotes() {
  if (!p) return Promise.resolve(true);
  const seq = ++saving,
    id = p.id,
    notes = $("notes").value;
  dirty = true;
  $("saved").textContent = "保存中…";
  const data = { id, notes };
  lastWrite = call("annotations", data)
    .then((copied) => {
      if (p?.id === id && seq === saving) {
        dirty = false;
        p.notes = notes;
        $("saved").textContent = copied
          ? "已保存到本地"
          : "已保存 · 副本待更新";
      }
      return true;
    })
    .catch(() => {
      if (seq === saving) {
        $("saved").textContent = "保存失败，请重试";
        flash("保存失败，请检查磁盘空间，暂时不要关闭窗口");
      }
      return false;
    });
  return lastWrite;
}
$("notes").oninput = () => saveNotes();
window.addEventListener("beforeunload", (e) => {
  if (p && dirty && !desk.flushNotes({ id: p.id, notes: $("notes").value })) {
    e.preventDefault();
    e.returnValue = false;
    flash("保存失败，请检查磁盘空间");
  }
});
$("question").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
};
$("paper").onmouseup = (e) => {
  const selection = window.getSelection(),
    sel = selection.toString().trim();
  selectedMark = null;
  if (sel && !drawing && p && selection.rangeCount) {
    const range = selection.getRangeAt(0),
      sheet = $("sheet");
    const original = sheet?.querySelector(".textLayer"),
      translation = $("translationPage")?.querySelector(".md");
    const inside = (element) =>
      element?.contains(range.startContainer) &&
      element.contains(range.endContainer);
    if (inside(original)) {
      const rects = pageRects(range, sheet);
      if (rects.length)
        selectedMark = {
          id: p.id,
          mark: {
            page: p.page,
            text: sel.slice(0, 7000),
            source: "original",
            rects,
          },
        };
    } else if (inside(translation)) {
      const prefix = document.createRange();
      prefix.selectNodeContents(translation);
      prefix.setEnd(range.startContainer, range.startOffset);
      const start = prefix.toString().length;
      selectedMark = {
        id: p.id,
        mark: {
          page: p.page,
          text: sel.slice(0, 7000),
          source: "translation",
          start,
          end: start + range.toString().length,
        },
      };
    }

    selectedFigures = inside(translation)
      ? Array.from(translation.querySelectorAll("canvas[data-figure]"))
          .filter((c) => range.intersectsNode(c))
          .map(figureSource)
      : [];
    $("selection").innerHTML =
      btn(
        "quote",
        selectedFigures.length ? "图文提问" : "提问",
        "message-circle",
      ) +
      btn("translate", "翻译", "languages") +
      (selectedMark ? btn("mark", "高亮", "highlighter") : "") +
      btn("note", "笔记", "notebook-pen");
    icons();
    $("selection").hidden = false;
    $("selection").style.left =
      Math.max(175, Math.min(innerWidth - 175, e.clientX)) + "px";
    $("selection").style.top = Math.max(8, e.clientY - 62) + "px";
    $("selection").dataset.text = sel.slice(0, 7000);
  }
};
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#selection")) $("selection").hidden = true;
});
window.addEventListener("resize", () => {
  applyAssistantWidth();
  clearTimeout(window.resizeTimer);
  window.resizeTimer = setTimeout(() => render(false), 150);
});
async function action(k, v) {
  const d = state.list.find((x) => x.id === v) || p;
  const change = (a) => call("edit", { id: d.id, ...a });
  switch (k) {
    case "globalModel":
      return globalModel();
    case "fullNote":
      if (dirty && !(await lastWrite)) return;
      return showNote(v || p?.id);
    case "notePaper":
      close();
      if (p) return go(p.page);
      return open(v);
    case "editFullNote":
      return editNote();
    case "saveFullNote": {
      const text = $("fullNoteText").value;
      await call("annotations", {
        id: fullNote.id,
        notes: text,
        expected: fullNote.notes || "",
      });
      if (p?.id === fullNote.id) {
        p.notes = text;
        $("notes").value = text;
        chat();
      }
      await showNote(fullNote.id);
      await load();
      break;
    }
    case "sideNoteEdit":
      editingSideNote = !editingSideNote;
      chat();
      if (editingSideNote) $("notes").focus();
      break;
    case "firstPage":
      return call("priorityPage", { id: p.id, page: p.page });
    case "online":
      return onlineUI.open();
    case "zotero":
      return zoteroUI.open();
    case "finder":
      return finder();
    case "seek":
      return find(true);
    case "keywords":
      return find(false);
    case "found":
      close();
      return open(v);
    case "close":
      return close();
    case "editTags":
      return editTags(d);
    case "tagFilter":
    case "clearTag":
      tagFilter = k === "clearTag" ? "" : v;
      $("shelf").scrollTop = 0;
      shelf();
      icons();
      return;
    case "view":
    case "filter":
      zoteroFilter = tagFilter = "";
      view = k === "view" ? +v : view === 7 ? 7 : 0;
      category = k === "filter" ? v : "";
      sort = view === 5 ? "visited" : "added";
      q = $("query").value = "";
      $("shelf").scrollTop = 0;
      return load();
    case "fold":
      collapsed.has(v) ? collapsed.delete(v) : collapsed.add(v);
      sidebar();
      icons();
      break;
    case "refreshModels": {
      const auth = await modelUI.refresh(null, true);
      state.auth = auth;
      return;
    }
    case "api":
      await modelUI.refresh();
      return modelUI.config();
    case "discover":
    case "saveApi":
    case "removeApi":
      return modelUI.manage(k);
    case "readingFiles":
      return call("readingFiles", { id: p.id });
    case "settings":
      return settings();
    case "tasks":
      return tasks();
    case "check":
      await call("auth");
      await load();
      settings();
      break;
    case "pause":
      await prefs({ paused: !state.prefs.paused });
      await load();
      if (modal === "settings") settings();
      break;
    case "cancel":
    case "retry":
      await call("task", { key: v, remove: k === "cancel" });
      break;
    case "reveal":
    case "bib":
      return call(k);
    case "health":
      return fileHealth({ $, esc, show, call });
    case "backup":
      return backupPanel();
    case "add":
    case "dir":
      if (importing) return flash("请等待当前导入完成");
      return confirmFiles(await call("choose", { folder: k === "dir" }));
    case "import":
      return importAll();
    case "folder":
      return folder(v);
    case "child":
      oldCat = "";
      $("fname").value += "/";
      $("fname").focus();
      break;
    case "saveCat":
    case "delCat": {
      let name = k === "saveCat" ? $("fname").value.trim() : "";
      if (!name && k === "saveCat") return;
      if (oldCat && name.startsWith(oldCat + "/")) {
        $("fname").setCustomValidity("请使用「新建子分类」按钮");
        $("fname").reportValidity();
        $("fname").setCustomValidity("");
        return;
      }
      await call("folder", { old: oldCat, name });
      category = "";
      close();
      await load();
      break;
    }
    case "status":
      return change({ status: d.status === 2 ? 0 : 2 });
    case "star":
      return change({ star: !d.star });
    case "edit":
      return edit(p || d);
    case "save": {
      const info = {
        id: focusId,
        lang: $("lang").value,
        status: $("status").selectedIndex,
      };
      for (const key of [
        "title",
        "author",
        "year",
        "doi",
        "venue",
        "category",
        "tags",
      ])
        info[key] = $("f" + key).value.trim();
      info.tags = info.tags
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (!info.category) {
        info.category = $("newCategory").value.trim();
        if (!info.category) {
          $("newCategory").focus();
          return;
        }
      }
      if (!info.title) return;
      await call("edit", info);
      close();
      break;
    }
    case "restore":
    case "trash":
      close();
      await change({ trash: k === "trash" });
      if (p) await action("back");
      break;
    case "versions": {
      const versions = await call("versions", { id: v });
      show(
        "versions",
        "文献版本",
        versions
          .map((x) =>
            btn(
              "switchVersion",
              "V" +
                (x.versionNumber || 1) +
                " · " +
                x.title +
                " · " +
                x.total +
                " 页 · " +
                (x.available ? "原文可用" : "待重新定位") +
                (x.id === v ? "（当前）" : ""),
              "",
              "border",
              x.id,
            ),
          )
          .join("<br>"),
      );
      return;
    }
    case "switchVersion":
      close();
      if (v === p?.id) return;
      await action("back");
      if (!p) return open(v);
      return;
    case "locatePdf":
      if (await call("locatePdf", { id: v })) return open(v);
      return;
    case "read":
      return open(v);
    case "back":
      if (dirty && !(await lastWrite) && !(await saveNotes())) return;
      serial++;
      figureRequest = openedFigure = undefined;
      selectedFigures = attachments = [];
      draftVersion++;
      p = null;
      pdf?.destroy();
      pdf = null;
      $("reader").hidden = true;
      $("library").hidden = false;
      $("paper").replaceChildren();
      return load();
    case "outline":
    case "assistant":
      $(k).hidden = !$(k).hidden;
      if (k === "assistant")
        $("assistantDivider").hidden = $("assistant").hidden;
      render(false);
      break;
    case "mode":
      mode = +v;
      zoom = 1;
      render();
      break;
    case "prev":
    case "next":
      return go(p.page + (k === "prev" ? -1 : 1));
    case "cite":
      if (modal === "fullNote") {
        const id = fullNote.id;
        if (!close()) return;
        if (p?.id !== id) await open(id);
      }
      mode = 0;
      return go(+v);
    case "reset":
    case "in":
    case "out":
      zoom =
        k === "reset"
          ? 1
          : Math.max(0.5, Math.min(3, zoom + (k === "in" ? 0.15 : -0.15)));
      render(false);
      break;
    case "side":
      side = +v;
      chat();
      break;
    case "crop":
      if ($("sheet")) {
        drawing = !drawing;
        $("sheet").classList.toggle("draw", drawing);
        topbar();
        if (drawing) flash("拖动框选公式或图片");
      }
      break;
    case "suggest":
      $("question").value = v;
      return send();
    case "send":
      return send();
    case "askFigure":
    case "addFigure":
      $("selection").hidden = true;
      if (
        (await addImages(selectedFigures)) &&
        k === "askFigure" &&
        !$("question").value
      )
        $("question").value = "请解释这张图的含义和主要结论。";
      return;
    case "copyFigure": {
      $("selection").hidden = true;
      const { data } = await selectedFigures[0]();
      await call("copyFigure", { data });
      return flash("图片已复制");
    }
    case "openFigure":
      $("selection").hidden = true;
      return openFigure(v);
    case "figureIn":
      return adjustFigure(1.25);
    case "figureOut":
      return adjustFigure(0.8);
    case "figureFit":
      return adjustFigure(0);
    case "removeImage":
      attachments.splice(+v, 1);
      return chat();
    case "clear":
      quote = "";
      chat();
      break;
    case "confirmAI":
      close();
      return callback();
    case "start":
      return enableAI(async () => {
        if (!state.prefs.consent) await prefs({ consent: true });
        await call("start", { id: p.id, type: v });
        render();
        flash("已加入任务中心");
      });
    case "quote":
    case "translate":
    case "note":
    case "mark": {
      const text = $("selection").dataset.text;
      $("selection").hidden = true;
      if (k === "mark") {
        if (selectedMark?.id !== p.id || selectedMark.mark.page !== p.page)
          return;
        const { id, mark } = selectedMark;
        selectedMark = null;
        window.getSelection().removeAllRanges();
        await updateMark(id, { mark });
        flash("高亮已保存");
      } else if (k === "note") appendNote("第 " + p.page + " 页\n" + text);
      else {
        if (
          k === "quote" &&
          selectedFigures.length &&
          !(await addImages(selectedFigures))
        )
          return;
        quote = text;
        compose();
        if (k === "translate") {
          $("question").value = "请翻译选中的段落";
          send();
        }
      }
      break;
    }
    case "showMark": {
      const mark = p.marks.find((item) => item.id === v);
      if (!mark) return;
      mode = mark.source === "translation" ? 1 : 0;
      return go(mark.page);
    }
    case "unmark":
      return updateMark(p.id, { remove: v });
    case "saveAnswer": {
      const selection = modelUI.current(),
        permission = modelUI.permission(selection);
      return enableAI(async () => {
        if (dirty && !(await lastWrite)) return;
        await call("start", {
          id: p.id,
          type: "整理笔记",
          answerIndex: +v,
          selection,
          confirmed: permission?.revision,
        });
        permission?.approve();
        side = 1;
        editingSideNote = false;
        chat();
        flash("正在整理本篇笔记，完成后自动保存");
      }, permission);
    }
  }
}
function appendNote(text) {
  $("notes").value += ($("notes").value ? "\n\n" : "") + text;
  saveNotes();
  side = 1;
  editingSideNote = true;
  $("assistant").hidden = $("assistantDivider").hidden = false;
  chat();
  $("notes").focus();
  render(false);
}
import { mountPaperMenu } from "./paper-menu.js";
mountPaperMenu({ call, flash, show, close, action, docs: () => state.list });
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-do]");
  if (t)
    action(t.dataset.do, t.dataset.v).catch((err) => {
      console.error(err);
      flash(err.message);
    });
});
document.ondragstart = (e) => {
  const item = e.target.closest("[data-id]");
  if (item) e.dataTransfer.setData("application/paper", item.dataset.id);
};
document.ondragover = (e) => {
  e.preventDefault();
  if (e.dataTransfer.types.includes("Files") && !p && !modal)
    $("drag").hidden = false;
};
document.ondragleave = (e) => {
  if (!e.relatedTarget) $("drag").hidden = true;
};
document.ondrop = async (e) => {
  e.preventDefault();
  $("drag").hidden = true;
  if (p || modal || importing) return;
  const id = e.dataTransfer.getData("application/paper"),
    category = e.target.closest("[data-cat]")?.dataset.cat;
  if (id && category) await call("edit", { id, category });
  else if (e.dataTransfer.files.length) {
    let arr = await desk.drop([...e.dataTransfer.files]);
    if (arr.length) confirmFiles(arr);
    else flash("请选择 PDF 文件");
  }
};
document.onkeydown = (e) => {
  if (modal) return;
  if (!p && e.ctrlKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    $("query").focus();
  }
  if (!p || /TEXTAREA|INPUT|SELECT/.test(e.target.tagName)) return;
  if (e.key === "ArrowLeft") go(p.page - 1);
  if (e.key === "ArrowRight") go(p.page + 1);
  if (e.key === "Escape") {
    if (drawing) action("crop");
    else action("back");
  }
};
window.addEventListener("focus", () => {
  if (p && !modal) modelUI.refresh();
});
window.addEventListener("unhandledrejection", (e) => flash(e.reason.message));
load();
