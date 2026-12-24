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
async function readSource(file) {
  if (
    !path.isAbsolute(file) ||
    !file.toLowerCase().endsWith(".pdf") ||
    !(await fs.promises.lstat(file)).isFile()
  )
    throw Error("无效 PDF 路径");
  const real = await fs.promises.realpath(file);
  if (path.relative(file, real) !== "") throw Error("不支持链接路径");
  const data = await fs.promises.readFile(file);
  return { data, id: hash(data), file: real };
}
async function resolvePdf(p, dir) {
  const files = [
    ...(p.owned !== false ? [ownedPath(dir, p.id)] : []),
    ...(p.sources || []),
  ];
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
module.exports = { readSource, resolvePdf, ownedPath, publish, inside, hash };
