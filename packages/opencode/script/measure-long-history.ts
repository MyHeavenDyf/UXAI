#!/usr/bin/env bun
/**
 * M10-J-2 长历史性能**分项**复测（新增脚本；不修改任何既有脚本的测量口径）。
 *
 * 同一台机器、同一份合成数据集（与 `benchmark-recovery.ts` 的 `rows()` 同形：
 * 每 turn 一条 user + 一条 assistant 文本），一次只测一个分项（`--only`）：
 *
 *   --only start        runtime 启动（空 home 基线 vs 已累积 N turn 历史的 home）
 *   --only projection   历史投影（冷全量 refresh / 增量 refresh / 读全量消息 / 读一页）
 *   --only first-screen 首屏**数据就绪**（冷：含 runtime 启动 + 列表 + 首页消息；热：列表 + 首页消息）
 *   --only cold-turn    runtime 不在时的**首条 prompt** 总时延（启动 / 首 Token / 整轮，D-16 口径）
 *   --only queue        排队时间（会话忙时第二条 prompt 的 enqueue → turn.started）
 *   --only ttft         首 Token（stub provider；**stub ≠ 真实 provider**）
 *
 * 隔离：临时 dshHome / workspace / stub provider / 数据库，不读写真实用户数据。
 *
 * 用法（packages/opencode 下，固定二进制）：
 *   OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_NODE_BIN=<node24> OPENCODE_RUNTIME=dsh \
 *     <bun> run script/measure-long-history.ts --only start --turns 10000 --samples 10
 */
import { createServer } from "node:http"
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
if (!DSH_BIN) throw new Error("OCTO_DSH_BIN must be set")
const NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"

const arg = (name: string, fallback: string) => {
  const index = process.argv.indexOf(name)
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback)
}
const MODE = arg("--only", "start")
const TURNS = Number(arg("--turns", "10000"))
const SAMPLES = Number(arg("--samples", "10"))
const STUB_DELAY_MS = Number(arg("--stub-delay-ms", "0"))
const PAGE_LIMIT = Number(arg("--page-limit", "50"))
const PROVIDER = "octo-lh"
const MODEL = "lh-model"
const DIRECT_PROFILE = "octo-lh"
const SESSION_ID = `ses_lh_${TURNS}`

const isolated = await mkdtemp(path.join(os.tmpdir(), "octo-lh-env-"))
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

const stub = createServer(async (req, res) => {
  for await (const _chunk of req) void _chunk
  if (STUB_DELAY_MS > 0) await new Promise((resolve) => setTimeout(resolve, STUB_DELAY_MS))
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "lh OK" } }] })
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

const root = await mkdtemp(path.join(os.tmpdir(), "octo-lh-"))
const dshHome = path.join(root, "dsh-home")
const workspace = path.join(root, "ws")
await mkdir(workspace, { recursive: true })
await chmod(root, 0o700)
await writeFile(
  path.join(workspace, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    model: `${PROVIDER}/${MODEL}`,
    small_model: `${PROVIDER}/${MODEL}`,
    provider: {
      [PROVIDER]: {
        npm: "@ai-sdk/openai-compatible",
        name: "Long History Stub",
        options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "lh-key" },
        models: { [MODEL]: { name: "LH Model" } },
      },
    },
  }),
)

const Log = await import("@opencode-ai/core/util/log")
await Log.init({ print: true, level: "ERROR" })

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0
}
const summary = (values: number[]) => ({
  n: values.length,
  p50: percentile(values, 50),
  p95: percentile(values, 95),
  min: Math.min(...values),
  max: Math.max(...values),
  samples: values,
})
const rssKb = (pid: number | undefined) => {
  if (!pid) return 0
  try {
    return Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)]).toString().trim()) || 0
  } catch {
    return 0
  }
}
const time = async (run: () => Promise<unknown>) => {
  const began = Date.now()
  await run()
  return Date.now() - began
}

