// 进程创建归因:Windows 的 child_process.spawn 返回前同步执行 CreateProcess,
// 企业杀毒逐文件扫描拦截下实测冻结事件循环 13-17s(零 CPU、环内无记录)。
// MCP SDK(StdioClientTransport)在内部 import spawn 自行创建进程,不经我们的
// CrossSpawnSpawner——直接替换 node:child_process 模块对象上的全部创建入口,
// 覆盖「调用期属性访问」的消费方(cross-spawn/SDK CJS 构建/插件安装等)。
// 每次创建带命令入 loop-trace 环(>cp:spawn:cmd … <cp:spawn:cmd),
// >2s 打 cp.spawn.slow(createMs=同步创建耗时,即主线程被冻结的时长)。
// 已知边界:ESM 命名导入(spawn)在链接期绑定原始函数,这类消费方拦不到
// ——MCP 路径另有 transport.start 外层计时兜底(mcp/index.ts)。
import cp from "node:child_process"
import * as Log from "@opencode-ai/core/util/log"
import { recordLoopEnd, recordLoopStart } from "./loop-trace"

const log = Log.create({ service: "child-process" })
const SLOW_SPAWN_MS = 2_000

function firstToken(command: unknown): string {
  const raw: string =
    typeof command === "string"
      ? command.split(/\s+/)[0] ?? ""
      : Array.isArray(command)
        ? String(command[0] ?? "")
        : command && typeof command === "object" && "cmd" in command
          ? firstToken((command as { cmd: unknown }).cmd)
          : ""
  const parts: string[] = raw.split(/[\\/]/)
  return (parts.at(-1) || raw).slice(0, 24)
}

function fullCommand(command: unknown): string {
  const text: string =
    typeof command === "string"
      ? command
      : Array.isArray(command)
        ? command.join(" ")
        : command && typeof command === "object" && "cmd" in command
          ? fullCommand((command as { cmd: unknown }).cmd)
          : String(command)
  return text.replace(/\s+/g, " ").slice(0, 200)
}

const instrumented = new WeakSet<Function>()

function wrap(name: string, fn: (...args: unknown[]) => unknown) {
  const wrapped = function slowLogged(...args: unknown[]) {
    const label = `cp:${name}:${firstToken(args[0])}`
    recordLoopStart(label)
    const startedAt = Date.now()
    try {
      return fn(...args)
    } finally {
      const createMs = Date.now() - startedAt
      recordLoopEnd(label, createMs)
      if (createMs >= SLOW_SPAWN_MS) {
        log.warn("[OCTO-PERF][CP] event=cp.spawn.slow", {
          fn: name,
          command: fullCommand(args[0]),
          createMs,
          thresholdMs: SLOW_SPAWN_MS,
        })
      }
    }
  }
  instrumented.add(wrapped)
  return wrapped
}

export function instrumentChildProcess() {
  const target = cp as unknown as Record<string, unknown>
  for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"] as const) {
    const fn = target[name]
    if (typeof fn !== "function" || instrumented.has(fn)) continue
    target[name] = wrap(name, fn as (...args: unknown[]) => unknown)
  }
}
