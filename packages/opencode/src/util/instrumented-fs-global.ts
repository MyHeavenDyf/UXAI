// 全局同步 fs 归因:instrumented-fs 是按模块 opt-in 的 Proxy(换掉该模块自己的
// fs 绑定),拦不到「没接线的模块」和打包进来的三方依赖。本补丁直接改
// node:fs 模块对象上的全部 *Sync 入口——所有「调用期属性访问」的消费方
// (CJS 依赖 cross-spawn/tinyglobby、默认导入风格的本仓模块)全部入环 +
// >50ms 打 sync.slow(与 instrumented-fs 同阈值同格式)。
// 2026-12-21 用户日志:7-21s 零 CPU 环真空停顿全部发生在消息发送路径,
// 已排除 spawn/db(已包装)/已插桩 fs/stdio——本补丁收掉「未插桩同步 fs」
// 这最后的代码侧盲区;若仍真空,则指向进程级挂起(安全软件),由
// OPENCODE_STALL_PROFILER=1 的采样窗口判别(有 DURING 栈=代码阻塞,无=挂起)。
import nodeFs from "node:fs"
import * as Log from "@opencode-ai/core/util/log"
import { recordLoopEnd, recordLoopStart } from "./loop-trace"

const log = Log.create({ service: "fs" })
const SLOW_SYNC_IO_MS = 50
const instrumented = new WeakSet<Function>()

/** instrumented-fs 的 per-module Proxy 用它跳过已全局包装的函数,避免重复入环/重复慢日志。 */
export function isGloballyInstrumented(fn: unknown) {
  return typeof fn === "function" && instrumented.has(fn)
}

function basename(arg: unknown) {
  if (typeof arg !== "string") return `fd:${String(arg)}`
  return arg.split(/[\\/]/).at(-1) || arg
}

function wrap(name: string, fn: (...args: unknown[]) => unknown) {
  const wrapped = function slowLogged(...args: unknown[]) {
    const label = `fs:${name}:${basename(args[0])}`
    recordLoopStart(label)
    const startedAt = Date.now()
    try {
      return fn(...args)
    } finally {
      const durationMs = Date.now() - startedAt
      recordLoopEnd(label, durationMs)
      if (durationMs >= SLOW_SYNC_IO_MS) {
        log.warn("[OCTO-PERF][IO] event=sync.slow", {
          op: name,
          path: typeof args[0] === "string" ? args[0] : `fd:${String(args[0])}`,
          durationMs,
          thresholdMs: SLOW_SYNC_IO_MS,
        })
      }
    }
  }
  instrumented.add(wrapped)
  return wrapped
}

export function instrumentGlobalFs() {
  const target = nodeFs as unknown as Record<string, unknown>
  for (const name of Object.keys(target)) {
    if (!name.endsWith("Sync")) continue
    const fn = target[name]
    if (typeof fn !== "function" || instrumented.has(fn)) continue
    target[name] = wrap(name, fn as (...args: unknown[]) => unknown)
  }
}
