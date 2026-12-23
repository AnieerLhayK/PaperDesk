export function mountZotero({ $, call, esc, show, close, flash, refreshLibrary }) {
  let state = {
    status: null,
    preview: null,
    query: "",
    selected: new Set(),
    local: true,
    busy: false,
    summary: "",
  };

  function filteredItems() {
    const items = state.preview?.items || [];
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
    const items = filteredItems();
    const selectable = items.filter((x) => x.available);
    const chosenCount = [...state.selected].filter((id) =>
      (preview?.items || []).some((x) => x.selectionId === id && x.available),
    ).length;

    const statusLine = !status
      ? "正在探测 Zotero 数据目录…"
      : status.ok
        ? `已连接（schema v${esc(status.schemaVersion ?? "未知")} · ${status.pdfCount} 份 PDF${status.skippedHtmlCount ? ` · 跳过 ${status.skippedHtmlCount} 份网页快照` : ""}）`
        : esc(status.error || "未能读取 Zotero 数据库");

    const listHtml = !status?.ok
      ? `<div class="zoteroEmpty">${esc(status?.error || "请选择包含 zotero.sqlite 的 Zotero 数据目录")}</div>`
      : !items.length
        ? `<div class="zoteroEmpty">${preview?.items?.length ? "没有匹配筛选条件的论文" : "未在 Zotero 内置 storage 中找到可导入的 PDF 附件"}</div>`
        : items
            .map((item) => {
              const checked = state.selected.has(item.selectionId)
                ? " checked"
                : "";
              const disabled = !item.available || state.busy ? " disabled" : "";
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

    show(
      `<div class="zoteroModal">
        <div class="row zoteroHead">
          <h3>从 Zotero 导入</h3>
          <div class="space"></div>
          <button type="button" id="zoteroChoose" ${state.busy ? "disabled" : ""}>选择目录</button>
          <button type="button" id="zoteroRefresh" ${state.busy ? "disabled" : ""}>刷新</button>
          <button type="button" data-do="close">关闭</button>
        </div>
        <div class="zoteroDir">
          <div class="clip"><strong>数据目录：</strong>${esc(status?.dir || "")}</div>
          <small class="${status?.ok ? "" : "zoteroErr"}">${statusLine}</small>
        </div>
        ${
          status?.ok
            ? `<div class="row zoteroToolbar">
                <input id="zoteroSearch" placeholder="按标题、作者、集合或标签筛选…" value="${esc(state.query)}" autocomplete="off" />
                <button type="button" id="zoteroSelectNew" ${state.busy ? "disabled" : ""}>全选未导入</button>
                <button type="button" id="zoteroClear" ${state.busy ? "disabled" : ""}>清空选择</button>
              </div>`
            : ""
        }
        <div class="zoteroList">${listHtml}</div>
        ${state.summary ? `<div class="zoteroSummary">${esc(state.summary)}</div>` : ""}
        <div class="row zoteroFoot">
          <label class="row zoteroLocal">
            <input type="checkbox" id="zoteroLocalOnly"${state.local ? " checked" : ""}${state.busy ? " disabled" : ""} />
            <span>仅本地保存（暂不自动跑 AI 摘要与翻译）</span>
          </label>
          <div class="space"></div>
          <button type="button" class="primary" id="zoteroImportBtn" ${state.busy || !status?.ok || !chosenCount ? "disabled" : ""}>
            ${state.busy ? "正在导入…" : `导入所选（${chosenCount}）`}
          </button>
        </div>
      </div>`,
      "zotero",
    );

    const m = $("modal");
    const chooseBtn = m.querySelector("#zoteroChoose");
    if (chooseBtn) {
      chooseBtn.onclick = async () => {
        if (state.busy) return;
        const res = await call("zotero.chooseDir");
        if (!res?.canceled) await reload(true);
      };
    }
    const refreshBtn = m.querySelector("#zoteroRefresh");
    if (refreshBtn) {
      refreshBtn.onclick = () => {
        if (!state.busy) reload(false);
      };
    }
    const searchInput = m.querySelector("#zoteroSearch");
    if (searchInput) {
      searchInput.oninput = (e) => {
        state.query = e.target.value;
        render();
        const next = $("modal").querySelector("#zoteroSearch");
        if (next) {
          next.focus();
          next.setSelectionRange(next.value.length, next.value.length);
        }
      };
    }
    const selectNewBtn = m.querySelector("#zoteroSelectNew");
    if (selectNewBtn) {
      selectNewBtn.onclick = () => {
        for (const item of selectable) {
          if (item.importStatus === "new") state.selected.add(item.selectionId);
        }
        render();
      };
    }
    const clearBtn = m.querySelector("#zoteroClear");
    if (clearBtn) {
      clearBtn.onclick = () => {
        state.selected.clear();
        render();
      };
    }
    for (const box of m.querySelectorAll("input[data-zkey]")) {
      box.onchange = (e) => {
        const key = e.target.dataset.zkey;
        if (e.target.checked) state.selected.add(key);
        else state.selected.delete(key);
        render();
      };
    }
    const localBox = m.querySelector("#zoteroLocalOnly");
    if (localBox) {
      localBox.onchange = (e) => {
        state.local = !!e.target.checked;
      };
    }
    const importBtn = m.querySelector("#zoteroImportBtn");
    if (importBtn) {
      importBtn.onclick = async () => {
        if (state.busy || !chosenCount) return;
        state.busy = true;
        state.summary = "";
        render();
        try {
          const res = await call("zotero.import", {
            sourceId: state.preview?.sourceId,
            selections: [...state.selected],
            local: state.local,
            read: false,
          });
          state.selected.clear();
          state.summary = `导入完成：新增 ${res.imported} 篇，复用已有 PDF ${res.reused} 篇，跳过 ${res.skipped} 篇，失败 ${res.failed} 篇。`;
          await refreshLibrary();
          await reload(false, true);
          flash(state.summary);
        } catch (err) {
          flash(err?.message || "Zotero 导入失败");
        } finally {
          state.busy = false;
          render();
        }
      };
    }
  }

  async function reload(clearSummary = true, keepSummary = false) {
    if (clearSummary && !keepSummary) state.summary = "";
    state.status = await call("zotero.status");
    if (state.status?.ok) {
      state.preview = await call("zotero.preview");
    } else {
      state.preview = null;
      state.selected.clear();
    }
    render();
  }

  async function open() {
    state.query = "";
    state.selected.clear();
    state.summary = "";
    render();
    await reload(true);
  }

  return { open, close };
}
