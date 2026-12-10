import { describe, expect, mock, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
mock.module("./storage", () => ({ octoConfigDir: () => tmpdir() }))
const { createWorkspaces, handleWorkspaceRequest } = await import("./workspaces")

const b64 = (s: string) => Buffer.from(s).toString("base64")

describe("内嵌网页的本机工作区", () => {
  test("写入、读回、摘要稳定；meta 不传时保留；外部直接改文件后摘要变化；删除", () => {
    const root = mkdtempSync(join(tmpdir(), "octo-ws-"))
    const ws = createWorkspaces(root)
    expect(ws.read("design-system", "gts")).toBeNull()
    const { hash } = ws.write("design-system", "gts", { files: { "system.json": b64("{}"), "components/组件/a/component.json": b64("{\"a\":1}") }, meta: { baseRelease: "r1" } })
    const snap = ws.read("design-system", "gts")!
    expect(snap.hash).toBe(hash)
    expect(Buffer.from(snap.files["components/组件/a/component.json"], "base64").toString()).toBe("{\"a\":1}")
    expect(snap.meta).toEqual({ baseRelease: "r1" })
    ws.write("design-system", "gts", { files: { "system.json": b64("{}"), "components/组件/a/component.json": b64("{\"a\":1}") } })
    expect(ws.stat("design-system", "gts")).toEqual({ hash, meta: { baseRelease: "r1" }, files: 2 })
    // Agent 直接改了本机文件
    writeFileSync(join(root, "design-system", "gts", "files", "system.json"), "{\"x\":1}")
    expect(ws.stat("design-system", "gts")!.hash).not.toBe(hash)
    // 整份替换：旧文件不残留
    ws.write("design-system", "gts", { files: { "system.json": b64("{}") } })
    expect(existsSync(join(root, "design-system", "gts", "files", "components"))).toBe(false)
    expect(readFileSync(join(root, "design-system", "gts", "meta.json"), "utf8")).toContain("r1")
    handleWorkspaceRequest({ op: "remove", ns: "design-system", key: "gts" }, ws)
    expect(ws.read("design-system", "gts")).toBeNull()
  })

  test("命名空间、键、文件路径越界一律拒绝", () => {
    const ws = createWorkspaces(mkdtempSync(join(tmpdir(), "octo-ws-")))
    expect(() => ws.read("../x", "a")).toThrow()
    expect(() => ws.read("ds", "A")).toThrow()
    for (const p of ["../a", "/etc/x", "a/../../b", "C:/x", "a//b"]) expect(() => ws.write("ds", "a", { files: { [p]: b64("1") } })).toThrow()
    expect(() => ws.write("ds", "a", { files: {} })).toThrow()
    expect(() => handleWorkspaceRequest({ op: "nope" as never, ns: "ds", key: "a" }, ws)).toThrow()
  })
})
