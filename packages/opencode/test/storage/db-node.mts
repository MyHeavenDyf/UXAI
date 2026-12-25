// Run with Node 24: node --test test/storage/db-node.mts. Bun doesn't implement node:sqlite.
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { init } from "../../src/storage/db.node.ts"

test("Node SQLite logs only sanitized prepare/exec failures when tracing is enabled", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "octo-sqlite-"))
  const file = path.join(dir, "tool-trace.jsonl")
  const previous = process.env.OCTO_DIAGNOSTICS_DIR
  t.after(() => {
    if (previous === undefined) delete process.env.OCTO_DIAGNOSTICS_DIR
    else process.env.OCTO_DIAGNOSTICS_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  })
  for (const enabled of [false, true]) {
    if (enabled) process.env.OCTO_DIAGNOSTICS_DIR = dir
    else delete process.env.OCTO_DIAGNOSTICS_DIR
    const db = init(":memory:").$client
    try {
      db.exec("CREATE TABLE PRIVATE_TABLE (id TEXT)")
      db.prepare("INSERT INTO PRIVATE_TABLE VALUES (?)").run("PRIVATE_VALUE")
      assert.throws(() => db.prepare('SELECT "data" FROM PRIVATE_TABLE'), {
        code: "ERR_SQLITE_ERROR", message: /no such column/,
      })
      assert.throws(() => db.exec("SELECT * FROM PRIVATE_MISSING"), {
        code: "ERR_SQLITE_ERROR", message: /no such table/,
      })
      assert.equal(db.prepare("SELECT id FROM PRIVATE_TABLE").get()?.id, "PRIVATE_VALUE")
    } finally {
      db.close()
    }
    assert.equal(existsSync(file), enabled)
  }
  const content = readFileSync(file, "utf8")
  assert.doesNotMatch(content, /SELECT|PRIVATE_|octo-sqlite-|Users|node_modules/)
  const rows = content.trim().split("\n").map((line) => JSON.parse(line))
  assert.deepEqual(rows.map((row) => [row.stage, row.error.issue]), [
    ["sqlite.prepare.error", "no such column: data"],
    ["sqlite.exec.error", "no such table"],
  ])
})
