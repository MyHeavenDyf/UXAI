import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { normalizeSidebarPath } from "@/sidebar/path"
import { tmpdir } from "../fixture/fixture"

describe("sidebar path normalization", () => {
  test("Windows drive letter and case variants share one key", () => {
    const first = normalizeSidebarPath("C:\\Users\\Me\\Project\\", { platform: "win32" })
    const second = normalizeSidebarPath("c:/users/me/project", { platform: "win32" })
    expect(first.pathKey).toBe(second.pathKey)
    expect(first.pathKey).toBe("C:\\users\\me\\project")
  })

  test("UNC paths are compared case-insensitively", () => {
    const first = normalizeSidebarPath("\\\\Server\\Share\\Dir\\", { platform: "win32" })
    const second = normalizeSidebarPath("//server/share/dir", { platform: "win32" })
    expect(first.pathKey).toBe(second.pathKey)
  })

  test("POSIX keys preserve case and distinguish same-name directories", () => {
    const first = normalizeSidebarPath("/content/projects/Alpha", { platform: "darwin", realpath: () => undefined })
    const second = normalizeSidebarPath("/content/projects/alpha", { platform: "darwin", realpath: () => undefined })
    expect(first.pathKey).not.toBe(second.pathKey)
  })

  test("canonical realpath result wins while the user path stays original", () => {
    const value = normalizeSidebarPath("/tmp/link", { platform: "darwin", realpath: () => "/private/tmp/link" })
    expect(value.original).toBe("/tmp/link")
    expect(value.pathKey).toBe("/private/tmp/link")
  })

  test("offline paths normalize without throwing or pretending to exist", () => {
    const value = normalizeSidebarPath("/definitely/missing/octo-sidebar-target", {
      platform: "darwin",
      realpath: () => undefined,
    })
    expect(value.pathKey).toContain("/definitely/missing/octo-sidebar-target")
    expect(value.resolved).toBe(false)
  })

  test("a real symlink and its target share one key", async () => {
    if (process.platform === "win32") return
    await using directory = await tmpdir()
    const target = path.join(directory.path, "target")
    const link = path.join(directory.path, "link")
    await fs.mkdir(target)
    await fs.symlink(target, link)
    const targetValue = normalizeSidebarPath(target)
    const linkValue = normalizeSidebarPath(link)
    expect(linkValue.pathKey).toBe(targetValue.pathKey)
    expect(linkValue.original).toBe(link)
    expect(linkValue.resolved).toBe(true)
  })
})
