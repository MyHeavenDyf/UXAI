import { describe, expect, test } from "bun:test"
import { safeZipEntry, zipEntryPlan } from "./deliverable-zip"

describe("M12-0-7 deliverable ZIP entries", () => {
  test("drops traversal, absolute roots and backslashes", () => {
    expect(safeZipEntry("../../.ssh/authorized_keys")).toBe(".ssh/authorized_keys")
    expect(safeZipEntry("/etc/cron.d/x")).toBe("etc/cron.d/x")
    expect(safeZipEntry("C:\\Users\\a\\b.txt")).toBe("Users/a/b.txt")
    expect(safeZipEntry("../")).toBe("file")
  })

  test("keeps relative deliverable paths usable", () => {
    expect(safeZipEntry("dist/index.html")).toBe("dist/index.html")
    expect(safeZipEntry("index.html")).toBe("index.html")
  })

  test("normalizes before deduplicating so colliding paths do not overwrite", () => {
    expect(zipEntryPlan(["dist/a.js", "dist/a.js", "b/dist/a.js"]).map((item) => item.entry)).toEqual([
      "dist/a.js",
      "dist/a-2.js",
      "b/dist/a.js",
    ])
  })

  test("M12.1-4-1 reserves the generated manifest name", () => {
    expect(zipEntryPlan(["manifest.json", "a.txt"], ["manifest.json"]).map((item) => item.entry)).toEqual([
      "manifest-2.json",
      "a.txt",
    ])
  })
})
