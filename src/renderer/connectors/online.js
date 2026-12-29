export function mountOnlineImport({
  $,
  call,
  esc,
  show,
  close,
  flash,
  refreshLibrary,
  getCategories,
}) {
  let openGen = 0;
  const state = {
    input: "",
    resolving: false,
    importing: false,
    preview: null,
    category: "待分类",
    local: true,
    error: "",
    summary: "",
  };

  function active(gen) {
    return (
      gen === openGen &&
      $("modal").open &&
      !!$("modal").querySelector(".onlineModal")
    );
  }

  function statusBadge(preview) {
    if (preview.importStatus === "imported")
      return '<span class="zoteroBadge is-imported">已在文献库</span>';
    if (preview.importStatus === "trashed")
      return '<span class="zoteroBadge is-trashed">已在回收站</span>';
    if (!preview.pdfAvailable)
      return '<span class="zoteroBadge is-missing">无开放 PDF</span>';
    return `<span class="zoteroBadge is-new">可下载 · ${esc(preview.pdfSource || "开放获取")}</span>`;
  }

  function render() {
    const busy = state.resolving || state.importing;
    const cats = [...new Set(["待分类", ...(getCategories?.() || [])])];
    if (!cats.includes(state.category)) state.category = "待分类";

    const preview = state.preview;
    const canImport = Boolean(
      preview &&
        preview.token &&
        preview.pdfAvailable &&
        preview.importStatus !== "trashed" &&
        !busy,
    );

    const previewHtml = !preview
      ? `<div class="zoteroEmpty">输入 arXiv 编号/链接（如 <code>2501.01234</code> 或 <code>https://arxiv.org/abs/...</code>）或 DOI（如 <code>10.1145/...</code>），点击「解析预览」获取题录与开放 PDF。</div>`
      : `<div class="onlineCard">
          <div class="row zoteroTitleRow">
            <strong>${esc(preview.title)}</strong>
            ${statusBadge(preview)}
          </div>
          <small class="clip">${esc([preview.author, preview.year, preview.venue, preview.doi].filter(Boolean).join(" · "))}</small>
          ${preview.abstract ? `<p class="onlineAbstract">${esc(preview.abstract.slice(0, 420))}${preview.abstract.length > 420 ? "…" : ""}</p>` : ""}
          ${preview.unavailableReason ? `<div class="zoteroErr">${esc(preview.unavailableReason)}</div>` : ""}
          ${
            preview.pdfAvailable
              ? `<div class="row onlineOpts">
                  <label class="row">
                    <span>归档分类</span>
                    <select id="onlineCategory"${busy ? " disabled" : ""}>
                      ${cats.map((c) => `<option value="${esc(c)}"${c === state.category ? " selected" : ""}>${esc(c)}</option>`).join("")}
                    </select>
                  </label>
                </div>`
              : ""
          }
        </div>`;

    show(
      "online",
      "在线导入（arXiv / DOI）",
      `<div class="onlineModal">
        <div class="row onlineInputRow">
          <input id="onlineInput" placeholder="粘贴 arXiv ID、arXiv 链接或 DOI…" value="${esc(state.input)}" autocomplete="off"${busy ? " disabled" : ""} />
          <button type="button" id="onlineResolveBtn" class="primary"${busy ? " disabled" : ""}>
            ${state.resolving ? "正在解析…" : "解析预览"}
          </button>
        </div>
        ${state.error ? `<div class="zoteroErr">${esc(state.error)}</div>` : ""}
        ${previewHtml}
        ${state.summary ? `<div class="zoteroSummary">${esc(state.summary)}</div>` : ""}
        <div class="row zoteroFoot">
          <label class="row zoteroLocal">
            <input type="checkbox" id="onlineLocalOnly"${state.local ? " checked" : ""}${busy ? " disabled" : ""} />
            <span>仅本地保存（暂不自动跑 AI 摘要与翻译）</span>
          </label>
          <div class="space"></div>
          <button type="button" class="primary" id="onlineImportBtn"${canImport ? "" : " disabled"}>
            ${state.importing ? "正在下载入库…" : preview?.importStatus === "imported" ? "重新核对链接" : "下载并导入"}
          </button>
        </div>
      </div>`,
    );

    const m = $("modal");
    const inputEl = m.querySelector("#onlineInput");
    const resolveBtn = m.querySelector("#onlineResolveBtn");
    const catEl = m.querySelector("#onlineCategory");
    const localEl = m.querySelector("#onlineLocalOnly");
    const importBtn = m.querySelector("#onlineImportBtn");

    if (inputEl) {
      inputEl.oninput = (e) => {
        state.input = e.target.value;
      };
      inputEl.onkeydown = (e) => {
        if (e.key === "Enter" && !busy) {
          e.preventDefault();
          doResolve();
        }
      };
    }
    if (resolveBtn) {
      resolveBtn.onclick = () => {
        if (!busy) doResolve();
      };
    }
    if (catEl) {
      catEl.onchange = (e) => {
        state.category = e.target.value;
      };
    }
    if (localEl) {
      localEl.onchange = (e) => {
        state.local = !!e.target.checked;
      };
    }
    if (importBtn) {
      importBtn.onclick = () => {
        if (canImport) doImport();
      };
    }
  }

  async function doResolve() {
    const raw = state.input.trim();
    if (!raw) {
      state.error = "请输入 arXiv ID/链接 或 DOI";
      render();
      return;
    }
    const gen = ++openGen;
    state.resolving = true;
    state.error = "";
    state.summary = "";
    state.preview = null;
    render();
    try {
      const res = await call("online.resolve", { input: raw });
      if (!active(gen)) return;
      state.preview = res;
    } catch (err) {
      if (!active(gen)) return;
      state.error = err?.message || "解析失败，请检查网络或编号格式";
    } finally {
      if (active(gen)) {
        state.resolving = false;
        render();
      }
    }
  }

  async function doImport() {
    if (!state.preview?.token) return;
    const gen = ++openGen;
    state.importing = true;
    state.error = "";
    state.summary = "";
    render();
    try {
      const res = await call("online.import", {
        token: state.preview.token,
        category: state.category,
        local: state.local,
        read: false,
      });
      if (!active(gen)) return;
      state.preview = {
        ...state.preview,
        token: null,
        importStatus: res.status === "已在回收站" ? "trashed" : "imported",
      };
      state.summary =
        res.status === "成功"
          ? `已成功下载并导入：《${res.title}》`
          : res.status === "重复"
            ? `文献库中已存在相同 PDF，已关联来源：《${res.title}》`
            : `该论文已在回收站中：《${res.title}》`;
      await refreshLibrary();
      flash(state.summary);
    } catch (err) {
      if (!active(gen)) return;
      state.error = err?.message || "下载或导入失败";
    } finally {
      if (active(gen)) {
        state.importing = false;
        render();
      }
    }
  }

  function open() {
    openGen++;
    state.input = "";
    state.resolving = false;
    state.importing = false;
    state.preview = null;
    state.error = "";
    state.summary = "";
    render();
    const inputEl = $("modal").querySelector("#onlineInput");
    if (inputEl) inputEl.focus();
  }

  return { open, close };
}
