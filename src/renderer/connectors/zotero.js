export function mountZotero({
  $,
  call,
  esc,
  show,
  close,
  flash,
  refreshLibrary,
}) {
  let openGen = 0;
  let pendingImport = null;
  const active = (gen) =>
    gen === openGen &&
    $("modal").open &&
    !!$("modal").querySelector(".zoteroModal");
  function invalidate() {
    openGen++;
  }
  const state = {
    error: "",
    importing: false,
    status: null,
    preview: null,
    sourceId: null,
    category: "",
    statusFilter: "",
    review: false,
    scroll: 0,
    query: "",
    selected: new Set(),
    copy: false,
    local: true,
    busy: false,
    summary: "",
  };

  function filteredItems() {
    const items = (state.preview?.items || []).filter((x) => {
      if (state.review) return state.selected.has(x.selectionId);
      return (
        (!state.statusFilter || x.importStatus === state.statusFilter) &&
        (!state.category ||
          x.collections?.some((c) =>
            c.ancestors?.some((k) => x.libraryId + ":" + k === state.category),
          ))
      );
    });
    if (state.review) return items;
    const q = state.query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) =>
      [
        item.title,
        item.author,
        item.year,
        item.doi,
        item.venue,
        item.primaryCategory,
        ...(item.collections || []).map((c) => c.path),
        ...(item.tags || []),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }

  function badgeText(status) {
    if (status === "imported") return "已导入";
    if (status === "trashed") return "回收站";
    if (status === "missing") return "文件缺失";
    return "未导入";
  }

  function render() {
    const status = state.status;
    const preview = state.preview;
    const chosen = () =>
      (preview?.items || [])
        .filter((x) => x.available && state.selected.has(x.selectionId))
        .map((x) => x.selectionId);
    const chosenCount = chosen().length;
    const tree = (preview?.tree || [])
      .slice()
      .sort((x, y) => x.path.localeCompare(y.path));
    const changes = preview?.report?.changes || [];
    const rules = preview?.rules || { include: [], exclude: [] };
    const key = (x) => x.libraryId + ":" + x.key;
    const statusLine = !status
      ? "正在探测 Zotero 数据目录…"
      : status.ok
        ? `已连接（schema v${esc(status.schemaVersion ?? "未知")} · ${esc(status.pdfCount)} 份 PDF${status.skippedHtmlCount ? ` · 跳过 ${esc(status.skippedHtmlCount)} 份网页快照` : ""}）`
        : esc(status.error || "未能读取 Zotero 数据库");

    function rows(items) {
      return !status
        ? '<div class="zoteroEmpty">正在读取附件…</div>'
        : !status.ok
          ? `<div class="zoteroEmpty" role="alert">${esc(status?.error || "请选择包含 zotero.sqlite 的 Zotero 数据目录")}</div>`
          : !items.length
            ? `<div class="zoteroEmpty">${preview?.items?.length ? "没有匹配筛选条件的论文" : "未在 Zotero 内置 storage 中找到可导入的 PDF 附件"}</div>`
            : items
                .map((item) => {
                  const checked = state.selected.has(item.selectionId)
                    ? " checked"
                    : "";
                  const disabled =
                    !item.available || state.busy ? " disabled" : "";
                  const meta = [item.author, item.year, item.venue]
                    .filter(Boolean)
                    .join(" · ");
                  const cols = (item.collections || [])
                    .map((c) => `<span class="zoteroTag">${esc(c.path)}</span>`)
                    .join("");
                  const tags = (item.tags || [])
                    .slice(0, 6)
                    .map((t) => `<span class="zoteroTag">#${esc(t)}</span>`)
                    .join("");
                  const reason = !item.available
                    ? `<div class="zoteroErr">${esc(item.unavailableReason || "本地 PDF 缺失")}</div>`
                    : "";
                  return `<label class="zoteroItem ${item.available ? "" : "is-missing"}">
                <input type="checkbox" data-zkey="${esc(item.selectionId)}"${checked}${disabled} />
                <div class="zoteroMeta">
                  <div class="row zoteroTitleRow">
                    <strong class="clip">${esc(item.title)}</strong>
                    <span class="zoteroBadge is-${esc(item.importStatus)}">${badgeText(item.importStatus)}</span>
                  </div>
                  ${meta ? `<small class="clip">${esc(meta)}</small>` : ""}
                  ${cols || tags ? `<div class="zoteroTags">${cols}${tags}</div>` : ""}
                  ${reason}
                </div>
              </label>`;
                })
                .join("");
    }
    show(
      "zotero",
      "从 Zotero 导入",
      `<div class="zoteroModal">
        <div class="row zoteroHead">
          <strong id="zCount"></strong>
          <div class="space"></div>
          <button id="zReview">查看已选</button>
          <button id="zManage">同步范围与变化（${changes.length}）</button>
          <button type="button" id="zoteroChoose" ${state.busy ? "disabled" : ""}>选择目录</button>
          <button type="button" id="zoteroRefresh" ${state.busy ? "disabled" : ""}>刷新</button>
        </div>
        <div class="zoteroDir">
          <div class="clip"><strong>数据目录：</strong>${esc(status?.dir || "")}</div>
          <small class="${status?.ok ? "" : "zoteroErr"}">${statusLine}</small>
        </div>
        ${
          status?.ok
            ? `<div class="row zoteroToolbar">
                <input id="zoteroSearch" placeholder="按标题、作者、集合或标签筛选…" value="${esc(state.query)}" autocomplete="off" />
                <select id="zStatus"><option value="">所有状态</option><option value="new">未导入</option><option value="imported">已导入</option><option value="missing">缺失</option><option value="trashed">回收站</option></select>
                <button id="zAll">全选当前结果</button>
                <button type="button" id="zoteroSelectNew" ${state.busy ? "disabled" : ""}>全选未导入</button>
                <button type="button" id="zoteroClear" ${state.busy ? "disabled" : ""}>清空选择</button>
              </div>`
            : ""
        }
        <div class="zBody">
          <aside id="zTree"><button data-col="">全部分类</button>${tree.map((x) => '<button data-col="' + esc(key(x)) + '" title="' + esc(x.path) + '">' + esc(x.path) + "</button>").join("")}</aside>
          <div class="zoteroList"></div>
        </div>
        <section id="zSettings" hidden></section>
        ${state.summary ? `<div class="zoteroSummary">${esc(state.summary)}</div>` : ""}
        ${state.error ? `<div class="zoteroErr" role="alert">${esc(state.error)}</div>` : ""}
        <div class="row zoteroFoot">
          <label class="row zoteroLocal">
            <input type="checkbox" id="zoteroCopy"${state.copy ? " checked" : ""}/>复制到文献库（默认引用）</label><label>
            <input type="checkbox" id="zoteroLocalOnly"${state.local ? " checked" : ""}${state.busy ? " disabled" : ""} />
            <span>仅本地保存（暂不自动跑 AI 摘要与翻译）</span>
          </label>
          <div class="space"></div>
          <button type="button" class="primary" id="zoteroImportBtn" ${state.busy || !status?.ok || !chosenCount ? "disabled" : ""}>
            ${state.importing ? "正在导入…" : `导入所选（${chosenCount}）`}
          </button>
        </div>
      </div>`,
    );

    const m = $("modal");
    const chooseBtn = m.querySelector("#zoteroChoose");
    if (chooseBtn) {
      chooseBtn.onclick = async () => {
        if (state.busy) return;
        await reload(true);
      };
    }
    const refreshBtn = m.querySelector("#zoteroRefresh");
    if (refreshBtn) {
      refreshBtn.onclick = () => {
        if (!state.busy) return reload(false, false, true);
      };
    }
    const el = (id) => m.querySelector("#" + id);
    const list = m.querySelector(".zoteroList");
    function count() {
      const ids = chosen(),
        visible = filteredItems().filter(
          (x) => x.available && state.selected.has(x.selectionId),
        ).length;
      el("zCount").textContent =
        "已选 " +
        ids.length +
        " · 可见 " +
        visible +
        " · 隐藏 " +
        (ids.length - visible);
      el("zoteroImportBtn").disabled = state.busy || !status?.ok || !ids.length;
      if (!state.importing)
        el("zoteroImportBtn").textContent = "导入所选（" + ids.length + "）";
    }
    function redraw() {
      list.innerHTML = rows(filteredItems());
      for (const b of m.querySelectorAll("[data-col]"))
        b.classList.toggle("active", b.dataset.col === state.category);
      el("zReview").textContent = state.review ? "返回筛选" : "查看已选";
      for (const id of ["zoteroSearch", "zStatus", "zAll", "zoteroSelectNew"])
        if (el(id)) el(id).disabled = state.busy || state.review;
      count();
    }
    redraw();
    list.onchange = (e) => {
      const k = e.target.dataset.zkey;
      if (!k || state.busy) return;
      if (e.target.checked) state.selected.add(k);
      else state.selected.delete(k);
      if (state.review) redraw();
      else count();
    };
    if (el("zoteroSearch")) {
      el("zoteroSearch").oninput = (e) => {
        state.query = e.target.value;
        redraw();
      };
      el("zStatus").value = state.statusFilter;
      el("zStatus").onchange = (e) => {
        state.statusFilter = e.target.value;
        redraw();
      };
      for (const id of ["zAll", "zoteroSelectNew"])
        el(id).onclick = () => {
          for (const x of filteredItems())
            if (x.available && (id === "zAll" || x.importStatus === "new"))
              state.selected.add(x.selectionId);
          redraw();
        };
      el("zoteroClear").onclick = () => {
        state.selected.clear();
        state.review = false;
        redraw();
      };
    }
    el("zTree").onclick = (e) => {
      if (e.target.dataset.col === undefined || state.busy) return;
      state.category = e.target.dataset.col;
      state.review = false;
      redraw();
      list.scrollTop = 0;
    };
    el("zReview").onclick = () => {
      if (!state.review) state.scroll = list.scrollTop;
      state.review = !state.review;
      redraw();
      list.scrollTop = state.review ? 0 : state.scroll;
    };
    const panel = el("zSettings");
    el("zManage").disabled = !preview || state.busy;
    el("zManage").onclick = () => {
      panel.hidden = !panel.hidden;
      for (const b of m.querySelectorAll(".zBody,.zoteroToolbar,.zoteroFoot"))
        b.hidden = !panel.hidden;
      el("zManage").textContent = panel.hidden ? "同步范围与变化" : "返回导入";
      if (panel.hidden) return;
      panel.innerHTML =
        "<h3>同步变化</h3>" +
        (changes
          .map(
            (x, j) =>
              "<p>" +
              esc(x.status + " · " + x.title) +
              (x.field
                ? " · " +
                  esc(x.field + "：" + (x.local || "空") + " → " + x.value) +
                  ' <button data-keep="' +
                  j +
                  '">保留本地</button><button data-accept="' +
                  j +
                  '">采用 Zotero</button>'
                : "") +
              "</p>",
          )
          .join("") || "没有待处理变化") +
        "<h3>自动引用新增 PDF</h3><p>包含下级分类，排除分支优先。仅本地收录，不运行 AI。</p>" +
        tree
          .map(
            (x, j) =>
              '<label class="row"><select data-rule="' +
              j +
              '"><option value="">继承上级</option><option value="include" ' +
              (rules.include.includes(key(x)) ? "selected" : "") +
              '>自动收录</option><option value="exclude" ' +
              (rules.exclude.includes(key(x)) ? "selected" : "") +
              ">排除</option></select> " +
              esc(x.path) +
              "</label>",
          )
          .join("") +
        '<p id="zPreview"></p><button id="zFuture">只同步今后新增</button><button id="zHistory" class="primary">补导已有并同步</button>';
      function scope() {
        const next = { include: [], exclude: [] };
        for (const select of panel.querySelectorAll("[data-rule]"))
          if (select.value)
            next[select.value].push(key(tree[+select.dataset.rule]));
        const covered = (x, r) =>
          x.collections?.some(
            (c) =>
              c.ancestors.some((k) =>
                r.include.includes(x.libraryId + ":" + k),
              ) &&
              !c.ancestors.some((k) =>
                r.exclude.includes(x.libraryId + ":" + k),
              ),
          );
        const added = preview.items.filter(
          (x) => x.available && covered(x, next) && !covered(x, rules),
        );
        const pending = added.filter((x) => x.importStatus === "new").length;
        el("zPreview").textContent =
          "新增范围 · 可用 " +
          added.length +
          " · 已收录 " +
          (added.length - pending) +
          " · 待导入 " +
          pending;
        return next;
      }
      panel.onchange = scope;
      scope();
      panel.onclick = async (e) => {
        const b = e.target.closest("button");
        if (!b || state.busy) return;
        const x = changes[b.dataset.keep ?? b.dataset.accept];
        const args = x
          ? { resolve: { ...x, useSource: b.dataset.accept !== undefined } }
          : { rules: scope(), history: b.id === "zHistory" };
        const gen = openGen;
        state.busy = true;
        try {
          await call("zotero.sync", { sourceId: preview.sourceId, ...args });
          if (active(gen)) await reload();
        } catch (err) {
          if (active(gen)) {
            state.error = err.message;
            state.busy = false;
            render();
          }
        }
      };
    };
    const copyBox = m.querySelector("#zoteroCopy");
    if (copyBox) copyBox.onchange = () => (state.copy = copyBox.checked);
    const localBox = m.querySelector("#zoteroLocalOnly");
    if (localBox) {
      localBox.onchange = (e) => {
        state.local = !!e.target.checked;
      };
    }
    const importBtn = m.querySelector("#zoteroImportBtn");
    if (importBtn) {
      importBtn.onclick = async () => {
        const selections = chosen();
        if (state.busy || !selections.length) return;
        const gen = ++openGen;
        state.importing = true;
        state.busy = true;
        state.error = state.summary = "";
        render();
        try {
          const request = call("zotero.import", {
            sourceId: preview.sourceId,
            selections,
            ...(state.copy ? { copy: true } : {}),
            local: state.local,
            read: false,
          });
          pendingImport = request.finally(() => {
            pendingImport = null;
          });
          const res = await pendingImport;
          if (!active(gen)) return;
          const failed = res.results.filter((x) => x.status === "failed");
          state.selected = new Set(failed.map((x) => x.selectionId));
          state.summary =
            "导入完成：新增 " +
            res.imported +
            " 篇，复用已有 PDF " +
            res.reused +
            " 篇，跳过 " +
            res.skipped +
            " 篇，失败 " +
            res.failed +
            " 篇。";
          state.error = failed.map((x) => x.error || "导入失败").join("；");
          flash(state.summary);
          try {
            await refreshLibrary();
          } catch (error) {
            if (active(gen))
              state.error = [state.error, error.message || "文献库刷新失败"]
                .filter(Boolean)
                .join("；");
          }
          if (!active(gen)) return;
          state.importing = false;
          await reload(false, true);
        } catch (err) {
          if (active(gen)) state.error = err.message || "Zotero 导入失败";
        } finally {
          if (active(gen)) {
            state.importing = false;
            state.busy = false;
            render();
          }
        }
      };
    }
  }

  async function reload(choose = false, keepSummary = false, refresh = false) {
    const gen = ++openGen;
    state.busy = true;
    if (!keepSummary) state.error = state.summary = "";
    render();
    try {
      if (pendingImport) {
        await pendingImport.catch(() => {});
        if (!active(gen)) return;
      }
      if (choose) {
        const result = await call("zotero.chooseDir");
        if (!active(gen) || result.canceled) return;
        state.selected.clear();
        state.sourceId = null;
        state.preview = null;
      }
      const status = await call("zotero.status");
      if (!active(gen)) return;
      state.status = status;
      const preview = status.ok
        ? await call("zotero.preview", { refresh })
        : null;
      if (!active(gen)) return;
      if (preview) {
        if (preview.sourceId !== state.sourceId) {
          state.selected.clear();
          state.category = state.statusFilter = "";
          state.review = false;
        }
        state.sourceId = preview.sourceId;
      }
      state.preview = preview;
    } catch (err) {
      if (!active(gen)) return;
      state.preview = null;
      state.status = {
        ok: false,
        dir: state.status?.dir,
        error: err.message || "Zotero 读取失败",
      };
    } finally {
      if (active(gen)) {
        state.busy = false;
        render();
      }
    }
  }

  function open() {
    state.query = "";
    state.status = state.preview = state.sourceId = null;
    state.selected.clear();
    state.importing = false;
    state.copy = false;
    state.local = true;
    return reload();
  }
  return { open, close, invalidate };
}
