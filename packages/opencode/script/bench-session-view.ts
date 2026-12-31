#!/usr/bin/env bun
/**
 * 性能优化前后对比 · 会话读取热路径（服务层，真实 DSH）。
 *
 * 覆盖任务书第四节第 5–6 条里的五项耗时：
 *   1. 单会话打开 `getRuntimeSessionInfo`（N 个会话并存；warm / cold / stale 三种投影状态，
 *      另加「没有活 runtime」一种）
 *   2. 长会话历史首页 `pageRuntimeSessionMessages(limit)`（事件数 ≥ `--long-events`）
 *   3. 最早历史读取（游标翻到最早）
 *   4. 末尾消息（`limit: 1` 的尾页）
 *   5. 会话切换 A→B→A（每段 = info + 首页）
 * 另有两项辅助指标：长会话全量读、并存会话下的一次真实 prompt（`ensureLive`）。
 *
 * 同时做分页正确性核对：稀疏消息、大量工具事件、历史窗口翻倍、≥20000 事件、
 * 最早历史、末尾消息、跨页重复/遗漏、单行读与列表的字段一致性。
 *
 * 运行时搭建方式与 `test/runtime/service.integration.test.ts`、
 * `m13-perf.integration.test.ts` 一致：本地 stub 模型服务 + 隔离的 XDG / DB / DSH home
 * + 临时 workspace + 真实 DSH 子进程。不读写真实用户数据，不访问外网。
 *
 * 三个被测数据集（long / medium / sparse）全部由**真实 turn** 产生（stub 模型每轮发起
 * N 个 read 工具调用），不用 `control.migrate` 灌：migrate 会在同一毫秒内写入全部事件，
 * 而 `toWithParts` 的 `nextCreated` 会把同一毫秒内的行按窗口起点顺延 `created`，
 * 同一行在不同窗口里可能得到不同的 `created`，游标语义会失真（推断，未单独验证）。
 * 只有 N-4 个填充会话用 migrate（它们不参与分页，只让会话列表里并存 N 个会话）。
 *
 * 用法（packages/opencode 下，仓库钉住的 bun；不要从仓库根运行）：
 *   OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_NODE_BIN=<node24> \
 *     <bun> run script/bench-session-view.ts --label after --out /tmp/session-view.json
 * 冒烟：--sessions 5 --long-events 300 --medium-events 120 --sparse-events 150 --repeats 3
 */
import { createServer, type Server } from "node:http"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

// ── 参数 ──────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2)
const arg = (name: string, fallback: string) => {
  const index = argv.indexOf(name)
  return index === -1 ? fallback : (argv[index + 1] ?? fallback)
}
const num = (name: string, fallback: number) => {
  const value = Number(arg(name, String(fallback)))
  if (!Number.isFinite(value) || value < 0) throw new Error(`invalid ${name}`)
  return Math.floor(value)
}
const SESSIONS = Math.max(4, num("--sessions", 100))
const LONG_EVENTS = num("--long-events", 20_000)
const MEDIUM_EVENTS = num("--medium-events", 2_000)
const SPARSE_EVENTS = num("--sparse-events", 1_500)
const TOOLS_PER_TURN = num("--tools-per-turn", 20)
const SPARSE_TOOLS = num("--sparse-tools", 150)
const REPEATS = Math.max(1, num("--repeats", 30))
const WARMUP = num("--warmup", 2)
const PAGE_LIMIT = Math.max(1, num("--page-limit", 20))
const WALK_REPEATS = Math.max(1, num("--walk-repeats", 3))
const FULL_READ_REPEATS = Math.max(1, num("--full-read-repeats", 3))
const PROMPT_REPEATS = Math.max(1, num("--prompt-repeats", 5))
const NO_RUNTIME_REPEATS = Math.max(1, num("--noruntime-repeats", 5))
const MAX_WALK_PAGES = Math.max(1, num("--max-walk-pages", 5_000))
/** `rotate`（默认，轮转所有会话）/ `long`（固定打开长会话）/ `filler`（固定打开一个填充会话）。 */
const INFO_TARGET = arg("--info-target", "rotate")
const LABEL = arg("--label", process.env.OCTO_BENCH_LABEL ?? "")
const OUT = arg("--out", "")
const KEEP = argv.includes("--keep")
const SKIP_PROMPT = argv.includes("--skip-prompt")

const DSH_BIN = process.env.OCTO_DSH_BIN
if (!DSH_BIN) throw new Error("OCTO_DSH_BIN must be set (path to <dsh>/lib/bin.js)")
const NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
const PROVIDER = "octo-bench"
const MODEL = "bench-model"
const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..")
const SYNTHETIC_ROW = /^msg_tools_/

/**
 * 捆绑的 plugin SDK seed：优先显式环境变量；否则用本树的；本树没有（例如 worktree
 * 里没有构建产物）就退到主工作树。seed 无效会退回联网 npm 安装，不能落到那一步。
 */
function resolvePluginSdkDir() {
  if (process.env.OPENCODE_PLUGIN_SDK_DIR) return process.env.OPENCODE_PLUGIN_SDK_DIR
  const usable = (root: string) =>
    Bun.file(path.join(root, "packages", "desktop", "resources", "plugin-sdk", "plugin", "dist", "index.js")).size > 0
  if (usable(REPO_ROOT)) return path.join(REPO_ROOT, "packages", "desktop", "resources", "plugin-sdk")
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim()
    const main = path.dirname(common)
    if (usable(main)) return path.join(main, "packages", "desktop", "resources", "plugin-sdk")
  } catch {
    // 没有 git 信息时只能继续用本树路径。
  }
  return path.join(REPO_ROOT, "packages", "desktop", "resources", "plugin-sdk")
}

