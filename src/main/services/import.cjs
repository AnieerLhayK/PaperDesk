const {publish,inside}=require("./sources.cjs");
let imports=Promise.resolve();
function importPdfWithResult(options){
 const next=imports.then(()=>runImport(options));
 imports=next.catch(()=>{});
 return next;
}
async function runImport({
  confirmVersion, askVersion, previousId,
  copy=false, rollback,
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
  const source=readPaper.source && await readPaper.source(file);
  if(source && inside(pdfDir,source.file))throw Error("请选择库外 PDF");
  const item = source && docs[source.id] || await readPaper(file, pdfDir, source?{profile,source}:{profile});
  const previous=source && (docs[previousId] || Object.values(docs)
    .filter(x=>x.sources?.some(f=>require("node:path").relative(f,source.file)===""))
    .sort((a,b)=>(b.versionNumber||1)-(a.versionNumber||1))[0]);
  if(previous && previous.id!==item.id && !previous.trash && !docs[item.id]){
    const token=previous.id+":"+item.id;
    if(confirmVersion!==token){
      if(!askVersion)return {status:"待确认版本",token};
      if(!(await askVersion(previous,item)))return {status:"已取消版本",paper:previous};
      if((await readPaper.source(file)).id!==item.id)throw Error("文件再次变化，请重试");
    }
    item.previousId=previous.id;
    item.versionGroup=previous.versionGroup||previous.id;
    item.versionNumber=1+Math.max(...Object.values(docs).filter(x=>(x.versionGroup||x.id)===item.versionGroup).map(x=>x.versionNumber||1));
  }
  if(source && docs[item.id]&&!item.trash&&!item.sources?.includes(source.file)){
   const sources=[...(item.sources||[]),source.file];
   save({...item,sources});
   item.sources=sources;
  }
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
  if(item.previousId){
    item.category=previous.category;
    item.tags=[...(previous.tags||[])];
    item.tagsManual=true;
    item.manual=true;
  }
  item.status = read ? 2 : 0;
  item.local = !!local;
  let created;
  if(source){
    item.sources=[source.file];
    item.owned=!!copy;
    if(copy)created=await publish(pdfDir,source);
  }
  try{
    folders(item.category);
    if (!item.local) schedule(item);
    save(item);
    docs[item.id] = item;
  }catch(err){
    rollback?.(item.id);
    if(created)await require("node:fs").promises.rm(created,{force:true});
    throw err;
  }
  pump();
  return { status: "成功", paper: item };
}

async function importPdfFile(options) {
  const { status } = await importPdfWithResult(options);
  return status;
}

module.exports = { importPdfFile, importPdfWithResult };
