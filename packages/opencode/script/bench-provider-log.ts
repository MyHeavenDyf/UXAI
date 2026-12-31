#!/usr/bin/env bun
/**
 * 性能优化前后对比 · 一次大模型请求在 `OPENCODE_FETCH_DEBUG=1` 下写入的诊断日志体积。
 *
 * 被测代码路径：`packages/opencode/src/provider/provider.ts` 里 `resolveSDK` 注入的
 * `options["fetch"]` 包装器（fetch-debug 诊断块）：
 *   - 优化前：`fetchDebug` 常开，`describeInit` 把整个请求体写进 `body_preview`
 *     （单行日志可达 MB 级），并捕获 `caller_stack`；
 *   - 优化后：诊断默认关闭，由 `OPENCODE_FETCH_DEBUG=1` 打开；`describeInit` 只记
 *     `body_summary` + `body_keys`，`caller_stack` 仅在诊断打开时捕获。
 *
 * 测量方式：启动真实的 model bridge（`src/runtime/model-bridge.ts`，即 DSH → 宿主 →
 * provider 的产品路径，不启动 DSH 子进程），向本地 stub 上游发一次大请求；日志走
 * `Log.init({ print: false })` 的文件 sink（与生产一致：单条 1MB 截断、20MB 滚动），
 * 等队列落盘后统计本次请求新增的日志行里 `service=fetch-debug` 的字节数。
 *
 * `OPENCODE_FETCH_DEBUG` 在 provider.ts 模块求值时读取，所以两个用例各起一个子进程：
 *   - fetchDebugOn  ：`OPENCODE_FETCH_DEBUG=1`（前后版本都写日志）
 *   - fetchDebugOff ：不设置该变量（优化前仍然全量写，优化后不写）
 *
 * 用法（packages/opencode 下，仓库钉住的 bun）：
 *   <bun> run script/bench-provider-log.ts --label after --out /tmp/provider-log.json
 * 冒烟：--body-bytes 200000 --messages 40 --repeats 2
 */
import { createHash } from "node:crypto"
import { createServer, type Server } from "node:http"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const argv = process.argv.slice(2)
const arg = (name: string, fallback: string) => {
  const index = argv.indexOf(name)
  return index === -1 ? fallback : (argv[index + 1] ?? fallback)
}
const num = (name: string, fallback: number) => {
  const value = Number(arg(name, String(fallback)))
  if (!Number.isFinite(value) || value <= 0) throw new Error(`invalid ${name}`)
  return Math.floor(value)
}
const BODY_BYTES = num("--body-bytes", 1_600_000)
const MESSAGES = num("--messages", 400)
const REPEATS = num("--repeats", 5)
const LABEL = arg("--label", process.env.OCTO_BENCH_LABEL ?? "")
const OUT = arg("--out", "")
const CHILD = argv.includes("--child")
const FETCH_DEBUG = arg("--fetch-debug", "1")
const CHILD_OUT = arg("--child-out", "")
const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..")
const PROVIDER = "octo-bench"
const MODEL = "bench-model"

const progress = (message: string) => process.stderr.write(`[bench-provider-log] ${message}\n`)
const round = (value: number) => Math.round(value * 1000) / 1000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
console.log = (...args: unknown[]) => process.stderr.write(`${args.map(String).join(" ")}\n`)
console.info = console.log
console.debug = console.log

const quantile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0
function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b)
  return {
    n: samples.length,
    median: round(quantile(sorted, 50)),
    p95: round(quantile(sorted, 95)),
    min: round(sorted[0] ?? 0),
    max: round(sorted.at(-1) ?? 0),
    samples: samples.map(round),
  }
}

type CaseResult = {
  case: "fetchDebugOn" | "fetchDebugOff"
  fetchDebugEnv: string | null
  environment: Record<string, unknown>
  input: Record<string, unknown>
  samples: Array<Record<string, unknown>>
  summary: Record<string, unknown>
}