const progress = (message: string) => process.stderr.write(`[bench-session-view] ${message}\n`)
// 产品代码里有零散的 console.log（例如 auth.all）；stdout 只留给最终 JSON。
console.log = (...args: unknown[]) => process.stderr.write(`${args.map(String).join(" ")}\n`)
console.info = console.log
console.debug = console.log
const round = (value: number) => Math.round(value * 1000) / 1000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// ── 环境（必须在导入任何产品模块之前设置）──────────────────────────────────────
const root = await mkdtemp(path.join(os.tmpdir(), "octo-bench-sv-"))
const isolated = path.join(root, "isolated")
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
const workspace = path.join(root, "ws")
await mkdir(workspace, { recursive: true })
process.env.HOME = path.join(isolated, "home")
process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")
process.env.OPENCODE_RUNTIME = "dsh"
process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN
process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
process.env.OPENCODE_RUNTIME_PROFILE = "octo"
process.env.OPENCODE_RUNTIME_NODE_BIN = NODE_BIN
process.env.OPENCODE_RUNTIME_PROVIDER = PROVIDER
process.env.OPENCODE_RUNTIME_MODEL = MODEL
process.env.OCTO_DISABLE_MEMORY = "1"
process.env.OPENCODE_DISABLE_MODELS_FETCH = "1"
process.env.OPENCODE_DISABLE_AUTOUPDATE = "1"
process.env.OPENCODE_DISABLE_DEFAULT_PLUGINS = "1"
process.env.OPENCODE_PLUGIN_SDK_DIR = resolvePluginSdkDir()

// ── stub 模型服务：每轮先发 N 个 read 工具调用，工具结果回来后再给最终文本 ───────
const probeFiles = Math.max(1, Math.min(400, Math.max(TOOLS_PER_TURN, SPARSE_TOOLS)))
for (let index = 0; index < probeFiles; index++) {
  await writeFile(path.join(workspace, `probe-${index}.txt`), `probe-${index}\n`)
}
const upstream = { requests: 0, bytes: 0 }
const textOf = (message: unknown) => {
  const value = (message ?? {}) as { content?: unknown }
  if (typeof value.content === "string") return value.content
  if (!Array.isArray(value.content)) return ""
  return value.content
    .map((block) => {
      const item = (block ?? {}) as { type?: string; text?: unknown }
      return item.type === "text" || item.type === undefined ? String(item.text ?? "") : ""
    })
    .join("\n")
}
const stub: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const raw = Buffer.concat(chunks).toString("utf8")
  upstream.requests += 1
  upstream.bytes += Buffer.byteLength(raw)
  let body: { messages?: Array<Record<string, unknown>> } = {}
  try {
    body = raw.length > 0 ? (JSON.parse(raw) as typeof body) : {}
  } catch {
    body = {}
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
  const messages = Array.isArray(body.messages) ? body.messages : []
  // DSH 可能在用户文本前后注入上下文消息，所以倒序找最后一条带本基准标记的用户消息。
  const prompt = [...messages]
    .reverse()
    .filter((message) => message.role === "user")
    .map(textOf)
    .find((text) => /bench (turn|sparse|prompt) \d+/.test(text))
  // 辅助请求（标题生成等）一律直接给文本，不发工具调用。
  const aux =
    raw.includes("Generate the session title") ||
    raw.includes("Update the session title") ||
    raw.includes("按系统提示的规则提取上述对话中的记忆")
  const kind = aux || prompt === undefined ? undefined : /bench (turn|sparse|prompt) (\d+)/.exec(prompt)
  const turn = kind?.[2]
  const tools = !kind ? 0 : kind[1] === "sparse" ? SPARSE_TOOLS : kind[1] === "turn" ? TOOLS_PER_TURN : 0
  const settled =
    turn !== undefined &&
    messages.some((message) => message.role === "tool" && String(message.tool_call_id ?? "").startsWith(`call_t${turn}_`))
  if (turn === undefined || tools === 0 || settled) {
    send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "bench ok" } }] })
    send({
      id: "c",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    })
    res.write("data: [DONE]\n\n")
    res.end()
    return
  }
  send({
    id: "c",
    object: "chat.completion.chunk",
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: Array.from({ length: tools }, (_, index) => ({
            index,
            id: `call_t${turn}_${index}`,
            type: "function",
            function: {
              name: "read",
              arguments: JSON.stringify({ file_path: path.join(workspace, `probe-${index % probeFiles}.txt`) }),
            },
          })),
        },
      },
    ],
  })
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
  res.write("data: [DONE]\n\n")
  res.end()
})
await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
const stubPort = (stub.address() as { port: number }).port

await writeFile(
  path.join(workspace, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    model: `${PROVIDER}/${MODEL}`,
    small_model: `${PROVIDER}/${MODEL}`,
    mcp: Object.fromEntries(["octo-d2c", "uxr-tool", "pixso"].map((name) => [name, { enabled: false }])),
    enabled_providers: [PROVIDER],
    permission: { bash: "allow" },
    provider: {
      [PROVIDER]: {
        npm: "@ai-sdk/openai-compatible",
        name: "Octo Bench",
        options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "bench-key" },
        models: {
          // 显式放大上下文窗口：避免真实 turn 累积历史时触发 DSH 压缩（压缩会改写历史）。
          [MODEL]: { name: "Bench Model", limit: { context: 4_000_000, output: 32_000 } },
        },
      },
    },
  }),
)
try {
  execFileSync("git", ["init", "-q"], { cwd: workspace, stdio: "ignore" })
} catch {
  // 没有 git 也能跑：resolveProjectID 会回退到全局项目。
}
process.chdir(workspace)

