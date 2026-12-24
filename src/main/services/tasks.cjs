function createTaskService({
  docs,
  prefs,
  jobs,
  ai,
  providers,
  cwd,
  save,
  syncReading,
  cat,
  folders,
  annotate,
}) {
  // Previous versions could persist request-local state during an interruption.
  for (const job of jobs) {
    delete job.cancelled;
    delete job.part;
  }
  let running = null,
    exiting = false;
  let external;
  function stopRequest() {
    external?.abort();
    ai.stop();
  }
  function add(p, type, extra = {}) {
    if (
      type !== "问答" &&
      jobs.some(
        (j) =>
          j.id === p.id &&
          j.type === type &&
          (type !== "整理笔记" || j.answerIndex === extra.answerIndex),
      )
    )
      return;
    if (!p.pages.some((t) => t.trim()) && !["问答", "整理笔记"].includes(type))
      return;
    jobs.push({
      id: p.id,
      type,
      key: require("crypto").randomUUID(),
      ...extra,
    });
  }
  function schedule(p) {
    if (!p.summary) add(p, "摘要");
    if (
      p.lang === "英文" &&
      prefs.auto &&
      p.pages.some((s, i) => s.trim() && !p.translations[i + 1])
    )
      add(p, "翻译");
  }
  let searchController, runningDone, resumeKey, runningRoute;
  const interactive = (job) => ["问答", "整理笔记"].includes(job.type);
  function routeKey(route) {
    return JSON.stringify([
      route.provider,
      route.model,
      route.effort,
      route.revision,
    ]);
  }
  function currentRoute() {
    try {
      return providers.resolve(prefs.chatSelection);
    } catch {
      return null;
    }
  }
  function preempt(force = false) {
    if (running && (force || !interactive(running))) {
      resumeKey = running.key;
      running.cancelled = true;
      stopRequest();
    }
    return runningDone;
  }
  function migrateQueue(route) {
    for (const j of jobs) {
      if (interactive(j) || !j.error) continue;
      if (
        j.failedRoute
          ? j.failedRoute !== routeKey(route)
          : route.provider !== "codex"
      ) {
        delete j.error;
        delete j.failedRoute;
      }
    }
  }
  function reportModelChange(previous, route) {
    migrateQueue(route);
    if (!previous || routeKey(previous) !== routeKey(route)) {
      searchController?.abort();
      preempt(true);
      for (const job of jobs.filter(interactive)) {
        try {
          job.route = providers.resolve(prefs.chatSelection, !!job.image);
          if ("errBeforeSwitch" in job) {
            job.error = job.errBeforeSwitch;
            delete job.errBeforeSwitch;
          }
          if (
            job.error &&
            job.failedRoute !== routeKey(job.route) &&
            /用量|余额|配置|登录|权限|API/.test(job.error)
          )
            delete job.error;
        } catch (e) {
          job.errBeforeSwitch = job.error;
          job.error = e.message;
          job.failedRoute = routeKey(route);
        }
      }
    }
    save();
    pump();
  }
  function askRoute(route, prompt, image, signal) {
    return route.provider === "codex"
      ? ai.ask(prompt, cwd, image, route, signal)
      : providers.ask(route, ai.system, prompt, signal);
  }
  function priority(j) {
    return j === running
      ? -1
      : interactive(j)
        ? 0
        : j.key === resumeKey
          ? 1
          : j.priorityPage || j.offset
            ? 2
            : 3;
  }
  function ordered() {
    return jobs.slice().sort((a, b) => priority(a) - priority(b));
  }
  function selectJob(route) {
    return ordered().find(
      (j) =>
        !j.error &&
        docs[j.id] &&
        !docs[j.id].trash &&
        (interactive(j)
          ? Boolean(j.route || route)
          : Boolean(!prefs.paused && prefs.consent && route)),
    );
  }
  async function pump() {
    if (running || searchController || exiting) return;
    const globalRoute = currentRoute();
    const j = selectJob(globalRoute);
    if (!j) return;
    const p = docs[j.id];
    running = j;
    const route = interactive(j) && j.route ? j.route : globalRoute;
    const controller = (external = new AbortController());
    let finish;
    runningDone = new Promise((resolve) => {
      finish = resolve;
    });
    runningRoute = route;
    let more = false;
    try {
      if (j.type === "翻译") {
        let i = j.offset ? j.page - 1 : j.priorityPage - 1;
        if (!p.pages[i]?.trim() || p.translations[i + 1])
          i = p.pages.findIndex((s, i) => s.trim() && !p.translations[i + 1]);
        if (i < 0) return;
        j.page = i + 1;
        const rest = p.pages[i].slice(j.offset || 0);
        let len =
          rest.length > 7200
            ? Math.max(5600, rest.lastIndexOf("\n", 7200))
            : rest.length;
        j.part = rest.slice(0, len);
      }
      save(p);
      const baseNotes = p.notes || "";
      const prompt =
        j.type === "整理笔记"
          ? "整理同一篇论文的读书笔记。使用 Markdown 二、三级标题和要点合并重复观点，保留原有笔记中的个人判断、独立观点、公式和页码引用。用 $...$ 或 $$...$$ 包裹 LaTeX。不添加新事实。只返回完整笔记 Markdown。\n" +
            JSON.stringify({
              title: p.title,
              notes: baseNotes,
              answer: p.chat[j.answerIndex],
            })
          : ai.request(j, p, prefs.cats);
      const answer = await askRoute(route, prompt, j.image, controller.signal);
      if (!jobs.includes(j) || exiting || j.cancelled) return;
      if (j.type === "摘要") {
        const data = JSON.parse(
          answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1),
        );
        if (typeof data.summary !== "string" || !data.summary)
          throw Error("未得到有效的摘要");
        p.summary = data.summary;
        if (!p.manual) {
          if (data.category) {
            p.category = cat(data.category);
            folders(p.category);
          }
          for (const key of [
            "title",
            "author",
            "year",
            "chinese",
            "venue",
            "doi",
          ])
            if (data[key]) p[key] = String(data[key]);
          if (!p.tagsManual && Array.isArray(data.tags))
            p.tags = data.tags.map(String).slice(0, 8);
        }
      } else if (j.type === "翻译") {
        j.offset = (j.offset || 0) + j.part.length;
        j.partial = (j.partial || "") + answer + "\n";
        if (j.offset >= p.pages[j.page - 1].length) {
          p.translations[j.page] = j.partial;
          if (j.priorityPage === j.page) delete j.priorityPage;
          j.offset = 0;
          j.partial = "";
        }
        more = p.pages.some((s, i) => s.trim() && !p.translations[i + 1]);
      } else if (j.type === "整理笔记") {
        if ((p.notes || "") !== baseNotes)
          throw Error("整理期间笔记有修改，已保留最新内容。请重试以合并。");
        const note = answer
          .replace(/^```(?:markdown|md)?\s*\n([\s\S]+)\n```\s*$/i, "$1")
          .trim();
        if (!note || note.endsWith("（已达回复长度上限）"))
          throw Error("模型没有返回完整笔记，已保留已有内容");
        annotate({ id: p.id, notes: note, expected: baseNotes });
      } else
        p.chat.push({
          q: j.q,
          quote: j.quote,
          page: j.page,
          a: answer,
          route: j.route,
        });
    } catch (e) {
      if (!exiting && jobs.includes(j) && !j.cancelled) {
        j.error = e.message.slice(0, 220);
        j.failedRoute = routeKey(route);
        if (
          !interactive(j) &&
          /用量上限|余额不足|API Key 无效|请先通过 ChatGPT 登录/.test(j.error)
        ) {
          for (const other of jobs)
            if (!interactive(other) && !other.error) {
              other.error = j.error;
              other.failedRoute = j.failedRoute;
            }
        }
      }
    } finally {
      external = undefined;
      if (!exiting) {
        if (!j.error && !more && !j.cancelled)
          jobs = jobs.filter((x) => x !== j);
        if (more && !j.offset && jobs.includes(j)) {
          jobs = jobs.filter((x) => x !== j);
          jobs.push(j);
        }
        if (!j.cancelled && resumeKey === j.key) resumeKey = undefined;
        runningRoute = null;
        delete j.cancelled;
        delete j.part;
        running = null;
        save(p);
        if (j.type !== "问答") syncReading(p, j.type);
        setTimeout(pump, 200);
      }
      finish();
    }
  }
  function priorityPage(a) {
    const p = docs[a.id];
    const j = jobs.find((x) => x.id === p.id && x.type === "翻译");
    if (
      j &&
      Number.isInteger(a.page) &&
      p.pages[a.page - 1]?.trim() &&
      !p.translations[a.page]
    ) {
      j.priorityPage = a.page;
      save(p);
      pump();
    }
    return;
  }
  function stopFind() {
    searchController?.abort();
    return;
  }
  async function findPaper(a) {
    const finder = require("./finder.cjs").prepare(docs, a.q);
    if (!a.ai || !finder.count)
      return {
        hits: finder.local,
        answer: finder.local.length
          ? "本地关键词匹配"
          : "没有找到关键词匹配的论文。",
      };
    const controller = new AbortController();
    searchController?.abort();
    searchController = controller;
    try {
      const route = providers.resolve(prefs.chatSelection);
      if (route.revision && a.confirmed !== route.revision)
        throw Error("请确认当前外部模型");
      const waiting = preempt();
      save();
      await waiting;
      controller.signal.throwIfAborted();
      const raw = await askRoute(route, finder.prompt, null, controller.signal);
      const result = finder.parse(raw);
      return {
        ...result,
        extra: finder.local
          .filter((x) => x.local || !result.hits.length)
          .filter((x) => !result.hits.some((y) => y.id === x.id)),
        count: finder.count,
      };
    } catch (e) {
      return {
        hits: finder.local,
        answer:
          "AI 暂未完成，以下是本地匹配结果。" +
          (e instanceof SyntaxError
            ? "请换个说法重试。"
            : e.message.slice(0, 130)),
      };
    } finally {
      if (searchController === controller) {
        searchController = null;
        if (!exiting) {
          save();
          pump();
        }
      }
    }
  }
  function start(a) {
    const p = docs[a.id];
    if (["问答", "整理笔记"].includes(a.type)) {
      if (a.image) {
        const images = Array.isArray(a.image) ? a.image : [a.image];
        if (
          !images.length ||
          images.length > 8 ||
          images.some(
            (x) =>
              typeof x !== "string" ||
              !x.startsWith("data:image/png;base64,iVBOR"),
          ) ||
          images.reduce((n, x) => n + x.length, 0) > 32000000
        )
          throw Error("最多 8 张 PNG，合计不超过约 24 MB");
      }
      const route = providers.resolve(
        a.selection || prefs.chatSelection,
        !!a.image,
      );
      if (route.provider !== "codex" && a.confirmed !== route.revision)
        throw Error("API 连接已变化，请重新确认");
      if (a.type === "整理笔记" && !p.chat[a.answerIndex])
        throw Error("未找到要整理的回答");
      add(p, a.type, {
        answerIndex: a.answerIndex,
        route,
        q: a.q,
        quote: a.quote || "",
        page: a.page,
        image: a.image,
      });
      preempt();
    } else if (["摘要", "翻译"].includes(a.type)) add(p, a.type);
    save(p);
    pump();
  }
  function task(a) {
    const j = jobs.find((j) => j.key === a.key);
    if (!j) return;
    if (a.remove) {
      jobs = jobs.filter((x) => x !== j);
      if (j === running) stopRequest();
    } else {
      delete j.error;
      if (!interactive(j)) prefs.paused = false;
    }
    save();
    pump();
  }

  function snapshot() {
    const selectedRoute = currentRoute();
    return {
      selectedRoute,
      searching: !!searchController,
      jobs: ordered().map(
        ({ key, id, type, error, page, q, route, priorityPage }) => ({
          priorityPage,
          trash: !!docs[id]?.trash,
          done: Object.keys(docs[id]?.translations || {}).length,
          total: docs[id]?.pages.filter((s) => s.trim()).length,
          route: running?.key === key ? runningRoute : route || selectedRoute,
          key,
          id,
          type,
          error,
          page,
          q,
          title: docs[id]?.title,
          active: running?.key === key,
        }),
      ),
    };
  }
  function shutdown() {
    exiting = true;
    searchController?.abort();
    stopRequest();
  }
  function paperEdited(p, metadataChanged) {
    if (metadataChanged) {
      if (p.lang !== "英文") {
        jobs = jobs.filter((j) => j.id !== p.id || j.type !== "翻译");
        if (running?.id === p.id && running.type === "翻译") ai.stop();
      }
    }
    if (p.trash && running?.id === p.id) {
      running.cancelled = true;
      stopRequest();
    }
  }
  const initialRoute = currentRoute();
  if (initialRoute) migrateQueue(initialRoute);
  return {
    get jobs() {
      return jobs.map(({ cancelled, part, ...stored }) => stored);
    },
    usesProvider: (provider) => running?.route?.provider === provider,
    snapshot,
    shutdown,
    paperEdited,
    schedule,
    rollbackImport(id) {
      jobs = jobs.filter((j) => j.id !== id);
    },
    pump,
    preempt,
    currentRoute,
    reportModelChange,
    priorityPage,
    stopFind,
    findPaper,
    start,
    task,
  };
}
module.exports = { createTaskService };
