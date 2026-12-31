#!/usr/bin/env node
/**
 * 性能优化前后对比 · 空闲状态下 Agent 实例相关请求量（真实宿主服务 + Vite 前端 + 浏览器）。
 *
 * 被测代码路径：`packages/app/octoapp/components/agent-task-center/agent-instances-entry.tsx`
 * 的 `AgentInstancesEntry`：优化前挂载即每 2s 无条件读一次
 * `GET /experimental/runtime/session/:id/agent-instances`；优化后改为 15s 兜底 +
 * idle↔busy 边沿 + 页面恢复可见时刷新。
 *
 * 启动方式与 `packages/app/e2e/octo/h01.octo.ts` 一致（fixture 环境、进程组、日志、健康检查、
 * 清理），但**不复用** `test/runtime/octo-fixture.ts`：它不在「优化前」提交里，而且本脚本
 * 在 Node 里直接运行（Playwright 工作进程是 Node，**不能使用 Bun 全局对象**）。
 *
 * 流程：隔离环境 → stub 模型服务 → `bun run --conditions=browser ./src/index.ts serve`
 * → Vite 前端 → 打开 `/make` → 提交一轮真实 turn 并等它完成 → 静置 warmup 秒 →
 * 统计 idle 秒内对 `agent-instances` 的请求数（以及全部 API 请求分布与响应耗时）。
 *
 * 注意：轮询入口 `AgentInstancesEntry` 目前在产品里**没有挂载点**（标题栏入口在
 * 62b8f57dd0 被移除，前后版本都没有生产调用方），所以页面实测的空闲请求量在两版都是 0。
 * 脚本因此额外记录组件源码里声明的轮询间隔与「是否有生产挂载点」，把「实测 0」与
 * 「组件未挂载」区分开。
 *
 * 用法（仓库根或任意目录；Node ≥ 23.6 直接跑 TS）：
 *   node packages/opencode/script/bench-agent-polling.ts --idle-seconds 60 --out /tmp/agent-polling.json
 * 冒烟：--idle-seconds 5 --warmup-seconds 2
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { closeSync, existsSync, openSync, readFileSync, readdirSync } from "node:fs"
import { createServer as createHttpServer, type Server } from "node:http"
import { createServer as createNetServer } from "node:net"
import { createRequire } from "node:module"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const argv = process.argv.slice(2)
const arg = (name: string, fallback: string) => {
  const index = argv.indexOf(name)
  return index === -1 ? fallback : (argv[index + 1] ?? fallback)
}
const num = (name: string, fallback: number) => {
  const value = Number(arg(name, String(fallback)))
  if (!Number.isFinite(value) || value < 0) throw new Error(`invalid ${name}`)
  return value
}
const IDLE_SECONDS = num("--idle-seconds", 60)
const WARMUP_SECONDS = num("--warmup-seconds", 5)
const TURN_TIMEOUT_MS = num("--turn-timeout-ms", 120_000)
const LABEL = arg("--label", process.env.OCTO_BENCH_LABEL ?? "")
const OUT = arg("--out", "")
const KEEP = argv.includes("--keep")
const HEADED = argv.includes("--headed")

const here = path.dirname(fileURLToPath(import.meta.url))
const tree = path.resolve(here, "..", "..", "..")
const progress = (message: string) => process.stderr.write(`[bench-agent-polling] ${message}\n`)
const round = (value: number) => Math.round(value * 1000) / 1000
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 「优化前」工作树里没有暂存的运行时与构建产物，这些资源统一从主工作树解析。 */
function mainTree() {
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: tree,
      encoding: "utf8",
    }).trim()
    return path.dirname(common)
  } catch {
    return tree
  }
}
const roots = tree === mainTree() ? [tree] : [tree, mainTree()]
function resolveAsset(env: string | undefined, ...relative: string[]) {
  if (env && existsSync(env)) return env
  for (const root of roots) {
    const candidate = path.join(root, ...relative)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}
const bun = resolveAsset(process.env.OCTO_BUN_BIN, ".tmp", "pinned-bun", "bun") ?? "bun"
const stagedNode = resolveAsset(process.env.OCTO_NODE_BIN, "packages", "desktop", "runtime", "node", "bin", "node")
const dsh = resolveAsset(
  process.env.OCTO_DSH_BIN,
  "packages",
  "desktop",
  "runtime",
  "dsh",
  "node_modules",
  "@deepseek-ai",
  "dsh",
  "lib",
  "bin.js",
)
const sdk = resolveAsset(process.env.OPENCODE_PLUGIN_SDK_DIR, "packages", "desktop", "resources", "plugin-sdk")
const chrome = process.env.OCTO_CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const opencodeDir = path.join(tree, "packages", "opencode")
const appDir = path.join(tree, "packages", "app")
if (!dsh) throw new Error("DSH bin not found: set OCTO_DSH_BIN")
if (!stagedNode) throw new Error("staged node not found: set OCTO_NODE_BIN")
if (!sdk || !existsSync(path.join(sdk, "plugin", "dist", "index.js"))) {
  throw new Error("bundled plugin SDK not found: set OPENCODE_PLUGIN_SDK_DIR")
}

// Playwright 只在运行时从 packages/app 解析（类型用下面的最小结构描述，脚本不依赖其 .d.ts）。
type PwRequest = { url(): string; method(): string; response(): Promise<{ status(): number } | null> }
type PwRoute = { abort(): Promise<void> }
type PwLocator = {
  first(): PwLocator
  waitFor(options?: { timeout?: number; state?: string }): Promise<void>
  fill(value: string): Promise<void>
  press(key: string): Promise<void>
}
type PwPage = {
  on(event: "request" | "requestfinished", handler: (request: PwRequest) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>
  locator(selector: string): PwLocator
  getByText(text: string, options?: { exact?: boolean }): PwLocator
  evaluate<T>(fn: () => T): Promise<T>
  url(): string
}
type PwContext = {
  route(pattern: RegExp, handler: (route: PwRoute) => void): Promise<void>
  addInitScript(fn: (arg: unknown) => void, arg: unknown): Promise<void>
  newPage(): Promise<PwPage>
}
type PwBrowser = { newContext(): Promise<PwContext>; close(): Promise<void> }
const requireFromApp = createRequire(path.join(appDir, "package.json"))
const { chromium } = requireFromApp("@playwright/test") as {
  chromium: { launch: (options: Record<string, unknown>) => Promise<PwBrowser> }
}
const playwrightVersion = (requireFromApp("@playwright/test/package.json") as { version: string }).version

/** 组件源码里声明的兜底轮询间隔，以及 octoapp 里是否存在生产挂载点（静态核对，不是测量）。 */
function componentFacts() {
  const file = path.join(appDir, "octoapp", "components", "agent-task-center", "agent-instances-entry.tsx")
  const source = readFileSync(file, "utf8")
  const declared = /INSTANCES_FALLBACK_POLL_MS\s*=\s*([\d_]+)/.exec(source)?.[1] ?? /setInterval\([\s\S]*?\},\s*(\d+)\s*\)/.exec(source)?.[1]
  const intervalMs = declared === undefined ? null : Number(declared.replaceAll("_", ""))
  const mounted: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== "dist") walk(full)
        continue
      }
      if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name) || full === file) continue
      if (/<AgentInstancesEntry[\s/>]/.test(readFileSync(full, "utf8"))) mounted.push(path.relative(tree, full))
    }
  }
  walk(path.join(appDir, "octoapp"))
  return {
    file: path.relative(tree, file),
    declaredIntervalMs: intervalMs,
    mountedInProduct: mounted.length > 0,
    mountSites: mounted,
    expectedRequestsPerMinuteIfMounted: intervalMs === null ? null : round(60_000 / intervalMs),
  }
}