const Log = await import("@opencode-ai/core/util/log")
await Log.init({ print: true, level: "ERROR" })

const { getRuntime, runtimesForDirectory, runtimeStatus, stopRuntime, stopRuntimeEntry } = await import(
  "../src/runtime/service"
)
const {
  createRuntimeSession,
  getRuntimeSessionInfo,
  getRuntimeSessionMessages,
  listRuntimeSessionInfos,
  pageRuntimeSessionMessages,
  pinRuntimeSession,
} = await import("../src/runtime/session-view")
const { RuntimeSessionMap } = await import("../src/runtime/session-map")
const { getProjection, refreshSessionProjection, removeProjection } = await import("../src/runtime/read-model")
const { RuntimeSessionProjectionTable } = await import("../src/runtime/read-model.sql")
const { Database } = await import("../src/storage/db")
const { eq } = await import("drizzle-orm")

// ── 类型与工具 ────────────────────────────────────────────────────────────────
type Row = {
  info: { id: string; role: string; time: { created: number } }
  parts: Array<{ type?: string; tool?: string; state?: { status?: string } }>
}
type Probe = {
  eventsCalls: number
  eventsRead: number
  listCalls: number
  listPages: number
  stateCalls: number
}
const newProbe = (): Probe => ({ eventsCalls: 0, eventsRead: 0, listCalls: 0, listPages: 0, stateCalls: 0 })
let active: Probe | undefined

/** 给控制面挂计数探针（只在本进程内包装实例方法，不改产品代码）。 */
function instrument(control: unknown) {
  const target = control as {
    events: (sessionId: string, fromSeq?: number, limit?: number) => Promise<{ events: unknown[] }>
    listSessions: (cursor?: string) => Promise<unknown>
    listAllSessions: (cursor?: string) => Promise<unknown[]>
    state: (sessionId: string) => Promise<unknown>
  }
  const events = target.events.bind(target)
  const listSessions = target.listSessions.bind(target)
  const listAllSessions = target.listAllSessions.bind(target)
  const state = target.state.bind(target)
  target.events = async (sessionId, fromSeq, limit) => {
    const page = await events(sessionId, fromSeq, limit)
    if (active) {
      active.eventsCalls += 1
      active.eventsRead += page.events?.length ?? 0
    }
    return page
  }
  target.listSessions = async (cursor) => {
    if (active) active.listPages += 1
    return listSessions(cursor)
  }
  target.listAllSessions = async (cursor) => {
    if (active) active.listCalls += 1
    return listAllSessions(cursor)
  }
  target.state = async (sessionId) => {
    if (active) active.stateCalls += 1
    return state(sessionId)
  }
}

const quantile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0
function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b)
  return {
    n: samples.length,
    medianMs: round(quantile(sorted, 50)),
    p95Ms: round(quantile(sorted, 95)),
    minMs: round(sorted[0] ?? 0),
    maxMs: round(sorted.at(-1) ?? 0),
    meanMs: round(samples.reduce((sum, value) => sum + value, 0) / Math.max(1, samples.length)),
    samplesMs: samples.map(round),
  }
}
function probeSummary(probes: Probe[]) {
  const total = probes.reduce(
    (sum, probe) => ({
      eventsCalls: sum.eventsCalls + probe.eventsCalls,
      eventsRead: sum.eventsRead + probe.eventsRead,
      listCalls: sum.listCalls + probe.listCalls,
      listPages: sum.listPages + probe.listPages,
      stateCalls: sum.stateCalls + probe.stateCalls,
    }),
    newProbe(),
  )
  const per = (value: number) => round(value / Math.max(1, probes.length))
  return {
    eventsCalls: per(total.eventsCalls),
    eventsRead: per(total.eventsRead),
    listCalls: per(total.listCalls),
    listPages: per(total.listPages),
    stateCalls: per(total.stateCalls),
  }
}

/** 重复测量：prepare 不计时、探针关闭；run 计时、探针打开。 */
async function measure(
  repeats: number,
  warmup: number,
  prepare: (index: number) => Promise<void>,
  run: (index: number) => Promise<unknown>,
) {
  for (let index = 0; index < warmup; index++) {
    await prepare(-1)
    await run(-1)
  }
  const samples: number[] = []
  const probes: Probe[] = []
  for (let index = 0; index < repeats; index++) {
    await prepare(index)
    const probe = newProbe()
    active = probe
    const started = performance.now()
    try {
      await run(index)
      samples.push(performance.now() - started)
    } finally {
      active = undefined
    }
    probes.push(probe)
  }
  return { ...stats(samples), controlPlanePerSample: probeSummary(probes) }
}

