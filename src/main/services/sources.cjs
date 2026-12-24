const fs = require("node:fs"),
  path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function ownedPath(dir, id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error("无效文献");
  return path.join(dir, id + ".pdf");
}
function inside(dir, file) {
  const rel = path.relative(dir, file);
  return (
    !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep)
  );
}
async function checkedPath(file) {
  if (
    !path.isAbsolute(file) ||
    !file.toLowerCase().endsWith(".pdf") ||
    !(await fs.promises.lstat(file)).isFile()
  )
    throw Error("无效 PDF 路径");
  const real = await fs.promises.realpath(file);
  if (path.relative(file, real) !== "") throw Error("不支持链接路径");
  return real;
}
async function readSource(file) {
  const real = await checkedPath(file);
  const data = await fs.promises.readFile(real);
  return { data, id: hash(data), file: real };
}
function candidates(p, dir) {
  return [
    ...(p.owned !== false ? [ownedPath(dir, p.id)] : []),
    ...(p.sources || []),
  ];
}
async function hashFile(file) {
  const digest = createHash("sha256");
  for await (const chunk of fs.createReadStream(file, {
    highWaterMark: 256 * 1024,
  }))
    digest.update(chunk);
  return digest.digest("hex");
}
async function pdfContentId(file) {
  return hashFile(await checkedPath(file));
}
async function checkFiles(docs, dir) {
  const results = [],
    hashes = new Map();
  let total = 0,
    unavailable = 0;
  for (const p of Object.values(docs)) {
    if (p.trash) continue;
    total++;
    const issues = [],
      valid = [];
    for (const file of new Set(candidates(p, dir))) {
      try {
        const real = await checkedPath(file);
        if (!hashes.has(real)) hashes.set(real, await hashFile(real));
        if (hashes.get(real) === p.id) valid.push(real);
        else issues.push({ file, reason: "内容变化" });
      } catch (err) {
        issues.push({
          file,
          reason: err.code === "ENOENT" ? "文件缺失" : "路径不可用",
        });
      }
    }
    if (!valid.length) unavailable++;
    if (!valid.length || issues.length || valid.length > 1)
      results.push({ id: p.id, title: p.title, valid, issues });
  }
  return { total, unavailable, results };
}
async function resolvePdf(p, dir) {
  const files = candidates(p, dir);
  let changed = false;
  for (const file of files) {
    try {
      const src = await readSource(file);
      if (src.id === p.id) return src;
      changed = true;
    } catch {}
  }
  throw Error(
    changed ? "PDF 内容已变化，请重新导入并确认版本" : "PDF 待重新定位",
  );
}
async function publish(dir, src) {
  const file = ownedPath(dir, src.id);
  const tmp = file + "." + randomUUID() + ".partial";
  try {
    await fs.promises.writeFile(tmp, src.data, { flag: "wx", flush: true });
    await fs.promises.link(tmp, file);
    return file;
  } catch (e) {
    if (e.code !== "EEXIST" || (await readSource(file)).id !== src.id) throw e;
  } finally {
    await fs.promises.rm(tmp, { force: true });
  }
}
module.exports = {
  checkFiles,
  hashFile,
  pdfContentId,
  readSource,
  resolvePdf,
  ownedPath,
  publish,
  inside,
  hash,
};