// ── fixture（对齐 test/runtime/octo-fixture.ts 的环境与配置）────────────────────
const root = await mkdtemp(path.join(tmpdir(), "octo-bench-poll-"))
const id = randomUUID().slice(0, 10)
const workspace = path.join(root, "project-" + id)
const modelRequests: number[] = []
const stub: Server = createHttpServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  modelRequests.push(Buffer.concat(chunks).byteLength)
  if (req.url !== "/v1/chat/completions") {
    res.writeHead(404).end()
    return
  }
  res.writeHead(200, { "content-type": "text/event-stream" })
  const meta = { id: "chatcmpl-" + randomUUID(), created: Math.floor(Date.now() / 1000), model: "test-model" }
  // 与 octo-fixture 一致：一个 chunk 只带一个 choice，finish_reason 单独一个 chunk。
  const send = (delta: unknown, finish_reason: string | null) =>
    res.write(
      "data: " +
        JSON.stringify({ ...meta, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] }) +
        "\n\n",
    )
  send({ role: "assistant" }, null)
  send({ content: "completed-" + id }, null)
  send({}, "stop")
  res.end("data: [DONE]\n\n")
})
stub.listen(0, "127.0.0.1")
await once(stub, "listening")
const stubPort = (stub.address() as { port: number }).port
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: root,
  OPENCODE_TEST_HOME: root,
  OPENCODE_PLUGIN_SDK_DIR: sdk,
  XDG_CONFIG_HOME: path.join(root, "config"),
  XDG_DATA_HOME: path.join(root, "data"),
  XDG_STATE_HOME: path.join(root, "state"),
  XDG_CACHE_HOME: path.join(root, "cache"),
  OPENCODE_DB: path.join(root, "data", "octo.db"),
  OPENCODE_RUNTIME: "dsh",
  OPENCODE_RUNTIME_DSH_BIN: dsh,
  OPENCODE_RUNTIME_NODE_BIN: stagedNode,
  OPENCODE_RUNTIME_PROFILE: "octo",
  OPENCODE_RUNTIME_DSH_HOME: path.join(root, "dsh"),
  OPENCODE_RUNTIME_PROVIDER: "octo-test",
  OPENCODE_RUNTIME_MODEL: "test-model",
  OCTO_DISABLE_MEMORY: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
}
await mkdir(workspace)
execFileSync("git", ["init", "-q"], { cwd: workspace, env })
await mkdir(path.join(env.XDG_CONFIG_HOME!, "opencode"), { recursive: true })
await writeFile(
  path.join(env.XDG_CONFIG_HOME!, "opencode", "opencode.json"),
  JSON.stringify({
    model: "octo-test/test-model",
    mcp: Object.fromEntries(["octo-d2c", "uxr-tool", "pixso"].map((name) => [name, { enabled: false }])),
    enabled_providers: ["octo-test"],
    permission: { bash: "allow" },
    provider: {
      "octo-test": {
        npm: "@ai-sdk/openai-compatible",
        name: "Octo Test",
        options: { baseURL: "http://127.0.0.1:" + stubPort + "/v1", apiKey: "test-key" },
        models: { "test-model": { name: "Test Model" } },
      },
    },
  }),
)
await writeFile(path.join(workspace, "input.txt"), "before-" + id + "\n")