/** 与 `benchmark-recovery.ts` 同形的合成历史（同一数据集口径）。 */
const rows = (sessionID: string, turns: number) => {
  const messages: Array<{ info: Record<string, unknown>; parts: Array<Record<string, unknown>> }> = []
  for (let index = 0; index < turns; index++) {
    const user = `msg_u_${index}`
    const assistant = `msg_a_${index}`
    messages.push({
      info: { id: user, sessionID, role: "user", time: { created: index * 2 } },
      parts: [{ id: `prt_u_${index}`, sessionID, messageID: user, type: "text", text: `turn ${index} question` }],
    })
    messages.push({
      info: {
        id: assistant,
        sessionID,
        role: "assistant",
        time: { created: index * 2 + 1 },
        providerID: "stub",
        modelID: "stub",
      },
      parts: [{ id: `prt_a_${index}`, sessionID, messageID: assistant, type: "text", text: `turn ${index} answer` }],
    })
  }
  return messages
}

// ── 直接持有 runtime（--only start）：与 measure-runtime.ts 同构的 profile ──────
const { startModelBridge } = await import("../src/runtime/model-bridge")
const bridge = await startModelBridge({ directory: workspace, token: "lh-token" })
const { AgentRuntime } = await import("../src/runtime")
const { RuntimeSessionMap } = await import("../src/runtime/session-map")

const profileDir = path.join(dshHome, "profiles", DIRECT_PROFILE)
await mkdir(path.join(profileDir, "node_modules", "@octo-agent-ai"), { recursive: true })
await writeFile(
  path.join(profileDir, "package.json"),
  JSON.stringify({
    name: `dsh-profile-${DIRECT_PROFILE}`,
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
  }),
)
await writeFile(path.join(profileDir, "cordis.yml"), "[]\n")
await writeFile(
  path.join(profileDir, "cordis.patch.yml"),
  [
    "- insert:",
    "    - id: session-controller",
    "      name: '@deepseek-ai/dsh-api-session-controller'",
    "",
    "    - id: workspace-controller",
    "      name: '@deepseek-ai/dsh-api-workspace-controller'",
    "",
    "    - id: octo-runtime",
    "      name: '@octo-agent-ai/dsh-runtime-plugin'",
    "",
    "    - id: octo-model-bridge",
    "      name: '@octo-agent-ai/dsh-model-bridge-plugin'",
    "",
  ].join("\n"),
)
const repoRoot = path.resolve(import.meta.dir, "..", "..", "..")
await symlink(
  path.join(repoRoot, "packages", "octo-runtime"),
  path.join(profileDir, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin"),
)
await symlink(
  path.join(repoRoot, "packages", "octo-model-bridge"),
  path.join(profileDir, "node_modules", "@octo-agent-ai", "dsh-model-bridge-plugin"),
)

const startDirect = () =>
  AgentRuntime.start({
    dshBin: DSH_BIN,
    nodeBin: NODE_BIN,
    profile: DIRECT_PROFILE,
    dshHome,
    cwd: workspace,
    provider: PROVIDER,
    model: MODEL,
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      DSH_TELEMETRY_DISABLED: "1",
      OCTO_MODEL_BRIDGE_URL: bridge.url,
      OCTO_MODEL_BRIDGE_TOKEN: "lh-token",
      OCTO_MODEL_BRIDGE_PROVIDERS: PROVIDER,
    },
  })

/** 写入合成历史并登记产品侧映射（与 `migrate-session.ts` 同路径）。 */
const seed = async (control: { migrate: (session: unknown, messages: unknown[]) => Promise<{ sessionId: string; events: number; turns: number }> }) => {
  const began = Date.now()
  const migrated = await control.migrate({ id: SESSION_ID, directory: workspace, createdAt: 1 }, rows(SESSION_ID, TURNS))
  RuntimeSessionMap.upsert({
    dshSessionID: migrated.sessionId,
    octoSessionID: SESSION_ID,
    directory: workspace,
    createdAt: 1,
    migrated: true,
    materialized: true,
  })
  return { dshSessionID: migrated.sessionId, octoSessionID: SESSION_ID, events: migrated.events, migrateMs: Date.now() - began }
}

// ── 服务层 runtime（其余分项走产品路径）──────────────────────────────────────
process.env.OPENCODE_RUNTIME = "dsh"
process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN
process.env.OPENCODE_RUNTIME_DSH_HOME = dshHome
process.env.OPENCODE_RUNTIME_PROFILE = "octo"
process.env.OPENCODE_RUNTIME_NODE_BIN = NODE_BIN
process.env.OPENCODE_RUNTIME_PROVIDER = PROVIDER
process.env.OPENCODE_RUNTIME_MODEL = MODEL