/** 子进程：跑一个用例（OPENCODE_FETCH_DEBUG 固定），把结果写到 --child-out。 */
async function runChild(): Promise<CaseResult> {
  if (FETCH_DEBUG === "1") process.env.OPENCODE_FETCH_DEBUG = "1"
  else delete process.env.OPENCODE_FETCH_DEBUG

  const root = await mkdtemp(path.join(os.tmpdir(), "octo-bench-pl-"))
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
  process.env.OCTO_DISABLE_MEMORY = "1"
  process.env.OPENCODE_DISABLE_MODELS_FETCH = "1"
  process.env.OPENCODE_DISABLE_AUTOUPDATE = "1"
  process.env.OPENCODE_DISABLE_DEFAULT_PLUGINS = "1"
  delete process.env.OPENCODE_RUNTIME
  delete process.env.OPENCODE_CONFIG

  const upstream: Array<{ bytes: number; sha256: string; keys: string[]; payloadSha256: string; systemMessages: number }> = []
  const stub: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks)
    let keys: string[] = []
    let payloadSha256 = ""
    let systemMessages = 0
    try {
      const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>
      keys = Object.keys(parsed)
      const messages = Array.isArray(parsed.messages) ? (parsed.messages as Array<{ role?: string }>) : []
      systemMessages = messages.filter((message) => message.role === "system").length
      // 系统提示含工作目录与时间等环境信息，跨进程不可比；等价性只哈希顶层标量字段与非系统消息。
      payloadSha256 = createHash("sha256")
        .update(
          JSON.stringify({
            model: parsed.model,
            max_tokens: parsed.max_tokens,
            stream: parsed.stream,
            stream_options: parsed.stream_options,
            isExternal: parsed.isExternal,
            w3Account: parsed.w3Account,
            messages: messages.filter((message) => message.role !== "system"),
          }),
        )
        .digest("hex")
    } catch {
      keys = []
    }
    upstream.push({
      bytes: raw.byteLength,
      sha256: createHash("sha256").update(raw).digest("hex"),
      keys,
      payloadSha256,
      systemMessages,
    })
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
    const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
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
  })
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
  const stubPort = (stub.address() as { port: number }).port
  await writeFile(
    path.join(workspace, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      model: `${PROVIDER}/${MODEL}`,
      small_model: `${PROVIDER}/${MODEL}`,
      enabled_providers: [PROVIDER],
      provider: {
        [PROVIDER]: {
          npm: "@ai-sdk/openai-compatible",
          name: "Octo Bench",
          options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "bench-key" },
          models: { [MODEL]: { name: "Bench Model", limit: { context: 4_000_000, output: 32_000 } } },
        },
      },
    }),
  )
  process.chdir(workspace)

  const Log = await import("@opencode-ai/core/util/log")
  await Log.init({ print: false })
  const logFile = Log.file()
  const { startModelBridge } = await import("../src/runtime/model-bridge")
  const bridge = await startModelBridge({ directory: workspace, token: "bench-token" })
  progress(`case=${FETCH_DEBUG === "1" ? "fetchDebugOn" : "fetchDebugOff"} log=${logFile}`)

  const perMessage = Math.max(1, Math.floor(BODY_BYTES / MESSAGES))
  const filler = "lorem ipsum dolor sit amet ".repeat(Math.ceil(perMessage / 27)).slice(0, perMessage)
  const messages = Array.from({ length: MESSAGES }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: [{ type: "text", text: `[${index}] ${filler}` }],
  }))

  /** 等日志队列落盘：队列为空且文件大小连续三次不变。 */
  const settle = async () => {
    let stable = 0
    let last = -1
    for (let attempt = 0; attempt < 200 && stable < 3; attempt++) {
      await sleep(50)
      const size = await stat(logFile).then((info) => info.size).catch(() => 0)
      const stats = Log.stats()
      stable = stats.queue === 0 && stats.queueBytes === 0 && size === last ? stable + 1 : 0
      last = size
    }
  }
  const readLines = async () => (await readFile(logFile, "utf8")).split("\n").filter((line) => line.length > 0)

  const samples: Array<Record<string, unknown>> = []
  let seenLines = (await readLines()).length
  for (let index = 0; index < REPEATS; index++) {
    // 预热一次 SDK 解析（首轮包含 provider SDK 初始化，不计入样本）。
    if (index === 0) {
      await fetch(`${bridge.url}/runtime/model/stream`, {
        method: "POST",
        headers: { authorization: "Bearer bench-token", "content-type": "application/json" },
        body: JSON.stringify({ sessionId: "ses_bench_warmup", provider: PROVIDER, model: MODEL, messages: messages.slice(0, 2), tools: [] }),
      }).then((response) => response.text())
      await settle()
      seenLines = (await readLines()).length
    }
    const before = upstream.length
    const started = performance.now()
    const response = await fetch(`${bridge.url}/runtime/model/stream`, {
      method: "POST",
      headers: { authorization: "Bearer bench-token", "content-type": "application/json" },
      body: JSON.stringify({ sessionId: `ses_bench_${index}`, provider: PROVIDER, model: MODEL, messages, tools: [] }),
    })
    const text = await response.text()
    const requestMs = performance.now() - started
    await settle()
    const lines = await readLines()
    const fresh = lines.slice(seenLines)
    seenLines = lines.length
    const debugLines = fresh
      .filter((line) => line.includes(" service=fetch-debug "))
      .map((line) => ({ bytes: Buffer.byteLength(line, "utf8") + 1, head: line.slice(0, 120) }))
    const received = upstream[before]
    const sample = {
      requestStatus: response.status,
      responseBytes: Buffer.byteLength(text),
      responseHasFinish: text.includes('"finish"'),
      requestMs: round(requestMs),
      upstreamBodyBytes: received?.bytes ?? 0,
      upstreamBodySha256: received?.sha256 ?? "",
      upstreamPayloadSha256: received?.payloadSha256 ?? "",
      upstreamSystemMessages: received?.systemMessages ?? 0,
      upstreamTopLevelKeys: received?.keys ?? [],
      logTotalBytes: fresh.reduce((sum, line) => sum + Buffer.byteLength(line, "utf8") + 1, 0),
      fetchDebugBytes: debugLines.reduce((sum, line) => sum + line.bytes, 0),
      fetchDebugLines: debugLines.length,
      largestFetchDebugLineBytes: debugLines.reduce((max, line) => Math.max(max, line.bytes), 0),
      fetchDebugLineHeads: debugLines.map((line) => line.head),
      logStats: Log.stats(),
    }
    samples.push(sample)
    progress(
      `sample ${index}: upstream=${sample.upstreamBodyBytes}B fetch-debug=${sample.fetchDebugBytes}B/${sample.fetchDebugLines} lines request=${sample.requestMs}ms`,
    )
  }

  await bridge.close().catch(() => {})
  await new Promise<void>((resolve) => stub.close(() => resolve()))
  await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})

  const pick = (key: "fetchDebugBytes" | "logTotalBytes" | "requestMs" | "upstreamBodyBytes" | "largestFetchDebugLineBytes") =>
    stats(samples.map((sample) => Number(sample[key])))
  return {
    case: FETCH_DEBUG === "1" ? "fetchDebugOn" : "fetchDebugOff",
    fetchDebugEnv: FETCH_DEBUG === "1" ? "1" : null,
    environment: {
      platform: `${process.platform}-${process.arch}`,
      os: `${os.type()} ${os.release()}`,
      cpu: os.cpus()[0]?.model ?? "unknown",
      bun: Bun.version,
      logSink: "file (Log.init print=false；单条 1MB 截断、单文件 20MB 滚动)",
    },
    input: { targetBodyBytes: BODY_BYTES, messages: MESSAGES, repeats: REPEATS },
    samples,
    summary: {
      fetchDebugBytes: pick("fetchDebugBytes"),
      logTotalBytes: pick("logTotalBytes"),
      largestFetchDebugLineBytes: pick("largestFetchDebugLineBytes"),
      upstreamBodyBytes: pick("upstreamBodyBytes"),
      requestMs: pick("requestMs"),
      upstreamBodySha256: [...new Set(samples.map((sample) => String(sample.upstreamBodySha256)))],
      upstreamPayloadSha256: [...new Set(samples.map((sample) => String(sample.upstreamPayloadSha256)))],
      truncatedEntries: (samples.at(-1)?.logStats as { truncated?: number } | undefined)?.truncated ?? 0,
    },
  }
}

