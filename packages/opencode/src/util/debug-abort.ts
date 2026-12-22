// 临时调试模块：捕获所有 AbortController.abort() 调用
// 目的：定位 LLM 请求报 UND_ERR_ABORTED / AbortError 的真凶
//
// 默认关闭。上一版默认开启导致两个严重问题：
//   1. 每次 abort 都 new Error().stack + 逐帧分类 + 写入完整调用栈（本次日志 85 行堆栈续行）。
//   2. classifyStack 只匹配源码路径（/packages/opencode/ 等），打包产物里帧是
//      app.asar/out/main/chunks/*.js，一律不匹配 → from_user_code 永远为 no，
//      所有 abort 都被降级成 WARN 噪音，分类器完全失效。
//
// 环境变量：
//   - OPENCODE_ABORT_DEBUG=1  显式开启（默认关闭）
//
// 移除方法：删除 packages/opencode/src/index.ts 顶部的 `import "@/util/debug-abort"`，并删除本文件

import * as Log from "@opencode-ai/core/util/log"

const ABORT_DEBUG_ENABLED = process.env.OPENCODE_ABORT_DEBUG === "1"
const MAX_LOGGED_ABORTS = 50
const MAX_FRAMES = 5

// 用独立 service 名创建 logger，便于在主日志里过滤（grep "service=abort-debug"）
const logger = Log.create({ service: "abort-debug" })

let abortCallCount = 0
let loggedCount = 0
const startedAt = new Date().toISOString()

function describeReason(reason: unknown): string {
  if (reason == null) return "<none>"
  if (reason instanceof Error) {
    const causeStr =
      reason.cause instanceof Error ? ` (cause: ${reason.cause.name}: ${reason.cause.message})` : ""
    return `${reason.name}: ${reason.message}${causeStr}`
  }
  if (typeof reason === "string") return reason.slice(0, 1000)
  try {
    return JSON.stringify(reason).slice(0, 1000)
  } catch {
    return String(reason).slice(0, 1000)
  }
}

function isInternalFrame(line: string): boolean {
  return (
    line.includes("node:internal") ||
    line.includes("node:stream") ||
    line.includes("node:http") ||
    line.includes("(node:") ||
    line.includes("node_modules")
  )
}

function isUserCodeFrame(line: string): boolean {
  return (
    line.includes("/packages/opencode/") ||
    line.includes("\\packages\\opencode\\") ||
    line.includes("@opencode-ai") ||
    // 打包产物：app.asar / app.asar.unpacked 下的 chunk 都属于本项目代码。
    line.includes("app.asar") ||
    line.includes("/out/main/chunks/") ||
    line.includes("\\out\\main\\chunks\\")
  )
}

function classifyStack(stackLines: string[]): {
  fromUserCode: boolean
  userCodeFrames: string[]
} {
  const userCodeFrames: string[] = []
  let fromUserCode = false
  for (const line of stackLines.slice(1)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (isInternalFrame(trimmed)) continue
    if (isUserCodeFrame(trimmed)) {
      fromUserCode = true
      userCodeFrames.push(trimmed)
    }
  }
  return { fromUserCode, userCodeFrames }
}

if (ABORT_DEBUG_ENABLED) {
  const origAbort = AbortController.prototype.abort
  // @ts-ignore - patching on purpose
  AbortController.prototype.abort = function patchedAbort(reason?: unknown) {
    abortCallCount++
    // 采样：超过上限后只计数，不再取栈、不再写日志，避免高频 abort 拖垮主链路。
    if (loggedCount >= MAX_LOGGED_ABORTS) return origAbort.call(this, reason)
    loggedCount++

    const stack = new Error().stack ?? "<no stack>"
    const stackLines = stack.split("\n")
    const { fromUserCode, userCodeFrames } = classifyStack(stackLines)
    const reasonStr = describeReason(reason)

    // 不写 full_stack：只保留 top N 帧，异常定位靠 reason + top_frames 足够。
    const payload = {
      seq: abortCallCount,
      from_user_code: fromUserCode ? "YES" : "no",
      reason: reasonStr,
      top_frames: userCodeFrames.slice(0, MAX_FRAMES),
    }

    if (fromUserCode) {
      logger.error(`abort #${abortCallCount} (user-code)`, payload)
    } else {
      logger.warn(`abort #${abortCallCount} (node-internal)`, payload)
    }

    return origAbort.call(this, reason)
  }

  // 启动时打一条标记，用于验证 patch 已生效
  logger.info("monkey-patch installed", { started_at: startedAt, max_logged: MAX_LOGGED_ABORTS })
}