let failed: unknown
let result: Record<string, unknown> = { mode: MODE, turns: TURNS, samples: SAMPLES, stubDelayMs: STUB_DELAY_MS }
let stopService: (() => Promise<void>) | undefined

try {
  if (MODE === "start") {
    // ① 空 home 的启动基线（start → ready，dispose 在计时之外）
    const empty: number[] = []
    const emptyRss: number[] = []
    for (let index = 0; index < SAMPLES; index++) {
      const began = Date.now()
      const runtime = await startDirect()
      empty.push(Date.now() - began)
      emptyRss.push(rssKb(runtime.pid))
      await runtime.dispose()
    }
    // ② 写入合成历史（与 benchmark-recovery 同数据集口径）
    const seeder = await startDirect()
    const seeded = await seed(seeder.control)
    await seeder.dispose()
    // ③ 已累积历史的 home 上的启动
    const warm: number[] = []
    const warmRss: number[] = []
    for (let index = 0; index < SAMPLES; index++) {
      const began = Date.now()
      const runtime = await startDirect()
      warm.push(Date.now() - began)
      warmRss.push(rssKb(runtime.pid))
      await runtime.dispose()
    }
    result = {
      ...result,
      dataset: { session: seeded.dshSessionID, events: seeded.events, migrateMs: seeded.migrateMs },
      startEmptyHome: summary(empty),
      startEmptyHomeRssKb: summary(emptyRss),
      startWithHistory: summary(warm),
      startWithHistoryRssKb: summary(warmRss),
    }
  } else {
    const { getRuntime, stopRuntime } = await import("../src/runtime/service")
    const { getRuntimeSessionMessages, pageRuntimeSessionMessages, listRuntimeSessionInfos } = await import(
      "../src/runtime/session-view"
    )
    const { refreshSessionProjection, removeProjection } = await import("../src/runtime/read-model")
    stopService = () => stopRuntime(workspace)

    const runtime = await getRuntime(workspace, { provider: PROVIDER, model: MODEL })
    const seeded = await seed(runtime.control)
    const dshSessionID = seeded.dshSessionID
    const octoSessionID = seeded.octoSessionID
    const refresh = () =>
      refreshSessionProjection(runtime.control, {
        dshSessionID,
        octoSessionID,
        directory: workspace,
        migrated: true,
        createdAt: 1,
      })

    if (MODE === "projection") {
      // 冷全量投影：每次先删掉投影行，强制从 seq 0 重读整份事件日志
      const cold: number[] = []
      for (let index = 0; index < SAMPLES; index++) {
        removeProjection(dshSessionID)
        cold.push(await time(refresh))
      }
      // 增量投影（无新事件时应接近 0）
      const incremental: number[] = []
      for (let index = 0; index < SAMPLES; index++) incremental.push(await time(refresh))
      // 产品读全量消息
      const messages: number[] = []
      for (let index = 0; index < SAMPLES; index++) messages.push(await time(() => getRuntimeSessionMessages(octoSessionID)))
      // 产品读一页（首屏用的尾窗分页）
      const page: number[] = []
      for (let index = 0; index < SAMPLES; index++) {
        page.push(await time(() => pageRuntimeSessionMessages(octoSessionID, { limit: PAGE_LIMIT })))
      }
      result = {
        ...result,
        dataset: { session: dshSessionID, events: seeded.events, migrateMs: seeded.migrateMs },
        projectionColdFull: summary(cold),
        projectionIncremental: summary(incremental),
        readAllMessages: summary(messages),
        readFirstPage: summary(page),
        pageLimit: PAGE_LIMIT,
      }
    }

    if (MODE === "first-screen") {
      // 冷：runtime 不在、投影不在 —— 客户端重启后打开会话列表并进入长会话
      const cold: number[] = []
      for (let index = 0; index < SAMPLES; index++) {
        await stopRuntime(workspace)
        removeProjection(dshSessionID)
        cold.push(
          await time(async () => {
            await getRuntime(workspace, { provider: PROVIDER, model: MODEL })
            await listRuntimeSessionInfos({ directory: workspace })
            await pageRuntimeSessionMessages(octoSessionID, { limit: PAGE_LIMIT })
          }),
        )
      }
      // 热：runtime 与投影都在
      const warm: number[] = []
      for (let index = 0; index < SAMPLES; index++) {
        warm.push(
          await time(async () => {
            await listRuntimeSessionInfos({ directory: workspace })
            await pageRuntimeSessionMessages(octoSessionID, { limit: PAGE_LIMIT })
          }),
        )
      }
      result = {
        ...result,
        dataset: { session: dshSessionID, events: seeded.events, migrateMs: seeded.migrateMs },
        firstScreenDataCold: summary(cold),
        firstScreenDataWarm: summary(warm),
        pageLimit: PAGE_LIMIT,
        note: "服务端数据就绪口径；不含浏览器/Electron 渲染与绘制，UI 首屏绘制未测",
      }
    }

    if (MODE === "cold-turn") {
      // D-16 口径：runtime 不在时的**首条 prompt** 总时延，拆成
      // runtime 启动 / 首 Token（stub）/ 整轮结束。
      // 预热：先在同一 home 里创建并跑通一个产品会话——否则重启后对
      // migrate 进来的会话发首轮会报 `stored log is corrupt`（见 restart-check 对照）。
      const { createRuntimeSession, promptRuntimeSession } = await import("../src/runtime/session-view")
      const warmSession = await createRuntimeSession({ directory: workspace, title: "warm" })
      await promptRuntimeSession(warmSession.id, [{ type: "text", text: "warm" }])
      const startMs: number[] = []
      const firstToken: number[] = []
      const whole: number[] = []
      let missing = 0
      const noSubscribe = process.argv.includes("--no-subscribe")
      const errors: string[] = []
      for (let index = 0; index < SAMPLES; index++) {
        try {
        await stopRuntime(workspace)
        const began = Date.now()
        const cold = await getRuntime(workspace, { provider: PROVIDER, model: MODEL })
        const ready = Date.now()
        startMs.push(ready - began)
        let firstDelta = 0
        let ended = 0
        const unsubscribe = noSubscribe
          ? () => {}
          : cold.subscribe(dshSessionID, (event) => {
              const type = (event as { type?: string }).type
              if (type === "part.delta" && firstDelta === 0) firstDelta = Date.now()
              if (type === "turn.ended" && ended === 0) ended = Date.now()
            })
        await cold.submit(dshSessionID, [{ type: "text", text: `cold ${index}` }])
        if (noSubscribe) {
          await Promise.race([
            cold.wait(dshSessionID),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("turn wait timed out after 180s")), 180_000)),
          ])
          ended = Date.now()
        }
        const deadline = Date.now() + 180_000
        while (ended === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5))
        unsubscribe()
        if (ended === 0) throw new Error(`cold turn did not end within 180s (run=${index})`)
        if (firstDelta === 0) missing += 1
        else firstToken.push(firstDelta - began)
        whole.push(ended - began)
        } catch (error) {
          errors.push(`run ${index}: ${error instanceof Error ? error.message.slice(0, 160) : String(error).slice(0, 160)}`)
        }
      }
      result = {
        ...result,
        dataset: { session: dshSessionID, events: seeded.events, migrateMs: seeded.migrateMs },
        runtimeStart: summary(startMs),
        ...(noSubscribe ? {} : { coldFirstTokenStub: summary(firstToken), coldFirstTokenMissing: missing }),
        coldWholeTurn: summary(whole),
        ...(errors.length === 0 ? {} : { errors }),
        note: "含 runtime 启动 + 会话 resume + 首轮；stub provider，stub ≠ 真实 provider",
      }
    }

    if (MODE === "restart-check") {
      // 对照：runtime 重启后，对「产品创建的会话」与「migrate 进来的会话」各发一轮。
      const { createRuntimeSession, promptRuntimeSession } = await import("../src/runtime/session-view")
      const product = await createRuntimeSession({ directory: workspace, title: "control" })
      await promptRuntimeSession(product.id, [{ type: "text", text: "warm" }])
      const productDSH = RuntimeSessionMap.byOctoSession(product.id)?.dshSessionID ?? product.id
      const outcome: Record<string, string[]> = {}
      for (const [label, id] of [
        ["product", productDSH],
        ["migrated", dshSessionID],
      ] as const) {
        outcome[label] = []
        // 每个会话连续做 SAMPLES 次「重启 runtime → 发一轮」
        for (let cycle = 0; cycle < SAMPLES; cycle++) {
          await stopRuntime(workspace)
          const cold = await getRuntime(workspace, { provider: PROVIDER, model: MODEL })
          try {
            await cold.submit(id, [{ type: "text", text: `restart ${label} ${cycle}` }])
            await Promise.race([
              cold.wait(id),
              new Promise<never>((_, reject) => setTimeout(() => reject(new Error("turn wait timed out after 60s")), 60_000)),
            ])
            outcome[label]!.push("ok")
          } catch (error) {
            outcome[label]!.push(error instanceof Error ? error.message.slice(0, 160) : String(error).slice(0, 160))
          }
        }
      }
      result = { ...result, dataset: { session: dshSessionID, events: seeded.events }, restartPromptCycles: outcome }
    }

    if (MODE === "queue" || MODE === "ttft") {
      const queueWait: number[] = []
      const enqueueA: number[] = []
      const enqueueB: number[] = []
      const ttft: number[] = []
      const turnMs: number[] = []
      let queueMissing = 0
      for (let index = 0; index < SAMPLES; index++) {
        const started: number[] = []
        const ended: number[] = []
        let firstDelta = 0
        const unsubscribe = runtime.subscribe(dshSessionID, (event) => {
          const type = (event as { type?: string }).type
          if (type === "turn.started") started.push(Date.now())
          if (type === "turn.ended") ended.push(Date.now())
          if (type === "part.delta" && firstDelta === 0) firstDelta = Date.now()
        })
        const began = Date.now()
        await runtime.submit(dshSessionID, [{ type: "text", text: `A ${index}` }])
        const submittedA = Date.now()
        enqueueA.push(submittedA - began)
        let submittedB = submittedA
        if (MODE === "queue") {
          const beforeB = Date.now()
          await runtime.submit(dshSessionID, [{ type: "text", text: `B ${index}` }])
          submittedB = Date.now()
          enqueueB.push(submittedB - beforeB)
        }
        const expected = MODE === "queue" ? 2 : 1
        const deadline = Date.now() + 120_000
        while (ended.length < expected && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 5))
        }
        unsubscribe()
        if (ended.length < expected) throw new Error(`turn did not end within 120s (mode=${MODE}, run=${index})`)
        ttft.push(firstDelta === 0 ? -1 : firstDelta - began)
        turnMs.push(ended[expected - 1]! - began)
        if (MODE === "queue") {
          // 第二条 prompt 的排队时间 = 它自己的 turn.started − 它的 enqueue 完成时刻
          if (started.length >= 2) queueWait.push(started[1]! - submittedB)
          else queueMissing += 1
        }
      }
      result = {
        ...result,
        dataset: { session: dshSessionID, events: seeded.events, migrateMs: seeded.migrateMs },
        ...(MODE === "queue"
          ? { queueWait: summary(queueWait), queueMissing, enqueueA: summary(enqueueA), enqueueB: summary(enqueueB) }
          : {}),
        firstTokenStub: summary(ttft.filter((value) => value >= 0)),
        firstTokenMissing: ttft.filter((value) => value < 0).length,
        wholeTurn: summary(turnMs),
        note: "stub provider 即时/固定延迟响应；stub ≠ 真实 provider，真实 TTFT 未测",
      }
    }

    if (!["projection", "first-screen", "cold-turn", "restart-check", "queue", "ttft"].includes(MODE)) {
      throw new Error(`unknown --only ${MODE}`)
    }
  }
} catch (error) {
  failed = error
  console.error("LONGHISTORY_FAILED", error instanceof Error ? error.message : String(error))
}

await stopService?.().catch(() => {})
await bridge.close().catch(() => {})
await new Promise<void>((resolve) => stub.close(() => resolve()))
await rm(root, { recursive: true, force: true }).catch(() => {})
await rm(isolated, { recursive: true, force: true }).catch(() => {})
console.log("LONGHISTORY", JSON.stringify(result))
process.exit(failed ? 1 : 0)