if (CHILD) {
  const result = await runChild()
  const payload = JSON.stringify(result, null, 2)
  if (CHILD_OUT) await writeFile(CHILD_OUT, payload)
  else console.log(payload)
  process.exit(0)
}

// ── 编排：两个用例各起一个子进程 ───────────────────────────────────────────────
const git = (args: string[]) => {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim()
  } catch {
    return ""
  }
}
const scratch = await mkdtemp(path.join(os.tmpdir(), "octo-bench-pl-run-"))
const cases: Record<string, CaseResult> = {}
let failure: string | undefined
for (const [name, value] of [
  ["fetchDebugOn", "1"],
  ["fetchDebugOff", "0"],
] as const) {
  const file = path.join(scratch, `${name}.json`)
  const child = Bun.spawn(
    [
      process.execPath,
      "run",
      import.meta.path,
      "--child",
      "--fetch-debug",
      value,
      "--body-bytes",
      String(BODY_BYTES),
      "--messages",
      String(MESSAGES),
      "--repeats",
      String(REPEATS),
      "--child-out",
      file,
    ],
    {
      cwd: path.join(REPO_ROOT, "packages", "opencode"),
      env: { ...process.env, OCTO_BENCH_LABEL: LABEL },
      stdout: "inherit",
      stderr: "inherit",
    },
  )
  const code = await child.exited
  if (code !== 0) {
    failure = `${name} exited with ${code}`
    continue
  }
  cases[name] = JSON.parse(await readFile(file, "utf8")) as CaseResult
}
await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})

