const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
function createZoteroDb(baseDir) {
  const db = new DatabaseSync(path.join(baseDir, "zotero.sqlite"));
  db.exec(`
    CREATE TABLE version(schema TEXT PRIMARY KEY, version INT NOT NULL);
    CREATE TABLE items(itemID INTEGER PRIMARY KEY, itemTypeID INT, libraryID INT NOT NULL, key TEXT NOT NULL, version INT NOT NULL DEFAULT 1);
    CREATE TABLE itemAttachments(itemID INTEGER PRIMARY KEY, parentItemID INT, linkMode INT, contentType TEXT, path TEXT);
    CREATE TABLE fields(fieldID INTEGER PRIMARY KEY, fieldName TEXT NOT NULL);
    CREATE TABLE itemDataValues(valueID INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE itemData(itemID INT NOT NULL, fieldID INT NOT NULL, valueID INT NOT NULL);
    CREATE TABLE creators(creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT, fieldMode INT DEFAULT 0);
    CREATE TABLE itemCreators(itemID INT NOT NULL, creatorID INT NOT NULL, orderIndex INT NOT NULL DEFAULT 0);
    CREATE TABLE collections(collectionID INTEGER PRIMARY KEY, collectionName TEXT NOT NULL, parentCollectionID INT, libraryID INT NOT NULL, key TEXT NOT NULL);
    CREATE TABLE collectionItems(collectionID INT NOT NULL, itemID INT NOT NULL);
    CREATE TABLE tags(tagID INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE itemTags(itemID INT NOT NULL, tagID INT NOT NULL);
    CREATE TABLE deletedItems(itemID INTEGER PRIMARY KEY);
    INSERT INTO version VALUES ('userdata', 131);
    INSERT INTO fields VALUES (1, 'title'), (2, 'date'), (3, 'DOI'), (4, 'publicationTitle');
  `);

  let nextVal = 1;
  const setField = (itemId, fieldId, value) => {
    const vid = nextVal++;
    db.prepare("INSERT INTO itemDataValues VALUES (?, ?)").run(vid, value);
    db.prepare("INSERT INTO itemData VALUES (?, ?, ?)").run(
      itemId,
      fieldId,
      vid,
    );
  };
  return { db, setField };
}
module.exports = { createZoteroDb };