// ── 宿主服务 + Vite（h01 的方式：独立进程组、日志落文件、健康检查）──────────────
async function freePort() {
  const socket = createNetServer().listen(0, "127.0.0.1")
  await once(socket, "listening")
  const address = socket.address()
  socket.close()
  if (!address || typeof address === "string") throw new Error("missing port")
  return String(address.port)
}
const backend = await freePort()
const frontend = await freePort()
const api = "http://127.0.0.1:" + backend
const url = "http://127.0.0.1:" + frontend
const groups: number[] = []
const logs: number[] = []
function start(name: string, executable: string, args: string[], cwd: string, childEnv: NodeJS.ProcessEnv) {
  const fd = openSync(path.join(root, name + ".log"), "w")
  logs.push(fd)
  const child: ChildProcess = spawn(executable, args, { cwd, env: childEnv, detached: true, stdio: ["ignore", fd, fd] })
  if (!child.pid) throw new Error("spawn failed: " + name)
  groups.push(child.pid)
  return child
}
function alive(pid: number) {
  return execFileSync("ps", ["-axo", "pgid=,stat="], { encoding: "utf8" })
    .split("\n")
    .some((line) => line.trim().startsWith(pid + " ") && !line.includes("Z"))
}
async function stop(pid: number) {
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
      return false
    }
  }
  if (!signal("SIGTERM")) return
  for (let step = 0; step < 60 && alive(pid); step++) await delay(100)
  if (alive(pid)) signal("SIGKILL")
}
const healthy = async (address: string) =>
  fetch(address, { signal: AbortSignal.timeout(2000) })
    .then((response) => response.ok)
    .catch(() => false)
async function waitFor(address: string, what: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await healthy(address)) return
    await delay(250)
  }
  throw new Error(`${what} did not become healthy at ${address} within ${timeoutMs}ms`)
}

