// 真实模型跨 Session 记忆自测探针(非 bun test 用例,手动执行):
//   bun test/memory/real-model-probe.ts
// 从全局配置(~/.config/opencode/opencode.json)读取真实 provider,
// 走真实 bootstrap + Memory Worker + 注入全链路,验证:
//   1) 用户陈述的项目约定被提取落盘(topics/MEMORY.md)
//   2) 新会话的 system prompt 注入 <memory>(dumpInject 可见)
//   3) 提取调试 dump(OCTO_MEMORY_DEBUG=1)记录终态与模型原始输出
// 数据全部落在临时目录,不污染真实 ~/.local/share。

// 只允许 node 内置静态导入:env 必须先于 src 模块(其 XDG 在加载时求值)
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// 环境先行:数据重定向到临时目录,开启 memory 与调试 dump
const work = fs.mkdtempSync(path.join(os.tmpdir(), "memory-real-probe-"))
process.env.XDG_DATA_HOME = path.join(work, "data")
process.env.XDG_CACHE_HOME = path.join(work, "cache")
process.env.XDG_CONFIG_HOME = path.join(work, "config")
process.env.OPENCODE_DB = ":memory:"
delete process.env.OCTO_DISABLE_MEMORY
process.env.OCTO_MEMORY_DEBUG = "1"
process.env.OCTO_MEMORY_DEBUG_DIR = path.join(work, "dumps")
fs.mkdirSync(process.env.OCTO_MEMORY_DEBUG_DIR, { recursive: true })

// 全局真实 provider 配置(不落盘、不打印密钥)
const global = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config", "opencode", "opencode.json"), "utf8"))
const providerName = Object.keys(global.provider ?? {})[0]
const provider = (global.provider ?? {})[providerName]
const modelName = String(global.model ?? "").split("/")[1] ?? Object.keys(provider?.models ?? {})[0]
if (!providerName || !provider) {
  console.error("全局配置中未找到 provider,无法进行真实模型自测")
  process.exit(1)
}

const projectDir = path.join(work, "project")
fs.mkdirSync(projectDir, { recursive: true })
fs.writeFileSync(
  path.join(projectDir, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    model: `${providerName}/${modelName}`,
    memory: { enabled: true },
    provider: { [providerName]: provider },
  }),
)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, ms: number, what: string) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (cond()) return true
    await sleep(500)
  }
  return cond() && (console.log(`[timeout?] ${what}`), true)
}

const report: string[] = []

// 读取全部提取 dump 的终态
const extractOutcomes = (root: string) => {
  const out: string[] = []
  for (const dir of fs.readdirSync(root)) {
    for (const f of fs.readdirSync(path.join(root, dir))) {
      if (f.endsWith("_extract.txt")) {
        out.push(/outcome:\s*(\S+)/.exec(fs.readFileSync(path.join(root, dir, f), "utf8"))?.[1] ?? "?")
      }
    }
  }
  return out
}
const fail = (msg: string) => {
  report.push(`FAIL ${msg}`)
  console.error("FAIL:", msg)
}

