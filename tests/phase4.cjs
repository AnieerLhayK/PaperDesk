const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {PDFDocument}=require("pdf-lib");
const {openDatabase}=require("../src/main/storage/database.cjs");
const {importPdfWithResult}=require("../src/main/services/import.cjs");
const {resolvePdf}=require("../src/main/services/sources.cjs");
const papers=require("../src/main/services/papers.cjs");
async function fixture(t){
 const root=fs.mkdtempSync(path.join(__dirname,"version-")),lib=path.join(root,"Library"),pdfDir=path.join(lib,"originals"),file=path.join(root,"one.pdf");
 fs.mkdirSync(pdfDir,{recursive:true});
 const db=openDatabase(lib),docs={};
 t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true})});
 async function pdf(name){
 const pdf=await PDFDocument.create();pdf.addPage().drawText(name);pdf.setTitle(name);
 fs.writeFileSync(file,await pdf.save());
 }
 await pdf("Original");
 const save=p=>db.save([p],[],{cats:[]});
 const add=(opts={})=>importPdfWithResult({file,pdfDir,docs,readPaper:papers.read,folders(){},save,pump(){},local:true,...opts});
 return {root,lib,pdfDir,db,docs,file,pdf,save,add};
}
test("reference survives restart and falls back to a matching explicitly imported file",async t=>{
 const {db,add,pdfDir,file}=await fixture(t);
 const {paper}=await add();
 const alt=file+".pdf";fs.copyFileSync(file,alt);
 assert.equal((await add({file:alt})).status,"重复");
 fs.unlinkSync(file);
 assert.deepEqual(fs.readdirSync(pdfDir),[]);
 assert.equal((await resolvePdf(db.load().docs[paper.id],pdfDir)).file,alt);
});
test("replacement requires confirmation and never transfers old notes",async t=>{
 const {db,add,pdf,save}=await fixture(t);
 const {paper}=await add();
 paper.category="A";paper.tags=["manual"];paper.notes="keep";save(paper);
 await pdf("Second");
 const prompt=await add();
 assert.equal(prompt.status,"待确认版本");
 assert.equal(Object.keys(db.load().docs).length,1);
 const next=(await add({confirmVersion:prompt.token})).paper;
 assert.equal(next.previousId,paper.id);
 assert.equal(next.category,"A");
 assert.deepEqual(next.tags,["manual"]);
 assert.notEqual(next.notes,"keep");
 assert.equal(db.load().docs[paper.id].notes,"keep");
});

test("Zotero sync only changes untouched fields and respects nested exclusions",()=>{
 const {mergeFields,covered}=require("../src/main/connectors/zotero/sync.cjs");
 const r=mergeFields({year:"2024",title:"mine",category:"manual"},{year:"2024",title:"old"},{year:"2026",title:"new"});
 assert.deepEqual(r.changes,{year:"2026"});
 assert.deepEqual(r.conflicts,["title"]);
 const rules={include:["1:A"],exclude:["1:B"]};
 assert.ok(covered({libraryId:"1",collections:[{ancestors:["A","C"]}]},rules));
 assert.ok(!covered({libraryId:"1",collections:[{ancestors:["A","B","D"]}]},rules));
});
