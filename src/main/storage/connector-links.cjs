function createConnectorLinks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS connector_links (
      connector TEXT NOT NULL,
      source_id TEXT NOT NULL,
      library_id TEXT NOT NULL,
      attachment_key TEXT NOT NULL,
      item_key TEXT,
      paper_id TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      imported_at INTEGER NOT NULL,
      PRIMARY KEY (connector, source_id, library_id, attachment_key)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS connector_links_paper ON connector_links(paper_id);
  `);

  function hydrate(row) {
    if (!row) return null;
    let metadata = {};
    try {
      metadata = JSON.parse(row.metadata_json || "{}");
    } catch {}
    return {
      connector: row.connector,
      sourceId: row.source_id,
      libraryId: row.library_id,
      attachmentKey: row.attachment_key,
      itemKey: row.item_key ?? null,
      paperId: row.paper_id,
      metadata,
      importedAt: row.imported_at,
    };
  }

  function upsertLink({
    connector,
    sourceId,
    libraryId,
    attachmentKey,
    itemKey = null,
    paperId,
    metadata = {},
    importedAt = Date.now(),
  }) {
    db.prepare(
      `INSERT OR REPLACE INTO connector_links
        (connector, source_id, library_id, attachment_key, item_key, paper_id, metadata_json, imported_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      String(connector),
      String(sourceId),
      String(libraryId),
      String(attachmentKey),
      itemKey == null ? null : String(itemKey),
      String(paperId),
      JSON.stringify(metadata || {}),
      Number(importedAt),
    );
  }

  function getLink({ connector, sourceId, libraryId, attachmentKey }) {
    const row = db
      .prepare(
        `SELECT * FROM connector_links
         WHERE connector = ? AND source_id = ? AND library_id = ? AND attachment_key = ?`,
      )
      .get(
        String(connector),
        String(sourceId),
        String(libraryId),
        String(attachmentKey),
      );
    return hydrate(row);
  }

  function listByConnector(connector, sourceId) {
    const rows = db
      .prepare(
        `SELECT * FROM connector_links
         WHERE connector = ? AND source_id = ?
         ORDER BY imported_at DESC`,
      )
      .all(String(connector), String(sourceId));
    return rows.map(hydrate);
  }

  function listByPaper(paperId) {
    const rows = db
      .prepare(
        `SELECT * FROM connector_links
         WHERE paper_id = ?
         ORDER BY imported_at DESC`,
      )
      .all(String(paperId));
    return rows.map(hydrate);
  }

  return { upsertLink, getLink, listByConnector, listByPaper };
}

module.exports = { createConnectorLinks };
