async function importPdfWithResult({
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
  initialMeta = null,
}) {
  const item = await readPaper(file, pdfDir, { profile });
  if (docs[item.id]) {
    return {
      status: docs[item.id].trash ? "已在回收站" : "重复",
      paper: docs[item.id],
    };
  }
  if (initialMeta && typeof initialMeta === "object") {
    for (const key of ["title", "author", "year", "doi", "venue"]) {
      const value =
        typeof initialMeta[key] === "string" ? initialMeta[key].trim() : "";
      if (value) item[key] = value;
    }
    if (
      typeof initialMeta.category === "string" &&
      initialMeta.category.trim()
    ) {
      item.category = initialMeta.category.trim();
    }
  }
  item.status = read ? 2 : 0;
  item.local = !!local;
  docs[item.id] = item;
  folders(item.category);
  if (!item.local) schedule(item);
  save(item);
  pump();
  return { status: "成功", paper: item };
}

async function importPdfFile(options) {
  const { status } = await importPdfWithResult(options);
  return status;
}

module.exports = { importPdfFile, importPdfWithResult };