const order = (a: Row, b: Row) => a.info.time.created - b.info.time.created || a.info.id.localeCompare(b.info.id)
const ids = (rows: Row[]) => rows.map((row) => row.info.id)
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`
  }
  return JSON.stringify(value ?? null)
}
async function pooled<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>) {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++]
        if (item !== undefined) await worker(item)
      }
    }),
  )
}

type Check = { name: string; ok: boolean; detail: string }
const checks: Check[] = []
const observations: Array<{ name: string; value: unknown; note: string }> = []
const check = (name: string, ok: boolean, detail: string) => {
  checks.push({ name, ok, detail })
  progress(`check ${ok ? "ok  " : "FAIL"} ${name}: ${detail}`)
}

// ── 主流程 ────────────────────────────────────────────────────────────────────
const startedAt = performance.now()
let runtime: Awaited<ReturnType<typeof getRuntime>> | undefined
let failure: unknown
const result: Record<string, unknown> = {}
try {
  progress(`starting DSH runtime (${DSH_BIN})`)
  runtime = await getRuntime(workspace, { provider: PROVIDER, model: MODEL })
  instrument(runtime.control)
  let control = runtime.control
  progress(`runtime ready pid=${runtime.pid ?? "?"}`)

  const mappingOf = (id: string) => {
    const mapping = RuntimeSessionMap.get(id)
    if (!mapping) throw new Error(`no mapping for ${id}`)
    return mapping
  }
  const refresh = (id: string) => {
    const mapping = mappingOf(id)
    return refreshSessionProjection(control, {
      dshSessionID: mapping.dshSessionID,
      octoSessionID: mapping.octoSessionID,
      directory: mapping.directory,
      ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
      migrated: mapping.migrated,
      createdAt: mapping.createdAt,
    })
  }

  /** 用真实 turn 把一个产品会话灌到目标事件数。 */
  const seed = async (title: string, prefix: string, targetEvents: number) => {
    const created = await createRuntimeSession({ directory: workspace, title })
    const id = String(created.id)
    const began = performance.now()
    let turns = 0
    let events = 0
    const maxTurns = Math.ceil(targetEvents / 5) + 200
    while (events < targetEvents) {
      await runtime!.submit(id, [{ type: "text", text: `${prefix} ${turns}` }])
      await runtime!.wait(id)
      turns += 1
      events = (await refresh(id)).lastSeq
      if (turns % 25 === 0) progress(`${title}: ${turns} turns, ${events} events`)
      if (turns > maxTurns) throw new Error(`${title}: gave up after ${turns} turns at ${events} events`)
    }
    const projection = getProjection(id)
    progress(`${title}: seeded ${turns} turns / ${events} events in ${round(performance.now() - began)}ms`)
    return {
      id,
      title,
      turns,
      events,
      projectedMessageEvents: projection?.messageCount ?? 0,
      toolCalls: projection?.toolCallCount ?? 0,
      seedMs: round(performance.now() - began),
    }
  }

  // 1) 填充会话：N-4 个 migrate 进来的小会话，让 DSH 列表与产品映射里并存 N 个会话。
  const fillerCount = SESSIONS - 4
  const fillerIDs: string[] = []
  const fillerBegan = performance.now()
  for (let index = 0; index < fillerCount; index++) {
    const id = `ses_bench_filler_${index}`
    const messages = Array.from({ length: 3 }, (_, turn) => [
      {
        info: { id: `msg_u_${index}_${turn}`, role: "user", time: { created: turn * 2 } },
        parts: [{ id: `prt_u_${index}_${turn}`, type: "text", text: `filler ${index} turn ${turn}` }],
      },
      {
        info: {
          id: `msg_a_${index}_${turn}`,
          role: "assistant",
          time: { created: turn * 2 + 1 },
          providerID: PROVIDER,
          modelID: MODEL,
        },
        parts: [{ id: `prt_a_${index}_${turn}`, type: "text", text: `filler ${index} answer ${turn}` }],
      },
    ]).flat()
    const migrated = await control.migrate({ id, directory: workspace, createdAt: 1 }, messages)
    RuntimeSessionMap.upsert({
      dshSessionID: migrated.sessionId,
      octoSessionID: id,
      directory: workspace,
      createdAt: 1,
      migrated: true,
      materialized: true,
    })
    fillerIDs.push(id)
  }
  const fillerMs = round(performance.now() - fillerBegan)
  progress(`fillers: ${fillerCount} sessions in ${fillerMs}ms`)

  // 2) 三个真实数据集 + 一个 prompt 专用会话。
  const medium = await seed("bench medium", "bench turn", MEDIUM_EVENTS)
  const long = await seed("bench long", "bench turn", LONG_EVENTS)
  const sparse = await seed("bench sparse", "bench sparse", SPARSE_EVENTS)
  const promptSession = await seed("bench prompt", "bench prompt", 1)

  const allSessions = [long.id, medium.id, sparse.id, promptSession.id, ...fillerIDs]
  const listed = await listRuntimeSessionInfos({ directory: workspace })
  progress(`listed ${listed.length} sessions (expected ${allSessions.length})`)

  // 3) 参照：全量读（正确性基准）。
  const reference = async (id: string) => ((await getRuntimeSessionMessages(id)) ?? []).slice().sort(order)
  const longRows = await reference(long.id)
  const mediumRows = await reference(medium.id)
  const sparseRows = await reference(sparse.id)
  progress(`reference rows: long=${longRows.length} medium=${mediumRows.length} sparse=${sparseRows.length}`)

  const dataset = {
    long: { ...long, referenceRows: longRows.length },
    medium: { ...medium, referenceRows: mediumRows.length },
    sparse: { ...sparse, referenceRows: sparseRows.length },
    prompt: promptSession,
    fillers: { count: fillerCount, eventsEach: 3, seedMs: fillerMs },
    coexistingSessions: listed.length,
  }

  // ── 指标 1：单会话打开（getRuntimeSessionInfo，N 会话并存）──────────────────
  const refreshAll = () =>
    pooled(allSessions, 4, async (id) => {
      await refresh(id)
    })
  const dropAll = async () => {
    for (const id of allSessions) removeProjection(id)
  }
  const staleAll = async () => {
    const past = Date.now() - 60_000
    for (const id of allSessions) {
      Database.use((db) =>
        db
          .update(RuntimeSessionProjectionTable)
          .set({ updated_at: 1, refreshed_at: past })
          .where(eq(RuntimeSessionProjectionTable.dsh_session_id, id))
          .run(),
      )
    }
  }
  const target = (index: number) =>
    INFO_TARGET === "long"
      ? long.id
      : INFO_TARGET === "filler"
        ? (fillerIDs[0] ?? long.id)
        : allSessions[Math.abs(index) % allSessions.length]!
  const openInfo = async (id: string) => {
    const info = await getRuntimeSessionInfo(id)
    if (!info) throw new Error(`getRuntimeSessionInfo(${id}) answered undefined`)
    return info
  }
  progress("measuring sessionInfo (warm / cold / stale)")
  const sessionInfoWarm = await measure(REPEATS, WARMUP, refreshAll, (index) => openInfo(target(index)))
  const sessionInfoCold = await measure(REPEATS, WARMUP, dropAll, (index) => openInfo(target(index)))
  const sessionInfoStale = await measure(REPEATS, WARMUP, staleAll, (index) => openInfo(target(index)))
  await refreshAll()

  // ── 指标 2/4：长会话首页与末尾消息 ─────────────────────────────────────────
  const firstPage = (id: string, limit: number) => pageRuntimeSessionMessages(id, { limit })
  progress("measuring long first page / tail message")
  const longFirstPage = await measure(REPEATS, WARMUP, async () => {}, () => firstPage(long.id, PAGE_LIMIT))
  const tailMessage = await measure(REPEATS, WARMUP, async () => {}, () => firstPage(long.id, 1))
  const longFullRead = await measure(FULL_READ_REPEATS, 0, async () => {}, () => getRuntimeSessionMessages(long.id))

  // ── 指标 3：最早历史读取（游标翻到最早）────────────────────────────────────
  const walk = async (id: string, limit: number) => {
    const pageMs: number[] = []
    const seen: string[] = []
    let synthetic = 0
    let cursor: string | undefined
    let pages = 0
    let truncated = false
    const probe = newProbe()
    active = probe
    const began = performance.now()
    try {
      while (pages < MAX_WALK_PAGES) {
        const pageStarted = performance.now()
        const page = await pageRuntimeSessionMessages(id, { limit, before: cursor })
        pageMs.push(performance.now() - pageStarted)
        if (!page) throw new Error(`pageRuntimeSessionMessages(${id}) answered undefined`)
        pages += 1
        for (const row of page.items as Row[]) {
          if (SYNTHETIC_ROW.test(row.info.id)) synthetic += 1
          seen.push(row.info.id)
        }
        cursor = page.cursor
        if (!cursor) break
      }
      if (cursor) truncated = true
    } finally {
      active = undefined
    }
    return { pages, totalMs: performance.now() - began, pageMs, seen, synthetic, truncated, probe }
  }
  const compare = (full: Row[], walked: Awaited<ReturnType<typeof walk>>) => {
    const seenSet = new Set(walked.seen)
    const fullIDs = ids(full)
    const fullSet = new Set(fullIDs)
    const real = walked.seen.filter((id) => !SYNTHETIC_ROW.test(id))
    const duplicates = [...new Set(real.filter((id, index) => real.indexOf(id) !== index))]
    const extras = [...new Set(real.filter((id) => !fullSet.has(id)))]
    const oldest = full.find((row) => seenSet.has(row.info.id))
    const oldestIndex = oldest ? full.indexOf(oldest) : -1
    const expected = oldestIndex === -1 ? [] : fullIDs.slice(oldestIndex)
    const missing = expected.filter((id) => !seenSet.has(id))
    return {
      pages: walked.pages,
      rowsSeen: real.length,
      syntheticBoundaryRows: walked.synthetic,
      duplicates: duplicates.length,
      extras: extras.length,
      missing: missing.length,
      reachedEarliest: full.length > 0 && seenSet.has(fullIDs[0]!),
      coveredRows: expected.length,
      totalRows: full.length,
      truncatedByPageCap: walked.truncated,
      sample: {
        ...(duplicates[0] === undefined ? {} : { firstDuplicate: duplicates[0] }),
        ...(missing[0] === undefined ? {} : { firstMissing: missing[0] }),
        ...(extras[0] === undefined ? {} : { firstExtra: extras[0] }),
        ...(oldest === undefined ? {} : { oldestSeen: oldest.info.id }),
        ...(full[0] === undefined ? {} : { earliest: full[0]!.info.id }),
      },
    }
  }
  const walkMetric = async (id: string, full: Row[]) => {
    const totals: number[] = []
    const perPage: number[] = []
    const probes: Probe[] = []
    let last: ReturnType<typeof compare> | undefined
    for (let index = 0; index < WALK_REPEATS; index++) {
      const walked = await walk(id, PAGE_LIMIT)
      totals.push(walked.totalMs)
      perPage.push(...walked.pageMs)
      probes.push(walked.probe)
      last = compare(full, walked)
    }
    return {
      total: stats(totals),
      perPage: stats(perPage),
      controlPlanePerWalk: probeSummary(probes),
      result: last!,
    }
  }
  progress("walking cursor to the earliest (medium / long)")
  const mediumWalk = await walkMetric(medium.id, mediumRows)
  const longWalk = await walkMetric(long.id, longRows)

  // ── 指标 5：会话切换 A→B→A（每段 = info + 首页）──────────────────────────────
  progress("measuring session switch A→B→A")
  const switchLegs: number[] = []
  const switchRounds: number[] = []
  const switchProbes: Probe[] = []
  for (let index = 0; index < WARMUP; index++) {
    await refreshAll()
    for (const id of [long.id, medium.id, long.id]) {
      await openInfo(id)
      await firstPage(id, PAGE_LIMIT)
    }
  }
  for (let index = 0; index < REPEATS; index++) {
    await refreshAll()
    const probe = newProbe()
    active = probe
    const began = performance.now()
    try {
      const marks: number[] = []
      for (const id of [long.id, medium.id, long.id]) {
        await openInfo(id)
        await firstPage(id, PAGE_LIMIT)
        marks.push(performance.now())
      }
      switchLegs.push(marks[0]! - began, marks[1]! - marks[0]!, marks[2]! - marks[1]!)
      switchRounds.push(marks[2]! - began)
    } finally {
      active = undefined
    }
    switchProbes.push(probe)
  }

  // ── 辅助指标：并存会话下的一次真实 prompt（adapter.ensureLive）──────────────
  let promptMetric: Record<string, unknown> | undefined
  if (!SKIP_PROMPT) {
    progress("measuring prompt with coexisting sessions")
    promptMetric = await measure(
      PROMPT_REPEATS,
      1,
      async () => {},
      async (index) => {
        await runtime!.submit(promptSession.id, [{ type: "text", text: `bench prompt ${index}` }])
        await runtime!.wait(promptSession.id)
      },
    )
  }

  // ── 指标 1b：没有活 runtime 时的单会话打开 ─────────────────────────────────
  // 优化后单行读只用映射 + 投影，不拉起 DSH 子进程；优化前会经列表路径
  // `await getRuntime(directory)` 同步启动一个子进程。每个样本前停掉全部活 runtime
  // （用 stopRuntimeEntry：stopRuntime 会把工作区记成「操作员已停止」，后续隐式启动会被拒绝）。
  progress("measuring sessionInfo without a live runtime")
  const stopAllLive = async () => {
    for (const live of runtimesForDirectory(workspace)) await stopRuntimeEntry(workspace, live)
  }
  await refreshAll()
  const sessionInfoNoLiveRuntime = await measure(NO_RUNTIME_REPEATS, 0, stopAllLive, (index) =>
    openInfo(target(index)),
  )
  const runtimeStartedByRead = runtimeStatus().started
  await stopAllLive()
  runtime = await getRuntime(workspace, { provider: PROVIDER, model: MODEL })
  instrument(runtime.control)
  control = runtime.control
  await refreshAll()
  observations.push({
    name: "noLiveRuntimeRead",
    value: { runtimeStartedByRead, dshPidAfterRead: runtimeStatus().pid },
    note: "优化前单行读在没有活 runtime 时会同步拉起 DSH 子进程（runtimeStartedByRead=true）；优化后不拉起。",
  })

  // ── 正确性核对 ──────────────────────────────────────────────────────────────
  const pageOf = async (id: string, limit: number) => {
    const probe = newProbe()
    active = probe
    try {
      return { page: (await pageRuntimeSessionMessages(id, { limit }))!, probe }
    } finally {
      active = undefined
    }
  }
  const expectNewest = (name: string, full: Row[], page: { items: Row[]; cursor?: string }) => {
    const expected = ids(full.slice(-Math.min(PAGE_LIMIT, full.length)))
    const actual = ids(page.items.slice().sort(order))
    check(
      `${name}: first page is the newest ${expected.length} rows`,
      expected.length === actual.length && expected.every((id, index) => id === actual[index]),
      `expected ${expected.length} rows, got ${actual.length}${actual[0] === expected[0] ? "" : ` (first ${actual[0]} vs ${expected[0]})`}`,
    )
  }

  const longPage = await pageOf(long.id, PAGE_LIMIT)
  expectNewest("long", longRows, longPage.page as { items: Row[]; cursor?: string })
  const mediumPage = await pageOf(medium.id, PAGE_LIMIT)
  expectNewest("medium", mediumRows, mediumPage.page as { items: Row[]; cursor?: string })
  const sparsePage = await pageOf(sparse.id, PAGE_LIMIT)
  expectNewest("sparse", sparseRows, sparsePage.page as { items: Row[]; cursor?: string })

  const tail = await pageOf(long.id, 1)
  const newest = longRows.at(-1)
  check(
    "tail: limit=1 answers the newest message",
    tail.page.items.length === 1 && tail.page.items[0]?.info.id === newest?.info.id,
    `tail=${tail.page.items[0]?.info.id ?? "none"} newest=${newest?.info.id ?? "none"}`,
  )

  check(
    "long session has the requested event count",
    long.events >= LONG_EVENTS,
    `events=${long.events} (target ${LONG_EVENTS})`,
  )
  if (LONG_EVENTS >= 20_000) {
    check("long session has >= 20000 events", long.events >= 20_000, `events=${long.events}`)
  } else {
    observations.push({
      name: "longEventsBelow20000",
      value: long.events,
      note: "本次运行按冒烟规模执行，未覆盖 ≥20000 事件；完整规模由 --long-events 20000 覆盖。",
    })
  }

  const toolParts = (rows: Row[]) =>
    rows.flatMap((row) => row.parts.filter((part) => part.type === "tool" && part.state?.status === "completed"))
  const longPageTools = toolParts(longPage.page.items as Row[]).length
  check(
    "many tool events: tool results are attached to their assistant rows",
    long.toolCalls > 0 && longPageTools > 0 && toolParts(longRows).length === long.toolCalls,
    `projection toolCalls=${long.toolCalls}, full read tool parts=${toolParts(longRows).length}, first page tool parts=${longPageTools}`,
  )

  check(
    "sparse messages: every row is returned and no cursor is offered",
    sparseRows.length <= PAGE_LIMIT &&
      sparsePage.page.cursor === undefined &&
      ids(sparseRows).join(",") === ids((sparsePage.page.items as Row[]).slice().sort(order)).join(","),
    `rows=${sparseRows.length}, events=${sparse.events}, cursor=${sparsePage.page.cursor ?? "none"}`,
  )
  observations.push({
    name: "windowDoubling",
    value: {
      sparse: { eventsCalls: sparsePage.probe.eventsCalls, eventsRead: sparsePage.probe.eventsRead },
      long: { eventsCalls: longPage.probe.eventsCalls, eventsRead: longPage.probe.eventsRead },
      medium: { eventsCalls: mediumPage.probe.eventsCalls, eventsRead: mediumPage.probe.eventsRead },
    },
    note: "首页读取时控制面 events 调用次数与读到的事件数；sparse 行数 ≤ limit 时窗口必须翻倍到 seq 0。",
  })
  check(
    "history window doubling terminates at seq 0 with the whole sparse history",
    sparsePage.probe.eventsCalls >= 1 && sparsePage.probe.eventsRead >= sparse.events,
    `eventsCalls=${sparsePage.probe.eventsCalls}, eventsRead=${sparsePage.probe.eventsRead}, events=${sparse.events}`,
  )

  check(
    "cursor walk (medium): no duplicates, no omissions, reaches the earliest row",
    mediumWalk.result.duplicates === 0 &&
      mediumWalk.result.missing === 0 &&
      mediumWalk.result.extras === 0 &&
      mediumWalk.result.reachedEarliest &&
      !mediumWalk.result.truncatedByPageCap,
    JSON.stringify(mediumWalk.result),
  )
  check(
    "cursor walk (long): no duplicates and no omissions inside the covered range",
    longWalk.result.duplicates === 0 && longWalk.result.missing === 0 && longWalk.result.extras === 0,
    JSON.stringify(longWalk.result),
  )
  observations.push({
    name: "longEarliestReachable",
    value: {
      reachedEarliest: longWalk.result.reachedEarliest,
      coveredRows: longWalk.result.coveredRows,
      totalRows: longWalk.result.totalRows,
      pages: longWalk.result.pages,
      syntheticBoundaryRows: longWalk.result.syntheticBoundaryRows,
    },
    note:
      "游标页的窗口固定为尾部 max(5000, limit*8) 个事件（前后版本一致）。limit=20 时窗口为 5000 事件，" +
      "事件数超过窗口的长会话翻不到最早一页：最后一页 more=false，界面会认为没有更早的消息。" +
      "这是尾窗设计的既有边界，不是本次优化引入的回归；完整规模（≥20000 事件）会在这里给出实测值。",
  })
  if (!longWalk.result.reachedEarliest) {
    observations.push({
      name: "longCursorWalkStopsAtWindowBoundary",
      value: longWalk.result.sample,
      note: "游标走到尾窗下界即结束；未覆盖的行数 = totalRows - coveredRows。",
    })
  }

  // 事件桥会在 turn 结束后异步刷新投影；等它落定再比字段，避免把时间差算成字段差异。
  await sleep(1_500)
  await refreshAll()
  const infos = await listRuntimeSessionInfos({ directory: workspace, archived: true })
  const parityTargets = [long.id, medium.id, sparse.id, promptSession.id, ...fillerIDs.slice(0, 3)]
  const parity: string[] = []
  const firstDifference = (a: unknown, b: unknown, at = ""): string | undefined => {
    if (stable(a) === stable(b)) return undefined
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return `${at || "<root>"}: ${stable(a)} != ${stable(b)}`
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    for (const key of keys) {
      const found = firstDifference((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${at}.${key}`)
      if (found) return found
    }
    return `${at || "<root>"}: ${stable(a)} != ${stable(b)}`
  }
  for (const id of parityTargets) {
    let difference: string | undefined = "not compared"
    for (let attempt = 0; attempt < 3; attempt++) {
      const single = await getRuntimeSessionInfo(id)
      const rows = attempt === 0 ? infos : await listRuntimeSessionInfos({ directory: workspace, archived: true })
      difference = firstDifference(single, rows.find((info) => String(info.id) === id))
      if (!difference) break
      await sleep(500)
      await refresh(id)
    }
    if (difference) parity.push(`${id} ${difference}`)
  }
  check(
    "single-row read equals the list row field by field",
    parity.length === 0,
    parity.length === 0 ? `compared ${parityTargets.length} sessions` : `mismatch: ${parity.join(" | ")}`,
  )
  await pinRuntimeSession(medium.id, true)
  const pinned = await getRuntimeSessionInfo(medium.id)
  await pinRuntimeSession(medium.id, false)
  const unpinned = await getRuntimeSessionInfo(medium.id)
  check(
    "single-row read carries product metadata (pin)",
    pinned?.pinned === true && unpinned?.pinned === false,
    `pinned=${String(pinned?.pinned)} unpinned=${String(unpinned?.pinned)}`,
  )

  const git = (args: string[]) => {
    try {
      return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim()
    } catch {
      return ""
    }
  }
  const dshVersion = JSON.parse(await readFile(path.resolve(DSH_BIN, "..", "..", "package.json"), "utf8")).version
  const nodeVersion = execFileSync(NODE_BIN, ["-p", "process.versions.node"], { encoding: "utf8" }).trim()

  Object.assign(result, {
    schema: "octo-perf-bench/session-view/v1",
    label: LABEL,
    generatedAt: new Date().toISOString(),
    git: {
      head: git(["rev-parse", "HEAD"]),
      branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
      dirty: git(["status", "--porcelain=v1"]).length > 0,
      tree: REPO_ROOT,
    },
    input: {
      sessions: SESSIONS,
      longEvents: LONG_EVENTS,
      mediumEvents: MEDIUM_EVENTS,
      sparseEvents: SPARSE_EVENTS,
      toolsPerTurn: TOOLS_PER_TURN,
      sparseToolsPerTurn: SPARSE_TOOLS,
      pageLimit: PAGE_LIMIT,
      repeats: REPEATS,
      warmup: WARMUP,
      infoTarget: INFO_TARGET,
      walkRepeats: WALK_REPEATS,
      fullReadRepeats: FULL_READ_REPEATS,
      promptRepeats: SKIP_PROMPT ? 0 : PROMPT_REPEATS,
      noRuntimeRepeats: NO_RUNTIME_REPEATS,
    },
    environment: {
      platform: `${process.platform}-${process.arch}`,
      os: `${os.type()} ${os.release()}`,
      cpu: os.cpus()[0]?.model ?? "unknown",
      cpus: os.cpus().length,
      bun: Bun.version,
      node: nodeVersion,
      dsh: dshVersion,
      dshBin: DSH_BIN,
      nodeBin: NODE_BIN,
      profile: process.env.OPENCODE_RUNTIME_PROFILE,
      dshPid: runtime.pid,
      runtimeStarted: runtimeStatus().started,
    },
    method: {
      layer: "服务层（packages/opencode/src/runtime/session-view.ts / adapter.ts），不含 HTTP 路由、浏览器与渲染",
      timer: "performance.now() 包裹一次 await 完成的调用",
      statistics: "每个指标重复 repeats 次（前置 warmup 次不计入），报告中位数 / P95 / min / max / 全部样本",
      dataset:
        "真实 turn 灌入：stub 模型每轮发起 toolsPerTurn 个 read 工具调用，事件时间戳为 DSH 真实写入时间；" +
        "填充会话用 control.migrate（3 轮）",
      probe: "控制面 events / listSessions / listAllSessions / state 的调用次数与读到的事件数（进程内包装实例方法）",
      variants: {
        sessionInfoWarm: "每个样本前把全部会话的投影刷新一遍（5s 新鲜窗口内）",
        sessionInfoCold: "每个样本前删除全部会话的投影行",
        sessionInfoStale: "每个样本前把全部投影行改成 updated_at=1、refreshed_at=60s 前（落后 DSH 且超出新鲜窗口）",
        sessionInfoNoLiveRuntime: "每个样本前刷新全部投影并 stopRuntime()，测量没有活 runtime 时的单行读",
      },
      notes: [
        "sessionInfo 的目标会话按 --info-target 选取（默认轮转 allSessions[i % N]）。",
        "earliestCursorWalk 在 medium 与 long 两个会话上各走 walkRepeats 次；perPage 是所有页的样本。",
        "sessionSwitch 每轮 A→B→A 三段，每段 = getRuntimeSessionInfo + pageRuntimeSessionMessages(limit)。",
        "prompt 指标包含 DSH 整轮耗时（stub 模型），只用于观察 ensureLive 的控制面调用差异。",
      ],
    },
    dataset,
    metrics: {
      sessionInfoWarm,
      sessionInfoCold,
      sessionInfoStale,
      sessionInfoNoLiveRuntime,
      longFirstPage,
      tailMessage,
      earliestCursorWalk: { medium: mediumWalk, long: longWalk },
      sessionSwitch: {
        leg: stats(switchLegs),
        round: stats(switchRounds),
        controlPlanePerRound: probeSummary(switchProbes),
      },
      longFullRead,
      ...(promptMetric === undefined ? {} : { promptWithCoexistingSessions: promptMetric }),
    },
    correctness: {
      checks,
      observations,
      allPassed: checks.every((entry) => entry.ok),
    },
    timing: {
      totalMs: round(performance.now() - startedAt),
      upstreamModelRequests: upstream.requests,
      upstreamRequestBytes: upstream.bytes,
    },
  })
} catch (error) {
  failure = error
  progress(`FAILED: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
} finally {
  await stopRuntime().catch(() => {})
  await new Promise<void>((resolve) => stub.close(() => resolve()))
  if (!KEEP) await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
}

if (failure) {
  console.log(JSON.stringify({ schema: "octo-perf-bench/session-view/v1", label: LABEL, error: String(failure) }, null, 2))
  process.exit(1)
}
const payload = JSON.stringify(result, null, 2)
if (OUT) await writeFile(OUT, payload)
console.log(payload)
process.exit((result.correctness as { allPassed: boolean }).allPassed ? 0 : 1)
