const { randomUUID } = require("node:crypto");
function normalizeTags(tags) {
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string"))
    throw Error("标签格式无效");
  const seen = new Set();
  return tags
    .map((tag) => tag.trim())
    .filter((tag) => {
      const key = tag.normalize("NFKC").toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
function createLibrary({ docs, prefs, db, save, syncReading }) {
  const markText = (text) => text.normalize("NFKC").replace(/\s+/g, "");
  function sameMark(a, b) {
    if (a.page !== b.page || markText(a.text) !== markText(b.text))
      return false;
    if (!a.source || !b.source) return true;
    if (a.source !== b.source) return false;
    if (a.source === "translation")
      return a.start == null || b.start == null || a.start === b.start;
    return (
      a.rects.length === b.rects.length &&
      a.rects.every((rect, i) =>
        rect.every((value, k) => Math.abs(value - b.rects[i][k]) < 0.002),
      )
    );
  }
  function cleanMarks(marks = []) {
    const unique = [];
    for (const mark of marks) {
      if (
        typeof mark.text !== "string" ||
        !mark.text.trim() ||
        !Number.isInteger(mark.page)
      )
        continue;
      const index = unique.findIndex((existing) => sameMark(existing, mark));
      if (index < 0) unique.push({ ...mark, id: mark.id || randomUUID() });
      else if (mark.source && !unique[index].source)
        unique[index] = { ...mark, id: unique[index].id };
    }
    return unique;
  }
  function changeMark(p, a) {
    if (!p || p.trash) throw Error("未找到论文");
    let marks = p.marks || [];
    if (a.remove) marks = marks.filter((mark) => mark.id !== a.remove);
    else {
      const { page, text, source, rects, start, end } = a.mark;
      if (
        !Number.isInteger(page) ||
        page < 1 ||
        page > p.total ||
        typeof text !== "string" ||
        !text.trim() ||
        text.length > 7000 ||
        !["original", "translation"].includes(source)
      )
        throw Error("没有有效的选中文字");
      if (
        source === "original" &&
        (!Array.isArray(rects) ||
          !rects.length ||
          rects.length > 600 ||
          rects.some(
            (r) =>
              !Array.isArray(r) ||
              r.length !== 4 ||
              r.some((v) => !Number.isFinite(v) || v < 0 || v > 1) ||
              r[2] <= 0 ||
              r[3] <= 0,
          ))
      )
        throw Error("未能定位原文选区");
      marks = cleanMarks([
        ...marks,
        {
          page,
          text,
          source,
          ...(source === "original" ? { rects } : { start, end }),
        },
      ]);
    }
    db.set(p.id, { ...p, marks });
    p.marks = marks;
    syncReading(p, "标注");
    return marks;
  }
  function annotate(a) {
    const p = docs[a.id];
    if (!p) throw Error("未找到论文");
    const revision = { ...p };
    if ("expected" in a && (p.notes || "") !== a.expected)
      throw Error("笔记已更新，请重新打开后再编辑");
    if (typeof a.notes === "string") revision.notes = a.notes;
    save(revision);
    Object.assign(p, revision);
    return syncReading(p, "标注");
  }
  function folders(name, cats = prefs.cats) {
    let parts = name.split("/");
    while (parts.length) {
      let k = parts.join("/");
      if (!cats.includes(k)) cats.push(k);
      parts.pop();
    }
  }
  function cat(v) {
    return (
      String(v || "")
        .split(/[\\/]/)
        .map((a) => a.trim().slice(0, 55))
        .filter(Boolean)
        .slice(0, 7)
        .join("/") || "待分类"
    );
  }
  function list(q = "") {
    const needle = q.toLowerCase();
    const matches = (text) =>
      text != null && String(text).toLowerCase().includes(needle);
    return Object.values(docs)
      .filter(
        (p) =>
          !q ||
          [
            p.title,
            p.chinese,
            p.category,
            p.zoteroTags?.join(" "),
            p.zoteroCollections?.join(" "),
            p.tags.join(" "),
            p.author,
            p.year,
            p.venue,
            p.doi,
            p.summary,
            p.notes,
          ].some(matches) ||
          p.pages.some(matches) ||
          Object.values(p.translations).some(matches),
      )
      .map(
        ({
          sources,
          pages,
          translations,
          chat,
          marks,
          outline,
          notes,
          summary,
          excerpt,
          ...p
        }) => ({
          ...p,
          hasNotes: !!notes?.trim(),
          done: !!summary,
          translated: Object.keys(translations).length,
          scan: !pages.some((t) => t.trim()),
        }),
      );
  }
  function paperTags({ id, tags }) {
    const p = docs[id];
    if (!Object.hasOwn(docs, id) || !p || p.trash) throw Error("未找到论文");
    const next = normalizeTags(tags);
    save({ ...p, tags: next, tagsManual: true });
    p.tags = next;
    p.tagsManual = true;
    return next;
  }
  function edit(a, tasks) {
    const tags =
      a.title && Array.isArray(a.tags) ? normalizeTags(a.tags) : null;
    const p = docs[a.id];
    if (a.category) {
      p.category = cat(a.category);
      folders(p.category);
      p.manual = true;
    }
    if (a.title) {
      p.title = a.title.trim() || p.title;
      p.manual = true;
      p.author = a.author;
      p.year = a.year;
      p.doi = a.doi;
      p.venue = a.venue;
      if (tags && JSON.stringify(tags) !== JSON.stringify(p.tags)) {
        p.tags = tags;
        p.tagsManual = true;
      }
      p.lang = a.lang;
    }
    for (const k of ["star", "notes", "trash"]) if (k in a) p[k] = a[k];
    if (a.page) p.page = Math.min(Math.max(1, a.page), p.total);
    if (a.visit) {
      p.visited = Date.now();
      if (p.status === 0) p.status = 1;
    }
    if ([0, 1, 2].includes(a.status)) p.status = a.status;
    tasks.paperEdited(p, !!a.title);
    save(p);
    if (a.title || "notes" in a) syncReading(p);
    tasks.pump();
  }
  function folder(a) {
    const old = a.old,
      next = cat(a.name);

    const revisions = [];
    let cats = [...prefs.cats];
    if (!old) folders(next, cats);
    else {
      const maps = (x) => x === old || x.startsWith(old + "/");
      const to = (x) => (a.name ? next + x.slice(old.length) : "待分类");
      cats = cats.filter((x) => !maps(x)).concat(cats.filter(maps).map(to));
      for (const item of Object.values(docs)) {
        if (maps(item.category))
          revisions.push({
            ...item,
            category: to(item.category),
            manual: true,
          });
      }
      for (const k of [...cats]) folders(k, cats);
      cats = [...new Set(cats.concat("待分类"))];
    }
    // Publish changes only after the transaction commits. Running jobs hold paper references.
    save(revisions, { ...prefs, cats });
    prefs.cats = cats;
    for (const revision of revisions)
      Object.assign(docs[revision.id], revision);
  }
  function bib(rows = Object.values(docs)) {
    return rows
      .filter((x) => !x.trash)
      .map(
        (x) =>
          "@misc{paper" +
          x.id.slice(0, 10) +
          ",\n" +
          ["title", "author", "year", "doi", "venue"]
            .filter((k) => x[k])
            .map(
              (k) =>
                "  " +
                (k === "venue" ? "howpublished" : k) +
                " = {" +
                String(x[k]).replace(/[{}]/g, "") +
                "}",
            )
            .join(",\n") +
          "\n}",
      )
      .join("\n\n");
  }
  for (const paper of Object.values(docs)) {
    paper.marks ??= [];
    if (paper.marks.length) {
      const marks = cleanMarks(paper.marks);
      if (JSON.stringify(marks) !== JSON.stringify(paper.marks)) {
        paper.marks = marks;
        db.set(paper.id, paper);
      }
    }
    syncReading(paper);
  }

  return {
    list,
    paperTags,
    edit,
    folder,
    bib,
    changeMark,
    annotate,
    cat,
    folders,
  };
}
module.exports = { createLibrary };