type Recorded = { method: string; path: string; startedAt: number; endedAt?: number; status?: number }
const AGENT_INSTANCES = /^\/experimental\/runtime\/session\/[^/]+\/agent-instances$/
const quantile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0
function summarize(rows: Recorded[], windowStart: number, seconds: number) {
  const byPath = new Map<string, Recorded[]>()
  for (const row of rows) {
    const list = byPath.get(row.path) ?? []
    list.push(row)
    byPath.set(row.path, list)
  }
  const detail = [...byPath.entries()]
    .map(([route, list]) => {
      const durations = list
        .filter((row) => row.endedAt !== undefined)
        .map((row) => (row.endedAt as number) - row.startedAt)
        .sort((a, b) => a - b)
      const unfinished = list.filter((row) => row.endedAt === undefined).length
      return {
        path: route,
        count: list.length,
        perMinute: round((list.length * 60) / Math.max(1, seconds)),
        ...(durations.length === 0 ? {} : { medianMs: round(quantile(durations, 50)), p95Ms: round(quantile(durations, 95)) }),
        ...(unfinished === 0 ? {} : { unfinished }),
      }
    })
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
  const agent = rows.filter((row) => AGENT_INSTANCES.test(row.path))
  const agentDurations = agent
    .filter((row) => row.endedAt !== undefined)
    .map((row) => (row.endedAt as number) - row.startedAt)
    .sort((a, b) => a - b)
  return {
    seconds: round(seconds),
    agentInstancesRequests: agent.length,
    agentInstancesPerMinute: round((agent.length * 60) / Math.max(1, seconds)),
    runtimeRequests: rows.filter((row) => row.path.startsWith("/experimental/runtime/")).length,
    allApiRequests: rows.length,
    ...(agentDurations.length === 0
      ? {}
      : {
          agentInstancesLatency: {
            n: agentDurations.length,
            medianMs: round(quantile(agentDurations, 50)),
            p95Ms: round(quantile(agentDurations, 95)),
          },
        }),
    agentInstancesOffsetsSeconds: agent.map((row) => round((row.startedAt - windowStart) / 1000)),
    byPath: detail,
  }
}

