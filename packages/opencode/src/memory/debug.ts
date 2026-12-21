import { chmod, mkdir, readdir, rm, stat, unlink, writeFile } from "node:fs/promises"
import os from "os"
import path from "path"
import { Cause, Effect, Exit } from "effect"
import { Token } from "@/util/token"
import { Flag } from "@opencode-ai/core/flag/flag"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "memory.debug" })

// 埋点开关:暂时关闭,默认不落盘;显式设 OCTO_MEMORY_DEBUG=1/true 打开;
// 目录可用 OCTO_MEMORY_DEBUG_DIR 覆盖(测试指向临时目录)
const dumpDir = () => Flag.OCTO_MEMORY_DEBUG_DIR ?? path.join(os.homedir(), ".temp", "auto-memory")

const MAX_FILE_BYTES = 256 * 1024
const MAX_FILES_PER_SESSION = 50
const MAX_SESSION_AGE_MS = 7 * 24 * 60 * 60 * 1000

const stamp = () => {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

// node:fs/promises 的 Effect 包装:失败静默(返回 fallback),不打断 dump 主流程
const attempt = <T>(fn: () => Promise<T>, fallback: T) =>
  Effect.tryPromise(fn).pipe(Effect.catch(() => Effect.succeed(fallback)))

// 一个 session 一个文件夹:<sessionID>_<首次落盘时间戳>;进程重启后按 sessionID 前缀复用已有文件夹。
const sessionDirs = new Map<string, string>()

const sessionDir = Effect.fnUntraced(function* (sessionID: string) {
  const cached = sessionDirs.get(sessionID)
  if (cached) return cached
  const root = dumpDir()
  yield* Effect.tryPromise(() => mkdir(root, { recursive: true }))
  const entries = yield* attempt(() => readdir(root), [] as string[])
  const dir = entries.find((entry) => entry.startsWith(`${sessionID}_`)) ?? `${sessionID}_${stamp()}`
  sessionDirs.set(sessionID, dir)
  return dir
})

const counters = new Map<string, number>()

const next = (sessionID: string) => {
  const counter = (counters.get(sessionID) ?? 0) + 1
  counters.set(sessionID, counter)
  return counter
}

// 脱敏:密钥/凭证模式统一替换,宁可误杀不可漏放(超长 base64/hex 串一并处理)
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{8,}/,
  /(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /(?:api[_-]?key|access[_-]?key|secret|token|password|passwd|authorization)["'\s:=]+[^\s"',;\\]{6,}/i,
  /\b(?:[A-Za-z0-9+/]{40,}={0,2}|[0-9a-fA-F]{32,})\b/,
]

const redact = (value: string) =>
  SECRET_PATTERNS.reduce(
    (text, pattern) => text.replace(new RegExp(pattern.source, pattern.flags + "g"), "[REDACTED]"),
    value,
  )

// 二进制数据降级为占位符,避免把音频/图片原始字节写进 dump
const binaryReplacer = (_key: string, value: unknown) =>
  value instanceof Uint8Array
    ? `<Uint8Array ${value.byteLength} bytes>`
    : value instanceof ArrayBuffer
      ? `<ArrayBuffer ${value.byteLength} bytes>`
      : value

// 安全序列化:循环引用等无法序列化的内容降级为字符串表示,dump 构建绝不抛异常
const stringify = (value: unknown) => {
  try {
    return JSON.stringify(value, binaryReplacer, 2)
  } catch {
    return JSON.stringify(String(value))
  }
}

const isPosix = process.platform !== "win32"

const write = Effect.fnUntraced(function* (sessionID: string, content: string, kind: "inject" | "extract" = "inject") {
  const dir = path.join(dumpDir(), yield* sessionDir(sessionID))
  yield* Effect.tryPromise(() => mkdir(dir, { recursive: true }))
  if (isPosix) yield* Effect.tryPromise(() => chmod(dir, 0o700)).pipe(Effect.ignore)
  const file = path.join(dir, `memory_${stamp()}_no${next(sessionID)}_${kind}.txt`)
  // inject 全文脱敏;extract 的路径/作用域是程序自有元数据(含 40 位 hex 作用域名,
  // 会被长串规则误杀),仅在构造时对模型输出单独脱敏
  let body = kind === "inject" ? redact(content) : content
  if (body.length > MAX_FILE_BYTES) body = body.slice(0, MAX_FILE_BYTES) + "\n... [truncated]\n"
  yield* Effect.tryPromise(() => writeFile(file, body))
  if (isPosix) yield* Effect.tryPromise(() => chmod(file, 0o600)).pipe(Effect.ignore)
  // 调试目录显式打进后端服务日志,远程环境无需猜路径
  log.info("memory debug dump written", { file, kind })
  // 每 session 只保留最近 N 个 dump 文件,按修改时间淘汰旧文件
  const files = yield* attempt(() => readdir(dir), [] as string[])
  const withTime = yield* Effect.forEach(files, (name) =>
    Effect.tryPromise(() => stat(path.join(dir, name))).pipe(
      Effect.map((info) => ({ name, mtime: info.mtimeMs })),
      Effect.catch(() => Effect.succeed(undefined)),
    ),
  )
  const stale = withTime
    .filter((entry): entry is { name: string; mtime: number } => entry !== undefined)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(MAX_FILES_PER_SESSION)
  yield* Effect.forEach(
    stale,
    (entry) => Effect.tryPromise(() => unlink(path.join(dir, entry.name))).pipe(Effect.ignore),
    { discard: true },
  )
})

// 自动清理:超过 7 天未更新的 session 目录整体移除
const cleanup = Effect.fnUntraced(function* () {
  const root = dumpDir()
  const entries = yield* attempt(() => readdir(root), [] as string[])
  const now = Date.now()
  yield* Effect.forEach(
    entries,
    (entry) =>
      Effect.tryPromise(() => stat(path.join(root, entry))).pipe(
        Effect.flatMap((info) =>
          now - info.mtimeMs > MAX_SESSION_AGE_MS
            ? Effect.tryPromise(() => rm(path.join(root, entry), { recursive: true, force: true }))
            : Effect.void,
        ),
        Effect.catch(() => Effect.void),
      ),
    { discard: true },
  )
})

const separator = "=".repeat(80)

// 开关判断在序列化之前(build 是惰性闭包,关闭时零序列化开销);内容构建与写入
// 全部在 exit 隔离区内,任何序列化/IO 异常只 warn,绝不影响 Agent 主流程。
const dump = Effect.fn("MemoryDebug.dump")(function* (sessionID: string, build: () => string, kind: "inject" | "extract" = "inject") {
  if (!Flag.OCTO_MEMORY_DEBUG) return
  const exit = yield* Effect.gen(function* () {
    const content = yield* Effect.try({ try: build, catch: (error) => new Error(String(error)) })
    yield* cleanup()
    yield* write(sessionID, content, kind)
  }).pipe(Effect.exit)
  if (Exit.isFailure(exit)) log.warn("memory debug dump failed", { cause: Cause.squash(exit.cause) })
})

// 提取埋点:无论本次是否生成记忆,全链路每个终态都会落一条现场 dump——
// 区分:合法空数组 empty-ok / 全部校验失败 all-invalid|all-rejected / 模型异常 model-error /
// 解析异常 parse-error / 文件写入异常 persist-error / 成功 applied 等。
// detail 为自由字段(增量消息数、模型原始输出、解析结果、逐条拒绝原因、
// 落盘绝对路径、游标推进/保留原因等),统一脱敏后写入。
export const dumpExtract = Effect.fn("MemoryDebug.dumpExtract")(function* (input: {
  sessionID: string
  model: string
  scope: string
  outcome: string
  cursor: string
  detail: Record<string, unknown>
}) {
  yield* dump(
    input.sessionID,
    () =>
      [
        separator,
        "memory extract dump",
        separator,
        `session:         ${input.sessionID}`,
        `time:            ${new Date().toISOString()}`,
        `scope:           ${input.scope}`,
        `model:           ${input.model}`,
        `outcome:         ${input.outcome}`,
        `cursor:          ${input.cursor}`,
        separator,
        "===== DETAIL (json) =====",
        stringify({ ...input.detail, response: undefined }),
        "",
        input.detail.response === undefined
          ? ""
          : "===== RAW MODEL OUTPUT (before parsing) =====",
        typeof input.detail.response === "string" ? (input.detail.response as string) : "",
        "",
      ]
        .filter((x) => x !== undefined)
        .join("\n"),
    "extract",
  )
})

// 注入埋点:记忆块带进 prompt 时,记录全部上下文(system + tools + messages)与记忆 Token 数,
// 以及记忆注入段(MemoryStore.system 同步耗时)占上下文准备任务(prepareRequest)的时长与比例,
// 连同其余上下文准备阶段(skills/environment/instruction/toModelMessages)各自的耗时
export const dumpInject = Effect.fn("MemoryDebug.dumpInject")(function* (input: {
  sessionID: string
  model: string
  memoryTokens: number
  system: string[]
  modelMsgs: unknown[]
  activeTools: Record<string, unknown>
  /** 记忆注入段(MemoryStore.system)同步耗时 */
  injectDurationMs: number
  /** 上下文准备任务(prepareRequest)从开始到注入时刻的总耗时 */
  prepareDurationMs: number
  /** 上下文准备任务其余各阶段的耗时(ms) */
  stages: { skills: number; environment: number; instruction: number; toModelMessages: number }
}) {
  const injectSharePct =
    input.prepareDurationMs > 0 ? Math.round((input.injectDurationMs / input.prepareDurationMs) * 1000) / 10 : 0
  if (Flag.OCTO_MEMORY_DEBUG)
    log.info("memory inject timing", {
      sessionID: input.sessionID,
      model: input.model,
      injectDurationMs: input.injectDurationMs,
      prepareDurationMs: input.prepareDurationMs,
      injectSharePct,
      stages: input.stages,
    })
  yield* dump(input.sessionID, () =>
    [
      separator,
      `memory inject dump`,
      separator,
      `session:         ${input.sessionID}`,
      `time:            ${new Date().toISOString()}`,
      `model:           ${input.model}`,
      `memory tokens:   ${input.memoryTokens}`,
      `inject duration: ${input.injectDurationMs} ms   (MemoryStore.system 同步耗时)`,
      `prepare duration:${input.prepareDurationMs} ms   (prepareRequest 上下文准备任务总耗时)`,
      `inject share:    ${injectSharePct}%  (记忆注入占上下文准备任务)`,
      ...Object.entries(input.stages).map(([stage, ms]) => `stage ${stage.padEnd(15)}  ${ms} ms`),
      `tool count:      ${Object.keys(input.activeTools).length}`,
      `message count:   ${input.modelMsgs.length}`,
      `tokens system:   ${Token.estimateValue(input.system)}`,
      `tokens messages: ${Token.estimateValue(input.modelMsgs)}`,
      `tokens tools:    ${Token.estimateValue(input.activeTools)}`,
      `tokens total:    ${Token.estimateValue([input.system, input.modelMsgs, input.activeTools])}`,
      separator,
      "",
      "===== SYSTEM PROMPT =====",
      input.system.join("\n\n"),
      "",
      "===== TOOLS =====",
      stringify(input.activeTools),
      "",
      "===== MESSAGES PREPARED FOR THE AI =====",
      stringify(input.modelMsgs),
      "",
    ].join("\n"),
  )
})

export * as MemoryDebug from "./debug"
