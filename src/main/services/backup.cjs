const fs = require("node:fs"),
  path = require("node:path");
async function backupLibrary({ db, lib, pdfDir, backups }) {
  const dest = path.join(
    backups,
    new Date().toISOString().replace(/[:.]/g, "-"),
  );
  fs.mkdirSync(dest);
  db.backup(dest);
  await fs.promises.cp(pdfDir, path.join(dest, "originals"), {
    recursive: true,
  });
  if (fs.existsSync(path.join(lib, "reading")))
    await fs.promises.cp(
      path.join(lib, "reading"),
      path.join(dest, "reading"),
      { recursive: true },
    );
  return dest;
}
module.exports = { backupLibrary };
