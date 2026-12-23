async function importPdfFile({
  file,
  pdfDir,
  docs,
  readPaper,
  folders,
  schedule,
  save,
  pump,
  read = false,
  local = false,
  profile = "default",
}) {
  const item = await readPaper(file, pdfDir, { profile });
  if (docs[item.id]) return docs[item.id].trash ? "已在回收站" : "重复";
  item.status = read ? 2 : 0;
  item.local = !!local;
  docs[item.id] = item;
  folders(item.category);
  if (!item.local) schedule(item);
  save(item);
  pump();
  return "成功";
}
module.exports = { importPdfFile };