let browser: PwBrowser | undefined
let failure: unknown
let result: Record<string, unknown> = {}
try {
  progress(`bun=${bun} node=${stagedNode} dsh=${dsh}`)
  const service = start(
    "service",
    bun,
    ["run", "--conditions=browser", "./src/index.ts", "serve", "--hostname", "127.0.0.1", "--port", backend, "--cors", url],
    opencodeDir,
    env,
  )
  await waitFor(api + "/global/health", "host service", 90_000)
  if (service.exitCode !== null) throw new Error("host service exited early")
  const ui = start(
    "vite",
    process.execPath,
    ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--strictPort", "--port", frontend],
    appDir,
    { ...env, VITE_OPENCODE_SERVER_HOST: "127.0.0.1", VITE_OPENCODE_SERVER_PORT: backend, VITE_SENTRY_DSN: "" },
  )
  await waitFor(url, "vite", 60_000)
  if (ui.exitCode !== null) throw new Error("vite exited early")
  progress(`services ready backend=${backend} frontend=${frontend}`)

  browser = await chromium.launch({ headless: !HEADED, ...(existsSync(chrome) ? { executablePath: chrome } : {}) })
  const context = await browser.newContext()
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:)/, (route) => route.abort())
  await context.addInitScript((dirs: unknown) => {
    const list = dirs as string[]
    if (!localStorage.getItem("opencode.global.dat:server"))
      localStorage.setItem(
        "opencode.global.dat:server",
        JSON.stringify({
          list: [],
          projects: { local: list.map((worktree) => ({ worktree, expanded: true, kind: "code" })) },
          lastProject: { local: list[0] },
        }),
      )
  }, [workspace])
  const page = await context.newPage()
  const records: Recorded[] = []
  const byRequest = new Map<PwRequest, Recorded>()
  page.on("request", (request) => {
    const target = new URL(request.url())
    if (target.origin !== api) return
    const record: Recorded = { method: request.method(), path: target.pathname, startedAt: Date.now() }
    records.push(record)
    byRequest.set(request, record)
  })
  page.on("requestfinished", (request) => {
    const record = byRequest.get(request)
    if (!record) return
    record.endedAt = Date.now()
    void request
      .response()
      .then((response) => {
        if (response) record.status = response.status()
      })
      .catch(() => {})
  })

  const openedAt = Date.now()
  await page.goto(url + "/make", { waitUntil: "domcontentloaded" })
  const input = page.locator('.ProseMirror[contenteditable="true"]:visible').first()
  await input.waitFor({ timeout: 60_000 })
  await page.getByText(path.basename(workspace), { exact: false }).first().waitFor({ timeout: 60_000 })
  const marker = path.join(env.XDG_CONFIG_HOME!, "octo", "node_modules", ".plugin-sdk-seed.json")
  for (let attempt = 0; attempt < 120; attempt++) {
    const seeded = JSON.parse(await readFile(marker, "utf8").catch(() => "{}")).pluginVersion
    if (typeof seeded === "string" && seeded.length > 0) break
    if (attempt === 119) throw new Error("plugin SDK seed marker never appeared")
    await delay(250)
  }
  progress("make page ready; submitting one real turn")
  await input.fill("bench polling " + id + " read input.txt")
  await input.press("Enter")
  await page.getByText("completed-" + id, { exact: true }).first().waitFor({ timeout: TURN_TIMEOUT_MS })
  const sessionUrl = page.url()
  if (!sessionUrl.includes("/make/ses_")) throw new Error("session url expected, got " + sessionUrl)
  const sessionID = new URL(sessionUrl).pathname.split("/").filter(Boolean).at(-1) ?? ""
  progress(`turn completed in ${sessionUrl}; settling ${WARMUP_SECONDS}s`)

  await delay(WARMUP_SECONDS * 1000)
  const windowStart = Date.now()
  const visibility = await page.evaluate(() => document.visibilityState)
  await delay(IDLE_SECONDS * 1000)
  const windowEnd = Date.now()
  const visibilityEnd = await page.evaluate(() => document.visibilityState)
  const idle = records.filter((row) => row.startedAt >= windowStart && row.startedAt < windowEnd)
  const before = records.filter((row) => row.startedAt < windowStart)
  progress(
    `idle ${IDLE_SECONDS}s: agent-instances=${idle.filter((row) => AGENT_INSTANCES.test(row.path)).length} all=${idle.length}`,
  )

  const git = (args: string[]) => {
    try {
      return execFileSync("git", args, { cwd: tree, encoding: "utf8" }).trim()
    } catch {
      return ""
    }
  }
  const version = (file: string) => (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version
  result = {
    schema: "octo-perf-bench/agent-polling/v1",
    label: LABEL,
    generatedAt: new Date().toISOString(),
    git: {
      head: git(["rev-parse", "HEAD"]),
      branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
      dirty: git(["status", "--porcelain=v1"]).length > 0,
      tree,
    },
    input: { idleSeconds: IDLE_SECONDS, warmupSeconds: WARMUP_SECONDS, page: "/make/<session>", turns: 1 },
    environment: {
      platform: `${process.platform}-${process.arch}`,
      node: process.version,
      bun: execFileSync(bun, ["--version"], { encoding: "utf8" }).trim(),
      stagedNode: execFileSync(stagedNode, ["-p", "process.versions.node"], { encoding: "utf8" }).trim(),
      dsh: version(path.resolve(dsh, "..", "..", "package.json")),
      pluginSdk: version(path.join(sdk, "plugin", "package.json")),
      playwright: playwrightVersion,
      chrome: existsSync(chrome) ? chrome : "playwright-bundled",
      headless: !HEADED,
      backend,
      frontend,
    },
    method: {
      layer: "浏览器层：真实宿主服务 + Vite 前端 + 页面内请求（Playwright request 事件）",
      counted: "GET /experimental/runtime/session/:id/agent-instances 的请求次数；同时给出全部 API 请求分布",
      window: `一轮真实 turn 完成并静置 ${WARMUP_SECONDS}s 后开始，统计 ${IDLE_SECONDS}s`,
      notes: [
        "轮询只在会话页（/make/<sessionID>）发生：入口没有 sessionID 时定时器直接返回。",
        "页面保持前台可见（visibilityState 记录在 idleWindow 里）；隐藏时两版都会跳过轮询。",
        "响应耗时是 request → requestfinished 的墙钟时间，仅作参考。",
        "component 是静态核对：源码声明的轮询间隔与生产挂载点；mountedInProduct=false 时页面实测必然为 0。",
      ],
    },
    session: { url: sessionUrl, sessionID, turnCompleted: true, modelRequests: modelRequests.length },
    component: componentFacts(),
    idleWindow: { visibility, visibilityEnd, ...summarize(idle, windowStart, (windowEnd - windowStart) / 1000) },
    beforeWindow: summarize(before, openedAt, (windowStart - openedAt) / 1000),
  }
} catch (error) {
  failure = error
  progress(`FAILED: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
} finally {
  for (const pid of groups) await stop(pid).catch((error) => progress(`stop ${pid} failed: ${String(error)}`))
  await browser?.close().catch(() => {})
  for (const fd of logs) closeSync(fd)
  await new Promise<void>((resolve) => stub.close(() => resolve()))
  if (!KEEP) await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
}

const payload = JSON.stringify(
  failure ? { schema: "octo-perf-bench/agent-polling/v1", label: LABEL, error: String(failure) } : result,
  null,
  2,
)
if (OUT) await writeFile(OUT, payload)
process.stdout.write(payload + "\n")
process.exit(failure ? 1 : 0)
