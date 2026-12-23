const fs = require("node:fs"),
  path = require("node:path");
async function backupLibrary({ db, lib, pdfDir, backups }) {
  const dest = path.join(
    backups,
    new Date().toISOString().replace(/[:.]/g, "-"),
  );
  const staging = fs.mkdtempSync(path.join(backups, ".partial-"));
  try {
    db.backup(staging);
    await fs.promises.cp(pdfDir, path.join(staging, "originals"), {
      recursive: true,
    });
    if (fs.existsSync(path.join(lib, "reading")))
      await fs.promises.cp(
        path.join(lib, "reading"),
        path.join(staging, "reading"),
        { recursive: true },
      );
    fs.renameSync(staging, dest);
    return dest;
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}
module.exports = { backupLibrary };
