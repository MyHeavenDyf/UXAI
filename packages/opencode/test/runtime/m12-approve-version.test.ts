import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { ApproveVersion } from "../../src/runtime/approve-version"

const version = (content: string) =>
  createHash("sha256").update(content).digest("hex").slice(0, 16)

describe("M12-0-4 signed file versions", () => {
  test("accepts a claim that matches the file on disk", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "m12-approve-"))
    try {
      await writeFile(path.join(dir, "dist.html"), "v1")
      const stale = await ApproveVersion.staleApproveFiles(dir, { "dist.html": version("v1") })
      expect(stale).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("rejects a file that changed after the operator looked at it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "m12-approve-"))
    try {
      await writeFile(path.join(dir, "dist.html"), "v2")
      const stale = await ApproveVersion.staleApproveFiles(dir, { "dist.html": version("v1") })
      expect(stale).toEqual(["dist.html"])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("rejects missing files, traversal and directories", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "m12-approve-"))
    try {
      await writeFile(path.join(dir, "ok.txt"), "v1")
      const stale = await ApproveVersion.staleApproveFiles(dir, {
        "missing.txt": version("v1"),
        "../escape.txt": version("v1"),
        "ok.txt": version("v1"),
      })
      expect(stale).toEqual(["missing.txt", "../escape.txt"])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("no claimed files means nothing to verify", async () => {
    expect(await ApproveVersion.staleApproveFiles("/tmp", undefined)).toEqual([])
  })
})
