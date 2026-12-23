const fs = require("node:fs"),
  path = require("node:path"),
  { resolveCodexHome } = require("./runtime.cjs");
const { randomUUID, createHash } = require("node:crypto");
const { parse } = require("smol-toml");
const defaults = { provider: "codex", model: "gpt-6.2-sol", effort: "medium" };
const dsBase = "https://api.deepseek.com";
const modelId = (s) =>
  typeof s === "string" && /^[a-z0-9][a-z0-9_.:/@+-]{0,149}$/i.test(s);
function desktop(home = resolveCodexHome().home) {
  let models = [],
    conf = {};
  let cacheState = "missing",
    updatedAt = null;
  const file = path.join(home, "models_cache.json");
  try {
    const stat = fs.statSync(file);
    updatedAt = stat.mtime.toISOString();
    const cache = JSON.parse(fs.readFileSync(file, "utf8"));
    const fetched = Date.parse(cache.fetched_at);
    if (Number.isFinite(fetched)) updatedAt = new Date(fetched).toISOString();
    models = cache.models
      .filter((m) => m.visibility === "list" && modelId(m.slug))
      .map((m) => ({
        id: m.slug,
        name: m.display_name || m.slug,
        levels: (m.supported_reasoning_levels || [])
          .map((x) => x.effort)
          .filter((x) => /^[a-z]+$/.test(x)),
        vision: m.input_modalities?.includes("image") ?? true,
      }));
    cacheState = !models.length
      ? "empty"
      : Date.now() - Date.parse(updatedAt) > 86400000
        ? "stale"
        : "fresh";
  } catch (e) {
    cacheState = e.code === "ENOENT" ? "missing" : "invalid";
  }
  try {
    conf = parse(fs.readFileSync(path.join(home, "config.toml"), "utf8"));
    if (conf.profile) conf = { ...conf, ...conf.profiles?.[conf.profile] };
  } catch {}
  const isCached = models.length > 0;
  if (!isCached)
    models.push({
      id: defaults.model,
      name: "GPT-6.2-Sol",
      levels: ["low", "medium", "high"],
      vision: true,
    });
  const model = modelId(conf.model) ? conf.model : null,
    effort = conf.model_reasoning_effort || "medium";
  const entries = models
    .map((m) => [m.id, [...m.levels].sort()])
    .sort(([a], [b]) => a.localeCompare(b));
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([entries, model, effort]))
    .digest("hex")
    .slice(0, 16);
  return {
    models,
    isCached,
    model,
    effort,
    home,
    cacheState,
    updatedAt,
    fingerprint,
  };
}
function endpoint(provider, url) {
  if (provider === "dsh") return dsBase;
  if (provider !== "custom") throw Error("未知的 API 服务");
  let u;
  try {
    u = new URL(url);
  } catch {
    throw Error("请填写完整的 HTTPS Base URL");
  }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash)
    throw Error("仅支持不含密钥和查询参数的 HTTPS Base URL");
  return u.href.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
}
function requestError(status) {
  return Error(
    {
      400: "请求参数有误，请检查所选模型",
      401: "API Key 无效或已过期",
      402: "API 余额不足",
      403: "API 权限不足",
      404: "接口或模型不存在",
      429: "请求过于频繁或额度不足",
    }[status] || "API 连接未完成，请检查网络和服务设置",
  );
}
async function apiFetch(url, key, init) {
  let r;
  try {
    r = await fetch(url, {
      ...init,
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      redirect: "error",
    });
  } catch {
    throw requestError();
  }
  if (!r.ok) throw requestError(r.status);
  try {
    return await r.json();
  } catch {
    throw Error("API 返回了无法读取的数据");
  }
}
async function harness(key, model, system, prompt, signal) {
  const {
    DeepSeekAdapter,
    resolveAdapterOptions,
    PUBLIC_BASE_URL,
  } = require("@deepseek-ai/dsh-llm-deepseek");
  const options = resolveAdapterOptions({
    baseURL: PUBLIC_BASE_URL,
    models: [{ id: model }],
    maxTokens: 8192,
  });
  const client = new DeepSeekAdapter({
    options: () => options,
    resolveUserId: () => randomUUID(),
    resolveAuth: async () => ({ headers: { "x-api-key": key } }),
    prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
  });
  let text = "",
    finished = false;
  try {
    for await (const chunk of client.stream({
      provider: "deepseek",
      model,
      system,
      reasoningEffort: "off",
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
      signal,
    })) {
      if (chunk.type === "text-delta") text += chunk.text;
      if (chunk.type === "finish") {
        finished = true;
        if (chunk.reason.kind === "max-tokens")
          text += "\n\n（已达回复长度上限）";
      }
    }
  } catch (err) {
    throw requestError(err.failure?.status ?? err.status);
  }
  if (!finished || !text.trim()) throw Error("DSH 未返回完整的文字回答");
  return text.trim();
}
function create(root, storage, readDesktop = desktop) {
  const file = path.join(root, "Connections", "api.bin");
  let connections = {},
    locked = false;
  async function init() {
    if (!fs.existsSync(file)) return;
    try {
      const decrypted = await storage.decryptStringAsync(fs.readFileSync(file));
      connections = JSON.parse(decrypted.result);
    } catch {
      locked = true;
    }
  }
  async function commit(next) {
    if (locked) throw Error("当前 Windows 用户无法解密原配置，已保留原文件");
    if (!(await storage.isAsyncEncryptionAvailable()))
      throw Error("系统加密不可用，未保存密钥");
    const encrypted = await storage.encryptStringAsync(JSON.stringify(next));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + ".tmp", encrypted);
    fs.renameSync(file + ".tmp", file);
    connections = next;
  }
  function catalog() {
    const apis = {};
    for (const [provider, { base, models, revision }] of Object.entries(
      connections,
    ))
      apis[provider] = { base, models, revision };
    return { desktop: readDesktop(), apis, locked, defaults };
  }
  function credentials(a) {
    const base = endpoint(a.provider, a.base),
      prev = connections[a.provider];
    const key = a.key?.trim() || (prev?.base === base ? prev.key : "");
    if (!key || !/^[\x21-\x7e]{1,2048}$/.test(key))
      throw Error("请填写该服务的 API Key。更换地址时须重新输入");
    return { base, key };
  }
  async function discover(a) {
    const { base, key } = credentials(a);
    const r = await apiFetch(base + "/models", key, {
      signal: AbortSignal.timeout(15000),
    });
    const list = [
      ...new Set(
        (Array.isArray(r.data) ? r.data : []).map((m) => m.id).filter(modelId),
      ),
    ].slice(0, 200);
    if (!list.length) throw Error("没有获取到模型，请手动填写模型 ID");
    return list;
  }
  async function configure(a) {
    if (!["dsh", "custom"].includes(a.provider)) throw Error("未知服务");
    const next = { ...connections };
    if (a.remove) delete next[a.provider];
    else {
      const { base, key } = credentials(a);
      const models = [
        ...new Set(a.models.map((s) => s.trim()).filter(Boolean)),
      ];
      if (
        !models.length ||
        models.length > 200 ||
        !models.every(modelId) ||
        models.includes(key)
      )
        throw Error("请检查模型 ID，多个模型用逗号分开");
      next[a.provider] = { base, key, models, revision: randomUUID() };
    }
    await commit(next);
    return catalog();
  }
  function resolve(selection, hasImage = false) {
    const { provider, model, effort } = selection || defaults;
    if (provider === "codex") {
      const desk = readDesktop(),
        follow = model === "auto",
        id = follow ? desk.model : model;
      const row = desk.models.find((m) => m.id === id);
      if (!modelId(id) || (!row && desk.isCached))
        throw Error("Codex 模型当前不可用，请刷新列表后选择其他模型");
      const level = follow ? desk.effort : effort;
      if (
        !/^[a-z]+$/.test(level) ||
        (row?.levels.length && !row.levels.includes(level))
      )
        throw Error("请选择该模型支持的推理强度");
      if (hasImage && row && !row.vision)
        throw Error("当前模型不支持截图，请切换至支持图片的模型");
      return { provider, model: id, effort: level, label: row?.name || id };
    }
    const c = connections[provider];
    if (!c?.models?.includes(model)) throw Error("请配置 API 并重新选择模型");
    if (hasImage)
      throw Error("外部 API 目前只接收文字。请移除截图或切换至 Codex");
    return {
      provider,
      model,
      revision: c.revision,
      label:
        (provider === "dsh" ? "DSH" : new URL(c.base).hostname) + " · " + model,
    };
  }
  async function ask(route, system, prompt, abort) {
    const c = connections[route.provider];
    if (!c || c.revision !== route.revision || !c.models.includes(route.model))
      throw Error("API 配置已变化，请取消此任务并重新提问");
    const signal = AbortSignal.any([abort, AbortSignal.timeout(300000)]);
    if (route.provider === "dsh")
      return harness(c.key, route.model, system, prompt, signal);
    const r = await apiFetch(c.base + "/chat/completions", c.key, {
      method: "POST",
      signal,
      body: JSON.stringify({
        model: route.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: prompt },
        ],
        stream: false,
      }),
    });
    const text = r.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim())
      throw Error("API 未返回文字回答");
    return text.trim();
  }
  return { init, catalog, configure, discover, resolve, ask };
}
module.exports = { create, defaults, desktop };