const on = cases.fetchDebugOn
const off = cases.fetchDebugOff
const result = {
  schema: "octo-perf-bench/provider-log/v1",
  label: LABEL,
  generatedAt: new Date().toISOString(),
  git: {
    head: git(["rev-parse", "HEAD"]),
    branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
    dirty: git(["status", "--porcelain=v1"]).length > 0,
    tree: REPO_ROOT,
  },
  input: { targetBodyBytes: BODY_BYTES, messages: MESSAGES, repeats: REPEATS },
  environment: on?.environment ?? off?.environment ?? {},
  method: {
    path: "model bridge POST /runtime/model/stream → Provider.getLanguage → options.fetch 包装器（fetch-debug）→ 本地 stub 上游",
    measured: "一次请求新增的日志行中 service=fetch-debug 的 UTF-8 字节数（文件 sink，等队列落盘后统计）",
    statistics: "每个用例重复 repeats 次，报告中位数 / P95 / min / max / 全部样本",
    upstream: "stub 记录实际收到的请求体字节数、整体 sha256 与「顶层标量字段 + 非系统消息」的 payload sha256；后者跨进程可比，用于核对前后版本线上 body 是否等价",
    cases: {
      fetchDebugOn: "OPENCODE_FETCH_DEBUG=1",
      fetchDebugOff: "不设置 OPENCODE_FETCH_DEBUG（优化前仍常开，优化后不写）",
    },
    notes: [
      "文件 sink 对单条日志有 1MB 硬截断（log.ts MAX_ENTRY_BYTES），truncatedEntries 记录被截断的条数。",
      "requestMs 含 stub 往返与 SDK 序列化，只作辅助参考；主指标是 fetchDebugBytes。",
      "系统提示含工作目录与时间，跨进程不可比，因此等价性只比较顶层标量字段与非系统消息。",
    ],
  },
  cases,
  ...(on && off
    ? {
        comparison: {
          fetchDebugBytesOnMedian: on.summary.fetchDebugBytes && (on.summary.fetchDebugBytes as { median: number }).median,
          fetchDebugBytesOffMedian: off.summary.fetchDebugBytes && (off.summary.fetchDebugBytes as { median: number }).median,
          upstreamPayloadIdentical: JSON.stringify(on.summary.upstreamPayloadSha256) === JSON.stringify(off.summary.upstreamPayloadSha256),
        },
      }
    : {}),
  ...(failure === undefined ? {} : { error: failure }),
}
const payload = JSON.stringify(result, null, 2)
if (OUT) await writeFile(OUT, payload)
process.stdout.write(payload + "\n")
process.exit(failure === undefined ? 0 : 1)
