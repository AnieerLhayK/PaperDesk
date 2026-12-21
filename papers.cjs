const fs = require("fs"),
  path = require("path"),
  crypto = require("crypto");
const rules = [
  [
    "通信/通感一体化 ISAC",
    /\bISAC\b|integrated sensing|joint (?:radar|sensing)|通感一体化|感知与通信/i,
  ],
  [
    "通信/智能通信",
    /semantic communication|语义通信|智能通信|learning.{0,30}(?:wireless|communication|MIMO)|communication.{0,30}learning/i,
  ],
  ["通信/信道估计", /channel estimation|信道估计/i],
  ["通信/波束赋形", /beamform|波束赋形/i],
  ["通信/RIS", /reconfigurable intelligent surface|\bRIS\b|智能反射面/i],
  ["通信/MIMO", /MIMO|多输入多输出/i],
  ["深度学习/强化学习", /reinforcement learning|强化学习/i],
  ["深度学习/Transformer", /Transformer|self.attention/i],
  ["深度学习", /neural network|deep learning|神经网络|深度学习/i],
  ["数学与优化", /optimization|convex|优化问题|凸优化/i],
  ["通信", /wireless|communication|通信系统/i],
];
const base = [
  "通信",
  "通信/通感一体化 ISAC",
  "通信/智能通信",
  "深度学习",
  "数学与优化",
  "待分类",
];
function layout(items) {
  let lines = [],
    row = null;
  for (const t of items) {
    if (!t.str?.trim()) continue;
    const x = t.transform[4],
      y = t.transform[5],
      h = Math.abs(t.height) || 10;
    if (
      !row ||
      Math.abs(row.y - y) > h * 0.52 ||
      x - row.end > h * 3 ||
      x < row.x - h
    ) {
      row = { x, y, h, end: x, text: "" };
      lines.push(row);
    }
    if (row.text && x - row.end > h * 0.12) row.text += " ";
    row.text += t.str;
    row.end = x + t.width;
  }
  return lines;
}
async function read(file, dir) {
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const data = await fs.promises.readFile(file),
    id = crypto.createHash("sha256").update(data).digest("hex");
  const resources =
    path.join(__dirname, "node_modules", "pdfjs-dist") + path.sep;
  const doc = await pdf.getDocument({
    data: new Uint8Array(data),
    isEvalSupported: false,
    useSystemFonts: true,
    cMapUrl: resources + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: resources + "standard_fonts/",
  }).promise;
  try {
    let pages = [],
      first = [],
      outline = [];
    const info = (await doc.getMetadata().catch(() => ({}))).info || {};
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i),
        lines = layout((await page.getTextContent()).items);
      if (i === 1) first = lines.slice(0, 18);
      pages.push(
        lines
          .map((l) => l.text.trim())
          .join("\n")
          .replace(/([a-z])-\n([a-z])/g, "$1$2")
          .replace(/\0/g, ""),
      );
      page.cleanup();
    }
    for (const t of (await doc.getOutline().catch(() => null)) || []) {
      try {
        let d =
          typeof t.dest === "string"
            ? await doc.getDestination(t.dest)
            : t.dest;
        const n =
          typeof d[0] === "number" ? d[0] : await doc.getPageIndex(d[0]);
        outline.push({ page: n + 1, title: t.title });
      } catch {}
    }
    if (!outline.length) {
      for (const [i, s] of pages.entries()) {
        const titles = s
          .split("\n")
          .filter((l) =>
            /^(abstract|摘\s*要|references|参考文献|(?:[IVX]{1,6}\.|\d{1,2}(?:\.\d{1,2})*\.?|[一二三四五六七八九十]、)\s*[A-Z\u4e00-\u9fa5][^。!?！？]{1,68})$/i.test(
              l.trim(),
            ),
          );
        for (const title of titles.slice(0, 8))
          outline.push({ page: i + 1, title });
      }
    }
    const body = pages.join("\n").slice(0, 5000),
      cn = (body.match(/[\u3400-\u9fff]/g) || []).length;
    const en = (body.match(/[A-Za-z]/g) || []).length;
    const lang =
      cn + en < 12 ? "未知" : cn > en * 0.12 || cn >= 130 ? "中文" : "英文";
    const largest = Math.max(...first.map((l) => l.h));
    let title = info.Title?.trim();
    if (!title || /untitled|Microsoft Word|\.docx?$/i.test(title))
      title = first
        .filter((l) => l.h >= largest * 0.91)
        .slice(0, 3)
        .map((l) => l.text)
        .join(" ");
    if (!title || title.length < 5 || title.length > 280)
      title = path.basename(file, path.extname(file));
    const matched = rules
      .filter(([_, r]) => r.test(title + " " + body.slice(0, 1700)))
      .map(([k]) => k);
    const abstract = body.match(
      /(?:\babstract\b|摘\s*要)[\s:：—-]*([\s\S]{25,1800}?)(?:\n\s*(?:key\s*words|index terms|关\s*键\s*词|(?:I|1)[.、 ]|Introduction)|$)/i,
    )?.[1];
    const doi =
      body
        .match(/10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i)?.[0]
        ?.replace(/[.,;)]+$/, "") || "";
    let p = {
      id,
      title,
      venue: "",
      doi,
      author: info.Author || "",
      year: body.match(/\b(?:19[89]|20[012])\d\b/)?.[0] || "",
      lang,
      category: matched[0] || "待分类",
      tags: matched.map((x) => x.split("/").pop()).slice(0, 6),
      outline,
      summary: "",
      excerpt: (abstract || body.slice(0, 720)).replace(/\n/g, " "),
      added: Date.now(),
      page: 1,
      total: pages.length,
      status: 0,
      notes: "",
      chat: [],
      translations: {},
      marks: [],
      pages,
    };
    const target = path.join(dir, id + ".pdf");
    if (!fs.existsSync(target)) {
      const tmp = target + ".partial";
      await fs.promises.writeFile(tmp, data);
      await fs.promises.rename(tmp, target);
    }
    return p;
  } finally {
    await doc.destroy();
  }
}
module.exports = { read, base };
