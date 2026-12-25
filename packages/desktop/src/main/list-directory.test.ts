/**
 * list-directory 的边界策略(任务书 M9-27)。
 *
 * 这里钉住的是四件事:
 *  ① 越权拒绝 —— 白名单根之外的目录(典型:~/.ssh)一律拒绝,不是返回空数组;
 *  ② 符号链接逃逸拒绝 —— 根内的软链指到根外时,既不能借它列根外目录,也不能在遍历时被带出去;
 *  ③ 上限 —— 深度 / 条数 / 总大小任一触顶都**显式**带结构化截断信号,而不是静默返回部分结果;
 *  ④ node_modules 跳过是参数(默认仍跳过,保持既有调用方行为)。
 *
 * 真实 fs + 临时目录,不打桩:路径边界这件事只有真实 realpath/软链才测得准。
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { authorizeWorkspaceRoot, listDirectory, readAuthorizedWorkspaceRoots } from "./list-directory"

const root = realpathSync(mkdtempSync(join(tmpdir(), "list-directory-test-")))

afterAll(() => rmSync(root, { recursive: true, force: true }))

let allowed: string
let outside: string

beforeEach(() => {
  allowed = join(root, `allowed-${Math.random().toString(36).slice(2)}`)
  outside = join(root, `outside-${Math.random().toString(36).slice(2)}`)
  mkdirSync(allowed, { recursive: true })
  mkdirSync(outside, { recursive: true })
  allowed = realpathSync(allowed)
  outside = realpathSync(outside)
})

function file(dir: string, name: string, body = "x") {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), body)
  return join(dir, name)
}

describe("越权拒绝", () => {
  test("白名单根之外的目录被拒绝(而不是静默返回空数组)", async () => {
    file(outside, "id_rsa")
    await expect(listDirectory(outside, [allowed])).rejects.toThrow(/LIST_DIRECTORY_DENIED/)
  })

  test("白名单根之外的目录 —— 即使它根本不存在也拒绝", async () => {
    await expect(listDirectory(join(outside, "nope"), [allowed])).rejects.toThrow(/LIST_DIRECTORY_DENIED/)
  })

  test("非绝对路径直接拒绝", async () => {
    await expect(listDirectory("~/.ssh", [allowed])).rejects.toThrow(/LIST_DIRECTORY_DENIED/)
  })

  test("根内的正常目录照常列出(相对路径 + size)", async () => {
    file(allowed, "a.txt", "hello")
    file(join(allowed, "sub"), "b.txt", "123456")
    const result = await listDirectory(allowed, [allowed])
    expect(result.entries.map((e) => e.path).sort()).toEqual(["a.txt", join("sub", "b.txt")])
    expect(result.entries.every((e) => e.type === "file")).toBe(true)
    expect(result.entries.find((e) => e.path === "a.txt")?.size).toBe(5)
  })

  test("根内的不存在目录保持旧行为:返回空 entries 而不是抛", async () => {
    const result = await listDirectory(join(allowed, "missing"), [allowed])
    expect(result.entries).toEqual([])
    expect(result.truncated).toBe(false)
  })

  test("大小写不敏感文件系统: 根路径大小写不同仍按真实根授权", async () => {
    // local:///Users/... 的 host 会被 URL 解析器小写化成 users；这里复现同一形状。
    const caseRoot = join(root, `CaseRoot-${Math.random().toString(36).slice(2)}`)
    mkdirSync(caseRoot, { recursive: true })
    file(caseRoot, "a.txt")
    const lowerRoot = join(root, caseRoot.slice(root.length + 1).toLowerCase())
    // 大小写敏感文件系统上 lowerRoot 不存在(路径本身不同)，跳过该平台专属断言。
    if (!existsSync(lowerRoot)) return
    const result = await listDirectory(lowerRoot, [caseRoot])
    expect(result.entries.map((e) => e.path)).toEqual(["a.txt"])
  })
})

describe("符号链接逃逸", () => {
  test("经根内软链指向根外的目录被拒绝", async () => {
    file(outside, "secret.txt")
    symlinkSync(outside, join(allowed, "escape"), "dir")
    await expect(listDirectory(join(allowed, "escape"), [allowed])).rejects.toThrow(/LIST_DIRECTORY_DENIED/)
  })

  test("遍历根时不跟随软链,根外文件不会出现在结果里", async () => {
    file(outside, "secret.txt")
    file(allowed, "ok.txt")
    symlinkSync(outside, join(allowed, "escape"), "dir")
    symlinkSync(join(outside, "secret.txt"), join(allowed, "secret-link.txt"), "file")
    const result = await listDirectory(allowed, [allowed])
    expect(result.entries.map((e) => e.path)).toEqual(["ok.txt"])
  })

  test("软链目标仍在根内时,软链条目同样不列出(策略:一律不跟随)", async () => {
    file(allowed, "real.txt")
    symlinkSync(join(allowed, "real.txt"), join(allowed, "alias.txt"), "file")
    const result = await listDirectory(allowed, [allowed])
    expect(result.entries.map((e) => e.path)).toEqual(["real.txt"])
  })
})

describe("上限与结构化截断信号", () => {
  test("条数触顶:返回结构化截断信号", async () => {
    for (let i = 0; i < 20; i++) file(allowed, `f${i}.txt`)
    const result = await listDirectory(allowed, [allowed], { maxEntries: 5 })
    expect(result.entries.length).toBe(5)
    expect(result.truncated).toBe(true)
    expect(result.truncatedBy).toBe("entries")
    expect(result.limits.maxEntries).toBe(5)
  })

  test("深度触顶:只停止下钻,同层条目仍列全", async () => {
    file(join(allowed, "a", "b", "c"), "deep.txt")
    file(allowed, "top.txt")
    const result = await listDirectory(allowed, [allowed], { maxDepth: 2 })
    expect(result.entries.map((e) => e.path)).toEqual(["top.txt"])
    expect(result.truncated).toBe(true)
    expect(result.truncatedBy).toBe("depth")
  })

  test("总大小触顶:返回结构化截断信号", async () => {
    for (let i = 0; i < 10; i++) file(allowed, `f${i}.txt`, "0123456789")
    const result = await listDirectory(allowed, [allowed], { maxTotalSize: 25 })
    expect(result.entries.length).toBe(2)
    expect(result.truncated).toBe(true)
    expect(result.truncatedBy).toBe("size")
  })

  test("未触顶时 truncated 为 false,默认上限随结果一起给出", async () => {
    file(allowed, "a.txt")
    const result = await listDirectory(allowed, [allowed])
    expect(result.truncated).toBe(false)
    expect(result.truncatedBy).toBeUndefined()
    expect(result.limits.maxEntries).toBeGreaterThan(0)
    expect(result.limits.maxDepth).toBeGreaterThan(0)
    expect(result.limits.maxTotalSize).toBeGreaterThan(0)
  })
})

describe("node_modules 跳过是参数", () => {
  test("默认跳过(保持既有调用方行为)", async () => {
    file(join(allowed, "node_modules", "left-pad"), "index.js")
    file(allowed, "a.txt")
    const result = await listDirectory(allowed, [allowed])
    expect(result.entries.map((e) => e.path)).toEqual(["a.txt"])
  })

  test("skipNodeModules: false 时不再跳过", async () => {
    file(join(allowed, "node_modules", "left-pad"), "index.js")
    const result = await listDirectory(allowed, [allowed], { skipNodeModules: false })
    expect(result.entries.map((e) => e.path)).toEqual([join("node_modules", "left-pad", "index.js")])
  })
})

describe("已授权工作区根(持久登记)", () => {
  test("登记后读回,且登记的根可用于列目录", async () => {
    const store = join(root, `roots-${Math.random().toString(36).slice(2)}.json`)
    file(allowed, "a.txt")
    await authorizeWorkspaceRoot(allowed, store)
    expect(await readAuthorizedWorkspaceRoots(store)).toEqual([allowed])
    const result = await listDirectory(allowed, await readAuthorizedWorkspaceRoots(store))
    expect(result.entries.map((e) => e.path)).toEqual(["a.txt"])
  })

  test("没登记过就是空表(不会凭空放行)", async () => {
    const store = join(root, `roots-empty-${Math.random().toString(36).slice(2)}.json`)
    expect(await readAuthorizedWorkspaceRoots(store)).toEqual([])
  })
})
