import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
const { createWorkspaces, handleWorkspaceRequest } = await import("./workspaces")

const b64 = (s: string) => Buffer.from(s).toString("base64")

describe("内嵌网页的本机工作区", () => {
  test("写入（<root>/<ns>-<key>/）、读回、摘要稳定；meta 不传时保留；外部直接改文件后摘要变化；删除", () => {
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
    writeFileSync(join(root, "design-system-gts", "files", "system.json"), "{\"x\":1}")
    expect(ws.stat("design-system", "gts")!.hash).not.toBe(hash)
    // 整份替换：旧文件不残留
    ws.write("design-system", "gts", { files: { "system.json": b64("{}") } })
    expect(existsSync(join(root, "design-system-gts", "files", "components"))).toBe(false)
    expect(readFileSync(join(root, "design-system-gts", "meta.json"), "utf8")).toContain("r1")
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

  test("宿主指定根目录（会话工作目录）：放在 <root>/<ns>-<key>/；根目录要是已存在的绝对路径", () => {
    const root = mkdtempSync(join(tmpdir(), "octo-session-"))
    const w = handleWorkspaceRequest({ op: "write", ns: "ds-draft", key: "gts", root, files: { "system.json": b64("{}") }, meta: { baseRelease: "r2" } }) as { hash: string }
    expect(existsSync(join(root, "ds-draft-gts", "files", "system.json"))).toBe(true)
    expect(handleWorkspaceRequest({ op: "stat", ns: "ds-draft", key: "gts", root })).toEqual({ hash: w.hash, meta: { baseRelease: "r2" }, files: 1 })
    expect(() => handleWorkspaceRequest({ op: "stat", ns: "ds-draft", key: "gts", root: "relative/dir" })).toThrow()
    expect(() => handleWorkspaceRequest({ op: "stat", ns: "ds-draft", key: "gts", root: join(root, "missing") })).toThrow()
    // 没有会话工作目录：直接报错，不退回别的目录
    expect(() => handleWorkspaceRequest({ op: "stat", ns: "ds-draft", key: "gts" } as never)).toThrow("本会话没有工作目录")
    expect(() => handleWorkspaceRequest({ op: "stat", ns: "ds-draft", key: "gts", root: "" })).toThrow("本会话没有工作目录")
    handleWorkspaceRequest({ op: "remove", ns: "ds-draft", key: "gts", root })
    expect(existsSync(join(root, "ds-draft-gts"))).toBe(false)
  })
})

describe("工作区里的本机服务", () => {
  test("assets 写在 files/ 以外；serve 运行 engine/*.mjs 拿到地址；同一目录复用一个进程；没有 root 不行", async () => {
    const root = mkdtempSync(join(tmpdir(), "octo-serve-"))
    const script = `import http from "node:http"; const s = http.createServer((q, r) => r.end(JSON.stringify({ args: process.argv.slice(2) }))); s.listen(0, "127.0.0.1", () => console.log(JSON.stringify({ port: s.address().port })))`
    handleWorkspaceRequest({ op: "write", ns: "ds-draft", key: "gts", root, files: { "system.json": b64("{}") }, assets: { "engine/x.mjs": b64(script), "edit.html": b64("<p>") } })
    expect(existsSync(join(root, "ds-draft-gts", "edit.html"))).toBe(true)
    expect(() => handleWorkspaceRequest({ op: "write", ns: "ds-draft", key: "gts", root, files: { "system.json": b64("{}") }, assets: { "files/a": b64("1") } })).toThrow()
    const a = (await handleWorkspaceRequest({ op: "serve", ns: "ds-draft", key: "gts", root, entry: "engine/x.mjs", args: ["serve"] })) as { url: string }
    expect(a.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(((await (await fetch(a.url)).json()) as { args: string[] }).args.slice(0, 2)).toEqual(["serve", "--dir"])
    const b = (await handleWorkspaceRequest({ op: "serve", ns: "ds-draft", key: "gts", root, entry: "engine/x.mjs", args: ["serve"] })) as { url: string }
    expect(b.url).toBe(a.url)
    expect(() => handleWorkspaceRequest({ op: "serve", ns: "ds-draft", key: "gts", root, entry: "../x.mjs", args: [] })).toThrow()
    expect(() => handleWorkspaceRequest({ op: "serve", ns: "design-system", key: "gts", entry: "engine/x.mjs", args: [] } as never)).toThrow()
    handleWorkspaceRequest({ op: "remove", ns: "ds-draft", key: "gts", root })
  })
})
