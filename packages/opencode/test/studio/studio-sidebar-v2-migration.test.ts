import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"

test("v2 migration classifies live assets and board-only groups while preserving unknown and mixed history", async () => {
  const db = new Database(":memory:")
  try {
    db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, studio_mode TEXT);
      CREATE TABLE studio_history (id TEXT, session_id TEXT, directory TEXT);
      CREATE TABLE session_group (id TEXT PRIMARY KEY, namespace TEXT);
      CREATE TABLE session_group_mapping (session_id TEXT, group_id TEXT);
      INSERT INTO session VALUES ('board', '/first', 'board'), ('chat', '/first', NULL);
      INSERT INTO studio_history VALUES ('b', 'board', '/first'), ('c', 'chat', '/first'), ('deleted', 'gone', '/first'), ('other', 'board', '/other');
      INSERT INTO session_group VALUES ('board-group', 'studio'), ('mixed-group', 'studio'), ('empty', 'studio');
      INSERT INTO session_group_mapping VALUES ('board', 'board-group'), ('board', 'mixed-group'), ('chat', 'mixed-group');`)
    db.exec(
      await Bun.file(new URL("../../migration/20261207085926_studio_sidebar_v2/migration.sql", import.meta.url)).text(),
    )
    expect(db.query("SELECT id, source FROM studio_history ORDER BY id").all()).toEqual([
      { id: "b", source: "board" },
      { id: "c", source: "conversation" },
      { id: "deleted", source: null },
      { id: "other", source: null },
    ])
    expect(db.query("SELECT id, studio_mode FROM session_group ORDER BY id").all()).toEqual([
      { id: "board-group", studio_mode: "board" },
      { id: "empty", studio_mode: null },
      { id: "mixed-group", studio_mode: null },
    ])
    expect(db.query("SELECT count(*) AS count FROM session_group_mapping").get()).toEqual({ count: 3 })
  } finally {
    db.close()
  }
})
