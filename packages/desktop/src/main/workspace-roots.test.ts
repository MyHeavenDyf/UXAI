/**
 * D-SEC-6-4①：「当前工作区根」的来源与过滤。
 *
 * 主进程不接收渲染进程给的路径，而是**自己向本机 sidecar 查询工作区状态**
 * （`GET /project` → server 端 DB 里已打开项目的 `worktree`），把结果作为允许根。
 * 这里用真起的 HTTP server 扮演 sidecar，判定：请求形状、过滤规则（拒绝文件系统根 /
 * 家目录及其祖先 / 系统目录 / 不存在的路径）、失败降级（server 未注入 / 非 2xx / 连接拒绝
 * 一律返回空表 = 不放行任何新根）。
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"

const electronMock = { app: {}, dialog: {} }
mock.module("electron", () => ({ ...electronMock, default: electronMock }))

const WorkspaceRoots = await import("./workspace-roots")

const root = realpathSync(mkdtempSync(join(tmpdir(), "workspace-roots-test-")))
const projectA = join(root, "project-a")
const projectB = join(root, "project-b")
const missing = join(root, "not-created")

type Captured = { path: string; authorization: string | null }

function fakeServer(worktrees: unknown[], opts?: { status?: number; sessionDirectories?: unknown[] }) {
  const captured: Captured[] = []
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      captured.push({ path: url.pathname, authorization: req.headers.get("authorization") })
      if (opts?.status) return new Response("nope", { status: opts.status })
      if (url.pathname === "/experimental/runtime/workspaces") {
        return Response.json({ directories: opts?.sessionDirectories ?? [] })
      }
      return Response.json(worktrees.map((worktree, index) => ({ id: `p${index}`, worktree })))
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, captured, stop: () => server.stop(true) }
}

let stopServer: (() => void) | null = null

beforeEach(() => {
  for (const dir of [projectA, projectB]) mkdirSync(dir, { recursive: true })
  WorkspaceRoots.setWorkspaceRootsServerInfo(null)
})

afterEach(() => {
  stopServer?.()
  stopServer = null
  rmSync(root, { recursive: true, force: true })
})

describe("currentWorkspaceRoots", () => {
  test("从 sidecar GET /project 取 worktree，带 Basic auth", async () => {
    const expected = `Basic ${Buffer.from("opencode:pw").toString("base64")}`
    const server = fakeServer([projectA, projectB])
    stopServer = server.stop
    WorkspaceRoots.setWorkspaceRootsServerInfo({ url: server.url, username: "opencode", password: "pw" })

    expect(await WorkspaceRoots.currentWorkspaceRoots()).toEqual([projectA, projectB])
    expect(server.captured.map((call) => call.path).sort()).toEqual([
      "/experimental/runtime/workspaces",
      "/project",
    ])
    expect(server.captured.every((call) => call.authorization === expected)).toBe(true)
  })

  test("非 git 的会话工作区目录(产品会话与 DSH 映射)也作为当前工作区根", async () => {
    const server = fakeServer([], { sessionDirectories: [projectA, projectB] })
    stopServer = server.stop
    WorkspaceRoots.setWorkspaceRootsServerInfo({ url: server.url, username: "opencode", password: "pw" })

    expect(await WorkspaceRoots.currentWorkspaceRoots()).toEqual([projectA, projectB])
  })

  test("拒绝文件系统根 / 家目录及其祖先 / 系统目录 / 非绝对路径 / 不存在的目录", async () => {
    const server = fakeServer([
      "/",
      resolve(homedir()),
      resolve(homedir(), ".."),
      "/etc",
      "/usr",
      "C:\\Windows",
      "relative/dir",
      "",
      42,
      null,
      missing,
      projectA,
    ])
    stopServer = server.stop
    WorkspaceRoots.setWorkspaceRootsServerInfo({ url: server.url, username: "opencode", password: "pw" })

    expect(await WorkspaceRoots.currentWorkspaceRoots()).toEqual([projectA])
  })

  test("serverInfo 未注入 → 空表（不放行任何新根）", async () => {
    const server = fakeServer([projectA])
    stopServer = server.stop

    expect(await WorkspaceRoots.currentWorkspaceRoots()).toEqual([])
    expect(server.captured).toHaveLength(0)
  })

  test("非 2xx / 坏 JSON / 连接拒绝 → 空表，不 throw", async () => {
    const bad = fakeServer([projectA], { status: 500 })
    stopServer = bad.stop
    WorkspaceRoots.setWorkspaceRootsServerInfo({ url: bad.url, username: "opencode", password: "pw" })
    expect(await WorkspaceRoots.currentWorkspaceRoots()).toEqual([])

    const dead = fakeServer([projectA])
    const url = dead.url
    dead.stop(true)
    WorkspaceRoots.setWorkspaceRootsServerInfo({ url, username: "opencode", password: "pw" })
    expect(await WorkspaceRoots.currentWorkspaceRoots()).toEqual([])
  })

  test("结果按 TTL 缓存，不每次 IPC 都打一次 sidecar", async () => {
    const server = fakeServer([projectA])
    stopServer = server.stop
    WorkspaceRoots.setWorkspaceRootsServerInfo({ url: server.url, username: "opencode", password: "pw" })

    await WorkspaceRoots.currentWorkspaceRoots()
    await WorkspaceRoots.currentWorkspaceRoots()
    expect(server.captured).toHaveLength(2)

    WorkspaceRoots.setWorkspaceRootsServerInfo({ url: server.url, username: "opencode", password: "pw" })
    await WorkspaceRoots.currentWorkspaceRoots()
    expect(server.captured).toHaveLength(4)
  })
})

describe("isPlausibleWorkspaceRoot", () => {
  test("普通项目目录放行", () => {
    expect(WorkspaceRoots.isPlausibleWorkspaceRoot(projectA)).toBe(true)
  })

  test("家目录本身与其祖先一律拒绝（否则等于放开 ~/.ssh）", () => {
    const home = resolve(homedir())
    expect(WorkspaceRoots.isPlausibleWorkspaceRoot(home)).toBe(false)
    expect(WorkspaceRoots.isPlausibleWorkspaceRoot(resolve(home, ".."))).toBe(false)
    expect(WorkspaceRoots.isPlausibleWorkspaceRoot("/")).toBe(false)
  })
})
