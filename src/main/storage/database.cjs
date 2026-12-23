const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
function openDatabase(lib) {
  const db = new DatabaseSync(path.join(lib, "paperdesk.db"));
  db.exec(
    "PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT NOT NULL)",
  );
  function load() {
    const docs = Object.fromEntries(
      db
        .prepare("SELECT k,v FROM kv")
        .all()
        .map((r) => [r.k, JSON.parse(r.v)]),
    );
    const { prefs, jobs = [] } = docs;
    delete docs.prefs;
    delete docs.jobs;
    return { docs, prefs, jobs };
  }
  function set(k, v) {
    db.prepare("INSERT OR REPLACE INTO kv VALUES(?,?)").run(
      k,
      JSON.stringify(v),
    );
  }
  function save(p, jobs, prefs) {
    db.exec("BEGIN");
    try {
      if (p) set(p.id, p);
      set("jobs", jobs);
      set("prefs", prefs);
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
    checkpoint: () => db.exec("PRAGMA wal_checkpoint(PASSIVE)"),
    close: () => db.close(),
  };
}
module.exports = { openDatabase };
