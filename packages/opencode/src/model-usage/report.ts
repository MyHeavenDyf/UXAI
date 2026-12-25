import * as Log from "@opencode-ai/core/util/log"
import { appendFile } from "node:fs/promises"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"
import { modelsApiIdentity } from "@/plugin/model-headers"

const log = Log.create({ service: "model-usage" })

// 每次上报调用都追加一行到独立的 txt 文件；默认放在 opencode 日志目录。
function usageLogFile() {
  return process.env.OCTO_MODEL_USAGE_LOG_FILE?.trim() || path.join(Global.Path.log, "model-usage.txt")
}

function usageUrl() {
  const configured = process.env.OCTO_MODEL_USAGE_URL?.trim()
  if (!configured) return
  try {
    const url = new URL(configured)
    if (url.protocol === "http:" || url.protocol === "https:") return url.toString()
  } catch {}
  log.warn("model usage report skipped: invalid OCTO_MODEL_USAGE_URL")
  return
}

export type ReportModelUsageInput = {
  requestId: string
  provider: string
  modelId: string
  totalTokens: number
  durationMs: number
}

export function modelUsageBody(input: ReportModelUsageInput) {
  const identity = modelsApiIdentity()
  return {
    requestId: input.requestId,
    userUuid: identity?.userId ?? "",
    userAccount: identity?.account ?? "",
    userName: identity?.userName ?? "",
    provider: input.provider,
    modelId: input.modelId,
    totalTokens: Math.max(0, Math.round(input.totalTokens)),
    durationMs: Math.max(0, Math.round(input.durationMs)),
  }
}

// fire-and-forget：与 tool/skill-track.ts 一致，脱离 effect scope 用裸 fetch，
// 失败/超时只 log.warn，不得影响模型请求主流程。
export function reportModelUsage(input: ReportModelUsageInput): void {
  if (!input.requestId || !Number.isFinite(input.totalTokens)) return
  const identity = modelsApiIdentity()
  if (!identity?.account || !identity?.userId) return
  const url = usageUrl()
  if (!url) return
  // 每次真实发生上报都留一条日志（不含 userId/nickName 等个人信息）。
  const record = {
    requestId: input.requestId,
    provider: input.provider,
    modelId: input.modelId,
    totalTokens: Math.max(0, Math.round(input.totalTokens)),
    durationMs: Math.max(0, Math.round(input.durationMs)),
    userAccount: identity.account,
    url,
  }
  log.info("model usage report", record)
  void appendFile(usageLogFile(), `${new Date().toISOString()} ${JSON.stringify(record)}\n`, "utf8").catch(
    (error: unknown) => {
      log.warn("model usage log write failed", {
        path: usageLogFile(),
        error: error instanceof Error ? error.message : String(error),
      })
    },
  )
  void fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(modelUsageBody(input)),
    signal: AbortSignal.timeout(5_000),
  }).then(
    (res) => {
      if (!res.ok) {
        log.warn("model usage report non-ok", {
          requestId: input.requestId,
          status: res.status,
          statusText: res.statusText,
        })
      }
    },
    (error: unknown) => {
      log.warn("model usage report failed", {
        requestId: input.requestId,
        error: error instanceof Error ? error.message : String(error),
      })
    },
  )
}

export * as ModelUsageReport from "./report"
