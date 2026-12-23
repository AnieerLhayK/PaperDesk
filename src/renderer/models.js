export function modelControls({ $, call, esc, show, close, flash, btn }) {
  const labels = {
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "极高",
    max: "最高",
    ultra: "超高",
    persistent: "持续",
    minimal: "最低",
    none: "无",
  };
  let catalog,
    selection,
    items = [],
    refreshIndex = 0;
  const title = (p) =>
    p === "dsh" ? "DeepSeek · DSH" : p === "custom" ? "兼容 API" : "Codex";
  const label = (route) =>
    route?.label
      ? route.label +
        (route.effort ? " · " + (labels[route.effort] || route.effort) : "")
      : "Codex";
  function picker() {
    const { desktop, apis } = catalog;
    items = [];
    const groups = new Map();
    function include(provider, model, name, levels = []) {
      const index = items.push({ provider, model, name, levels }) - 1;
      groups.set(
        provider,
        (groups.get(provider) || "") +
          '<option value="' +
          index +
          '">' +
          esc(name) +
          "</option>",
      );
    }
    for (const row of desktop.models)
      include("codex", row.id, row.name, row.levels);
    if (desktop.model) include("codex", "auto", "跟随 Codex 默认");
    for (const [provider, c] of Object.entries(apis))
      for (const id of c.models) include(provider, id, id);
    $("chatModel").innerHTML = Array.from(
      groups,
      ([provider, opts]) =>
        '<optgroup label="' + title(provider) + '">' + opts + "</optgroup>",
    ).join("");
    const index = items.findIndex(
      (i) => i.provider === selection.provider && i.model === selection.model,
    );
    if (index < 0) {
      $("chatModel").append(new Option("请选择模型", "", true, true));
      $("chatLevel").hidden = true;
      $("modelHint").textContent = "原模型不可用，请重新选择";
      return;
    }
    $("chatModel").value = String(index);
    levels(items[index], selection.effort);
  }
  function levels(item, preferred) {
    const el = $("chatLevel"),
      auto = item.model === "auto" && item.provider === "codex";
    el.hidden = !item.levels.length;
    el.replaceChildren(
      ...item.levels.map((v) => new Option(labels[v] || v, v)),
    );
    if (item.levels.includes(preferred)) el.value = preferred;
    else if (item.levels.includes("medium")) el.value = "medium";
    const note =
      item.provider === "codex"
        ? auto
          ? catalog.desktop.model +
            " · " +
            (labels[catalog.desktop.effort] || catalog.desktop.effort)
          : "全局模型 · ChatGPT 套餐" +
            (catalog.desktop.isCached ? "" : " · 未验证预设")
        : title(item.provider) +
          " · " +
          new URL(catalog.apis[item.provider].base).hostname +
          " · 全局模型，单独计费";
    $("modelHint").textContent = note;
    $("modelHint").title = note;
    $("modelHint").classList.toggle("warn", item.provider !== "codex");
  }
  let manualRefresh;
  function refresh(initial, notify = false) {
    if (manualRefresh) return manualRefresh;
    if (!notify) return reloadModels(initial, false);
    manualRefresh = reloadModels(initial, true).finally(() => {
      manualRefresh = null;
    });
    return manualRefresh;
  }
  async function reloadModels(initial, notify) {
    const n = ++refreshIndex;
    const data = await call("models", { refresh: !!notify });
    if (n !== refreshIndex) return;
    const previous = catalog?.desktop;
    catalog = data;
    selection = initial || data.selection || data.defaults;
    picker();
    if (notify) {
      const d = data.desktop;
      const message = !d.isCached
        ? "未找到 Codex 模型缓存，暂用未验证预设"
        : d.cacheState === "stale"
          ? "模型缓存已超过 24 小时，建议先在 Codex 中刷新"
          : previous?.isCached && previous.fingerprint === d.fingerprint
            ? "已重检登录状态，本地模型缓存未变化"
            : "已同步 " + d.models.length + " 个模型";
      flash([data.auth, message].filter(Boolean).join(" · "));
      return data.auth;
    }
  }
  function current() {
    if (!$("chatModel").value) throw Error("请先选择可用的问答模型");
    const item = items[+$("chatModel").value];
    return {
      provider: item.provider,
      model: item.model,
      effort: $("chatLevel").value || "medium",
    };
  }
  async function persist() {
    try {
      selection = current();
      await call("pickModel", selection);
    } catch (e) {
      flash(e.message);
    }
  }
  $("chatModel").onchange = () => {
    if ($("chatModel").value) {
      levels(items[+$("chatModel").value], "medium");
      persist();
    }
  };
  $("chatLevel").onchange = persist;
  function config(provider = "dsh") {
    const saved = catalog.apis[provider],
      ds = provider === "dsh";
    show(
      "api",
      "问答 API 设置",
      '<div id="apiConfig"><label>服务<select id="apiProvider"><option value="dsh">DeepSeek · DSH</option><option value="custom">OpenAI 兼容 API</option></select></label>' +
        (ds
          ? "<small>通过 DeepSeek Harness 官方模型适配器访问 api.deepseek.com，支持文字问答。</small>"
          : '<label>Base URL<input id="apiBase" class="line" placeholder="https://服务地址/v1" value="' +
            esc(saved?.base) +
            '"></label>') +
        '<label>API Key<input id="apiKey" class="line" type="password" autocomplete="new-password" spellcheck="false" placeholder="' +
        (saved ? "已加密保存，留空沿用原密钥" : "仅在此处输入密钥") +
        '"></label>' +
        '<label>模型 ID（逗号分隔）<textarea class="line" id="apiModels" rows="2" spellcheck="false">' +
        esc(
          (
            saved?.models || (ds ? ["deepseek-flash", "deepseek-v4-pro"] : [])
          ).join(", "),
        ) +
        "</textarea></label>" +
        '<div class="row">' +
        btn("discover", "获取模型列表", "refresh-cw", "border") +
        "<small>仅请求模型列表，不发送论文</small></div>" +
        '<small id="apiNotice" class="' +
        (catalog.locked ? "warn" : "") +
        '">' +
        (catalog.locked
          ? "当前账户无法解密，请使用原 Windows 账户。"
          : "密钥在本机加密保存，不随文献库备份。保存后请在论文助手中选择模型。外部问答按服务商计费，全局切换后，摘要和翻译也会使用所选服务。") +
        "</small>" +
        '<div class="actions row">' +
        (saved ? btn("removeApi", "移除连接", "", "warn") : "") +
        '<div class="space"></div>' +
        btn("close", "取消") +
        btn("saveApi", "保存连接", "check", "primary") +
        "</div></div>",
    );
    $("apiProvider").value = provider;
    $("apiProvider").onchange = (e) => config(e.target.value);
  }
  async function manage(op) {
    const panel = $("apiConfig"),
      notice = $("apiNotice"),
      provider = $("apiProvider").value;
    if (op === "removeApi" && !panel.dataset.removing) {
      panel.dataset.removing = "true";
      notice.textContent =
        "再次点击移除连接将删除此密钥，排队中的对应问答将无法继续。";
      notice.className = "warn";
      return;
    }
    const a = {
      provider,
      base: $("apiBase")?.value.trim(),
      key: $("apiKey").value,
      models: $("apiModels").value.split(/[,，\n]/),
      remove: op === "removeApi",
    };
    const fields = panel.querySelectorAll("input,textarea,button,select");
    fields.forEach((x) => (x.disabled = true));
    notice.textContent = "处理中…";
    try {
      if (op === "discover") {
        const ids = await call("discoverModels", a);
        if (!panel.isConnected) return;
        $("apiModels").value = ids.join(", ");
        notice.className = "green";
        notice.textContent =
          "连接成功，已获取 " + ids.length + " 个模型。点击保存连接后生效。";
      } else {
        const data = await call("configureApi", a);
        catalog = data;
        if (
          selection?.provider === provider &&
          !data.apis[provider]?.models.includes(selection.model)
        )
          await refresh();
        picker();
        if (panel.isConnected) {
          $("apiKey").value = "";
          close();
        }
        flash(a.remove ? "已移除连接" : "已保存，可从论文助手中选择模型");
      }
    } catch (e) {
      notice.className = "warn";
      notice.textContent = e.message.replace(/^.*Error: /, "");
    } finally {
      fields.forEach((x) => (x.disabled = false));
    }
  }
  const approved = new Set();
  function permission(item) {
    const c = catalog.apis[item.provider];
    if (!c) return null;
    return {
      base: c.base,
      revision: c.revision,
      needed: !approved.has(c.revision),
      approve: () => approved.add(c.revision),
    };
  }
  return { refresh, current, label, config, manage, permission };
}
