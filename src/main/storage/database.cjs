const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
function openDatabase(lib) {
  const db = new DatabaseSync(path.join(lib, "paperdesk.db"));
  db.exec(
    "PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT NOT NULL)",
  );
  if (
    !db.prepare("SELECT 1 FROM sqlite_master WHERE name='paper_sources'").get()
  ) {
    if (db.prepare("SELECT 1 FROM kv LIMIT 1").get()) {
      const upgrade = require("node:fs").mkdtempSync(
        path.join(lib, "pre-sources-"),
      );
      backup(upgrade);
      const check = new DatabaseSync(path.join(upgrade, "paperdesk.db"), {
        readOnly: true,
      });
      try {
        if (check.prepare("PRAGMA quick_check").get().quick_check !== "ok")
          throw Error("升级快照校验失败");
      } finally {
        check.close();
      }
    }
    db.exec(
      "CREATE TABLE paper_sources(paper_id TEXT PRIMARY KEY, paths TEXT NOT NULL)",
    );
  }
  db.exec(
    "CREATE TABLE IF NOT EXISTS paper_versions(paper_id TEXT PRIMARY KEY,group_id TEXT NOT NULL,previous_id TEXT NOT NULL,number INTEGER NOT NULL)",
  );
  function load() {
    function* records() {
      for (const { k, v } of db.prepare("SELECT k,v FROM kv").iterate())
        yield [k, JSON.parse(v)];
    }
    const docs = Object.fromEntries(records());
    const { prefs, jobs = [] } = docs;
    delete docs.prefs;
    delete docs.jobs;
    for (const row of db.prepare("SELECT * FROM paper_sources").all()) {
      if (docs[row.paper_id])
        docs[row.paper_id].sources = JSON.parse(row.paths);
    }
    for (const row of db.prepare("SELECT * FROM paper_versions").all()) {
      if (docs[row.paper_id])
        Object.assign(docs[row.paper_id], {
          versionGroup: row.group_id,
          previousId: row.previous_id,
          versionNumber: row.number,
        });
    }
    for (const [id, p] of Object.entries(docs)) {
      if (!p?.pendingRecycle || !/^[a-f0-9]{64}$/.test(id)) continue;
      const file = path.join(lib, "originals", id + ".pdf");
      if (!require("node:fs").lstatSync(file, { throwIfNoEntry: false }))
        p.owned = false;
      delete p.pendingRecycle;
    }
    return { docs, prefs, jobs };
  }
  function set(k, v) {
    if (db.isTransaction) return writeValue(k, v);
    db.exec("BEGIN");
    try {
      writeValue(k, v);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function writeValue(k, v) {
    if (v?.previousId && k === v.id) {
      const { versionGroup, previousId, versionNumber, ...rest } = v;
      db.prepare("INSERT OR REPLACE INTO paper_versions VALUES(?,?,?,?)").run(
        k,
        versionGroup,
        previousId,
        versionNumber,
      );
      v = rest;
    }
    if (Array.isArray(v?.sources) && k === v.id) {
      const { sources, ...rest } = v;
      db.prepare("INSERT OR REPLACE INTO paper_sources VALUES(?,?)").run(
        k,
        JSON.stringify(sources),
      );
      v = rest;
    }
    db.prepare("INSERT OR REPLACE INTO kv VALUES(?,?)").run(
      k,
      JSON.stringify(v),
    );
  }
  function save(papers, jobs, prefs, extra) {
    db.exec("BEGIN");
    try {
      for (const paper of papers) writeValue(paper.id, paper);
      writeValue("jobs", jobs);
      writeValue("prefs", prefs);
      extra?.();
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function backup(dest) {
    db.exec(
      "VACUUM INTO '" +
        path.join(dest, "paperdesk.db").replaceAll("'", "''") +
        "'",
    );
  }
  return {
    load,
    set,
    save,
    backup,
    exec: (sql) => db.exec(sql),
    prepare: (sql) => db.prepare(sql),
    checkpoint: () => db.exec("PRAGMA wal_checkpoint(PASSIVE)"),
    close: () => db.close(),
  };
}
module.exports = { openDatabase };