const run = async () => {
  const { Effect, Layer } = await import("effect")
  const { InstanceStore } = await import("@/project/instance-store")
  const { InstanceBootstrap } = await import("@/project/bootstrap")
  const Observability = await import("@opencode-ai/core/effect/observability")
  const { SessionPrompt } = await import("@/session/prompt")
  const { Session } = await import("@/session/session")
  const { CrossSpawnSpawner } = await import("@opencode-ai/core/cross-spawn-spawner")
  const Log = await import("@opencode-ai/core/util/log")
  Log.init({ print: true, dev: true, level: "INFO" })
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* InstanceStore.Service
      yield* store.load({ directory: projectDir })
      yield* store.provide(
        { directory: projectDir },
        Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service

      // ---- 会话 1:用户陈述项目约定(真实模型对话) ----
      const chat1 = yield* sessions.create({ title: "real-probe-1" })
      yield* prompt.prompt({
        sessionID: chat1.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "我们这是个财务管理项目,后续统一使用蓝白配色,请记住这一点。" }],
      })
      const r1 = yield* prompt.loop({ sessionID: chat1.id })
      if (r1.info.role !== "assistant") fail("会话1 未获得助手回复")

      const dumpRoot = process.env.OCTO_MEMORY_DEBUG_DIR!
      // 等待后台提取(worker 异步)落盘;路径必须在轮询内重算
      // (提取异步完成,提前求值拿到 undefined 永远等不到)
      const memoryRoot = path.join(process.env.XDG_DATA_HOME!, "opencode", "memory")
      const findTopics = () => {
        if (!fs.existsSync(memoryRoot)) return undefined
        const scope = fs.readdirSync(memoryRoot).find((d) => /^[0-9a-f]{40}$/.test(d))
        if (!scope) return undefined
        const topics = path.join(memoryRoot, scope, "topics")
        return fs.existsSync(topics) && fs.readdirSync(topics).some((f) => f.endsWith(".md")) ? topics : undefined
      }
      const hasMemory = yield* Effect.promise(() => waitFor(() => findTopics() !== undefined, 90_000, "记忆落盘"))
      const topicsDir = findTopics()

      if (hasMemory && topicsDir) {
        const topic = fs.readdirSync(topicsDir).find((f) => f.endsWith(".md"))!
        const content = fs.readFileSync(path.join(topicsDir, topic), "utf8")
        report.push(`PASS 记忆已落盘:${topic}`)
        report.push(`     内容:${content.replace(/\n/g, " ⏎ ").slice(0, 160)}`)
        const scope2 = path.basename(path.dirname(topicsDir))
        const idx = fs.readFileSync(path.join(memoryRoot, scope2, "MEMORY.md"), "utf8")
        if (!/蓝|白|配色/.test(idx)) fail("MEMORY.md 索引未包含配色约定")
        else report.push("PASS MEMORY.md 索引包含配色约定")
      } else {
        // 读提取终态精确归因:empty-ok = 模型判定无值得记;all-invalid/all-rejected/
        // parse-error/model-error = 输出/守卫/解析/调用问题
        const outcomes = extractOutcomes(dumpRoot)
        const last = outcomes[outcomes.length - 1]
        fail(`90s 内未见 topics/*.md 落盘;提取终态=${last ?? "(无 dump)"}`)
      }

      // ---- 会话 2:新会话应注入 <memory> ----
      const chat2 = yield* sessions.create({ title: "real-probe-2" })
      yield* prompt.prompt({
        sessionID: chat2.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "新会话:我们项目的视觉配色方案是什么?" }],
      })
      yield* prompt.loop({ sessionID: chat2.id })

      const injected = yield* Effect.promise(() => waitFor(() => {
        return fs.readdirSync(dumpRoot).some((dir) => {
          const files = fs.readdirSync(path.join(dumpRoot, dir)).filter((f) => f.endsWith("_inject.txt"))
          return files.some((f) => fs.readFileSync(path.join(dumpRoot, dir, f), "utf8").includes("<memory>"))
        })
        }, 30_000, "注入 dump"))
      if (injected) {
        const dir = fs.readdirSync(dumpRoot).find((d) =>
          fs.readdirSync(path.join(dumpRoot, d)).some((f) => {
            const c = fs.readFileSync(path.join(dumpRoot, d, f), "utf8")
            return f.endsWith("_inject.txt") && c.includes("<memory>") && c.includes("real-probe-2")
          }),
        )
        const file = dir
          ? fs.readdirSync(path.join(dumpRoot, dir)).find((f) => f.endsWith("_inject.txt"))
          : undefined
        if (file) {
          const sys = fs.readFileSync(path.join(dumpRoot, dir!, file), "utf8")
          report.push("PASS 新会话 system prompt 注入 <memory>")
          const memBlock = sys.slice(sys.indexOf("<memory>"), sys.indexOf("</memory>") + 9)
          report.push(`     注入块:${memBlock.replace(/\n/g, " ⏎ ").slice(0, 200)}`)
          if (!/蓝|白/.test(memBlock)) fail("注入块未包含配色记忆")
        }
      } else {
        fail("未见注入 dump(新会话未注入 <memory>)")
      }

      // ---- 提取 dump 终态与模型原始输出 ----
      const extractFiles: string[] = []
      for (const dir of fs.readdirSync(dumpRoot)) {
        for (const f of fs.readdirSync(path.join(dumpRoot, dir))) {
          if (f.endsWith("_extract.txt")) extractFiles.push(path.join(dumpRoot, dir, f))
        }
      }
      for (const file of extractFiles) {
        const c = fs.readFileSync(file, "utf8")
        const outcome = /outcome:\s*(\S+)/.exec(c)?.[1] ?? "?"
        const cursor = /cursor:\s*(.+)/.exec(c)?.[1]?.trim() ?? "?"
        const raw = c.slice(c.indexOf("RAW MODEL OUTPUT"))
        report.push(`INFO 提取终态=${outcome} 游标=${cursor.slice(0, 60)}`)
        console.log(`\n----- ${path.basename(file)} outcome=${outcome} -----\n${raw.slice(0, 500)}`)
      }
      if (extractFiles.length === 0) fail("无任何提取 dump 落盘")
        }),
      )
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          CrossSpawnSpawner.defaultLayer,
          InstanceStore.defaultLayer.pipe(
            Layer.provide(InstanceBootstrap.defaultLayer),
            Layer.provideMerge(Observability.layer),
          ),
          Session.defaultLayer,
          SessionPrompt.defaultLayer,
        ),
      ),
    ),
  )
}

run()
  .then(() => {
    console.log("\n========== 自测报告 ==========")
    for (const line of report) console.log(line)
    const failed = report.some((l) => l.startsWith("FAIL"))
    console.log(failed ? "\n结论:存在 FAIL 项" : "\n结论:全部通过(真实模型跨会话记忆链路 OK)")
    process.exit(failed ? 1 : 0)
  })
  .catch((e) => {
    console.error("探针异常:", String(e))
    process.exit(1)
  })
