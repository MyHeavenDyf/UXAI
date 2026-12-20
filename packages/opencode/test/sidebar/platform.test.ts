import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { InstanceLoadMonitor } from "@/project/instance-load-monitor"
import { normalizeSidebarPath } from "@/sidebar/path"
import { SidebarProjectIndex } from "@/sidebar/project"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"

beforeEach(async () => {
  await resetDatabase()
})
afterEach(async () => {
  await resetDatabase()
})

describe("M4-05 current-platform path and directory verification", () => {
  test("keeps same-named projects in different paths separate, including spaces/Chinese/symbols", async () => {
    await using root = await tmpdir()
    const name = "项目 A [x] #1"
    const alpha = path.join(root.path, "alpha", name)
    const beta = path.join(root.path, "beta", name)
    await fs.mkdir(alpha, { recursive: true })
    await fs.mkdir(beta, { recursive: true })
    const a = await SidebarProjectIndex.associate({ path: alpha })
    const b = await SidebarProjectIndex.associate({ path: beta })
    expect(a.status).toBe("created")
    expect(b.status).toBe("created")
    expect(a.project.id).not.toBe(b.project.id)
    expect(a.project.path).toBe(alpha)
    expect(b.project.path).toBe(beta)
    expect(a.project.pathKey).not.toBe(b.project.pathKey)
  })

  test("deduplicates a symlink by canonical path while independent worktrees stay separate", async () => {
    if (process.platform === "win32") return
    await using root = await tmpdir()
    await using target = await tmpdir({ git: true })
    await using other = await tmpdir({ git: true })
    const link = path.join(root.path, "linked-worktree")
    await fs.symlink(target.path, link)
    const targetProject = await SidebarProjectIndex.associate({ path: target.path })
    const linkProject = await SidebarProjectIndex.associate({ path: link })
    expect(linkProject.status).toBe("existing")
    expect(linkProject.project.id).toBe(targetProject.project.id)
    expect(linkProject.project.path).toBe(target.path)
    const otherProject = await SidebarProjectIndex.associate({ path: other.path })
    expect(otherProject.project.id).not.toBe(targetProject.project.id)
    expect(normalizeSidebarPath(link).pathKey).toBe(normalizeSidebarPath(target.path).pathKey)
    expect(normalizeSidebarPath(other.path).pathKey).not.toBe(normalizeSidebarPath(target.path).pathKey)
  })

  test("retains an offline project and never loads an instance while probing it", async () => {
    await using directory = await tmpdir({ git: true })
    const created = await SidebarProjectIndex.associate({ path: directory.path })
    await fs.rm(directory.path, { recursive: true, force: true })
    InstanceLoadMonitor.reset()
    const probe = await SidebarProjectIndex.probe(created.project.id)
    expect(probe.available).toBe(false)
    expect(SidebarProjectIndex.get(created.project.id)?.path).toBe(directory.path)
    expect(normalizeSidebarPath(directory.path).resolved).toBe(false)
    expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
  })

  test("rejects an unreadable directory and accepts a user-created readable directory", async () => {
    if (process.platform === "win32") return
    await using root = await tmpdir()
    const blocked = path.join(root.path, "blocked")
    const allowed = path.join(root.path, "allowed")
    await fs.mkdir(blocked)
    await fs.chmod(blocked, 0o000)
    try {
      await expect(SidebarProjectIndex.associate({ path: blocked })).rejects.toMatchObject({
        code: "PROJECT_PATH_UNAVAILABLE",
      })
    } finally {
      await fs.chmod(blocked, 0o755)
    }
    await fs.mkdir(allowed, { recursive: true })
    const created = await SidebarProjectIndex.associate({ path: allowed })
    expect(created.status).toBe("created")
  })

  test("remove/re-add returns the hidden record and restore reuses it", async () => {
    await using directory = await tmpdir({ git: true })
    const created = await SidebarProjectIndex.associate({ path: directory.path })
    SidebarProjectIndex.remove(created.project.id)
    const hidden = await SidebarProjectIndex.associate({ path: directory.path })
    expect(hidden.status).toBe("hidden")
    expect(hidden.project.id).toBe(created.project.id)
    const restored = SidebarProjectIndex.restore(created.project.id)
    expect(restored.hiddenAt).toBeUndefined()
    expect(SidebarProjectIndex.list().some((project) => project.id === created.project.id)).toBe(true)
  })
})
