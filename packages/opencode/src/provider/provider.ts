import os from "os"
import { createHash } from "node:crypto"
import fuzzysort from "fuzzysort"
import { Config } from "@/config/config"
import { mapValues, mergeDeep, omit, pickBy, sortBy } from "remeda"
import { APICallError, EmptyResponseBodyError, NoSuchModelError, type Provider as SDK } from "ai"
import * as Log from "@opencode-ai/core/util/log"
import { Npm } from "@opencode-ai/core/npm"
import { Hash } from "@opencode-ai/core/util/hash"
import { Plugin } from "../plugin"
import { type LanguageModelV3 } from "@ai-sdk/provider"
import * as ModelsDev from "./models"
import { Auth } from "../auth"
import { Env } from "../env"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { Flag } from "@opencode-ai/core/flag/flag"
import { zod } from "@/util/effect-zod"
import { namedSchemaError } from "@/util/named-schema-error"
import { iife } from "@/util/iife"
import { Global } from "@opencode-ai/core/global"
import path from "path"
import { pathToFileURL } from "url"
import { Effect, Layer, Context, Option, Schema, Types } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { InstanceState } from "@/effect/instance-state"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { isRecord } from "@/util/record"
import { optionalOmitUndefined, withStatics } from "@/util/schema"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"

import * as ProviderTransform from "./transform"
import { ModelID, ProviderID } from "./schema"
import { AuthError } from "@/session/message"
import {
  modelRequestBody,
  modelRequestBodyMetadata,
  modelRequestBodyString,
  modelsApiCatalog,
  modelsApiCatalogCached,
  modelsApiGeneration,
  modelsApiProviderUrlCached,
} from "@/plugin/model-headers"

const log = Log.create({ service: "provider" })
const decodeModelsApiProvider = Schema.decodeUnknownOption(ModelsDev.Provider)

export const Event = {
  Updated: BusEvent.define(
    "provider.updated",
    Schema.Struct({ providerIDs: Schema.optional(Schema.Array(Schema.String)) }),
  ),
}

function shouldUseCopilotResponsesApi(modelID: string): boolean {
  const match = /^gpt-(\d+)/.exec(modelID)
  if (!match) return false
  return Number(match[1]) >= 5 && !modelID.startsWith("gpt-5-mini")
}

// 临时调试：捕获 LLM fetch 全生命周期，定位 AbortError / UND_ERR_ABORTED 真凶
// 移除方法：删除本块（fetch-debug logger + helpers），并把下方 options["fetch"] 包装器改回原样
//
// 默认关闭：这套诊断在每次 LLM fetch 的热路径上捕获调用栈、解析整个请求体并把请求全文落盘
// （单行日志可达 MB 级）。排查 AbortError / UND_ERR_ABORTED 时用 OPENCODE_FETCH_DEBUG=1 打开。
const FETCH_DEBUG_ENABLED = process.env.OPENCODE_FETCH_DEBUG === "1"
const fetchDebug: Pick<Log.Logger, "debug" | "info" | "warn" | "error"> = FETCH_DEBUG_ENABLED
  ? Log.create({ service: "fetch-debug" })
  : { debug() {}, info() {}, warn() {}, error() {} }
let fetchDebugSeq = 0

function describeAbortReason(sig: any): string {
  if (!sig?.reason) return "<none>"
  const r = sig.reason
  if (r instanceof Error) {
    const causeStr = r.cause instanceof Error ? ` (cause: ${r.cause.name}: ${r.cause.message})` : ""
    return `${r.name}: ${r.message}${causeStr}`
  }
  try {
    return JSON.stringify(r).slice(0, 500)
  } catch {
    return String(r).slice(0, 500)
  }
}

function describeError(e: any): Record<string, any> {
  if (e == null) return { value: String(e) }
  const out: Record<string, any> = {}
  if (e instanceof Error) {
    out.name = e.name
    out.message = e.message
    out.stack = (e.stack ?? "").slice(0, 4000)
    if (e.cause != null) {
      out.cause =
        e.cause instanceof Error
          ? { name: e.cause.name, message: e.cause.message, code: (e.cause as any).code }
          : String(e.cause).slice(0, 500)
    }
  } else {
    out.value = String(e).slice(0, 500)
  }
  // Node / undici / Bun 系统错误字段
  for (const k of [
    "code",
    "errno",
    "syscall",
    "systemCall",
    "address",
    "port",
    "dest",
    "source",
    "path",
    "hostname",
    "type",
    "url",
    "method",
    "aborted",
    "name",
  ]) {
    if (typeof (e as any)?.[k] !== "undefined") out[k] = (e as any)[k]
  }
  // 兜底：所有自身可枚举属性
  try {
    for (const [k, v] of Object.entries(e as object)) {
      if (k in out) continue
      if (typeof v === "function") continue
      try {
        out[k] = JSON.parse(JSON.stringify(v))
      } catch {
        out[k] = String(v).slice(0, 200)
      }
    }
  } catch {}
  return out
}

const SENSITIVE_HEADER_KEYS = new Set([
  "authorization",
  "octo-authorization",
  "ascend-authorization",
  "uiplustoken",
  "x-api-key",
  "api-key",
  "apikey",
  "cookie",
  "set-cookie",
  "x-auth-token",
  "proxy-authorization",
])

/** Headers that count as an explicit credential when judging "is a key configured". */
const AUTH_HEADER_KEYS = new Set(["authorization", "x-api-key", "api-key", "apikey"])

function sanitizeHeaders(input: Headers | Record<string, string> | undefined | null): Record<string, string> {
  if (!input) return {}
  const out: Record<string, string> = {}
  const entries: Iterable<[string, string]> = input instanceof Headers ? input.entries() : Object.entries(input)
  for (const [k, v] of entries) {
    if (SENSITIVE_HEADER_KEYS.has(k.toLowerCase())) {
      const s = String(v)
      out[k] = s.length > 12 ? `${s.slice(0, 6)}…${s.slice(-4)} (${s.length} chars)` : `<${s.length} chars>`
    } else {
      out[k] = String(v)
    }
  }
  return out
}

function describeInit(init: any): Record<string, any> {
  if (!init) return {}
  const out: Record<string, any> = {}
  for (const k of Object.keys(init)) {
    const v = (init as any)[k]
    if (k.toLowerCase() === "headers") {
      out.headers = sanitizeHeaders(v as Headers)
    } else if (k === "body") {
      if (typeof v === "string") {
        out.body_summary = { kind: "string", length: v.length }
        try {
          const parsed = JSON.parse(v)
          if (parsed && typeof parsed === "object") {
            // 只记顶层 key 列表：把整个 body（messages / tools / tool results）落盘会产生 MB 级日志行，
            // 也让每次 fetch 都在主线程上多一次全量 JSON.parse。value 一律不输出，无需脱敏分支。
            out.body_keys = Object.keys(parsed)
          }
        } catch {
          // 非 JSON body：只记长度，不落盘内容。
          out.body_summary = { kind: "string", length: v.length, json: false }
        }
      } else if (v == null) {
        out.body_summary = { kind: "null" }
      } else {
        out.body_summary = { kind: typeof v, ctor: v?.constructor?.name }
      }
    } else if (k === "signal") {
      out.signal = {
        present: true,
        aborted: v?.aborted === true,
        reason: v?.aborted === true ? describeAbortReason(v) : null,
      }
    } else if (typeof v === "function") {
      out[k] = `<function ${v.name || "anonymous"}>`
    } else if (typeof v === "object" && v !== null) {
      out[k] = `<${v.constructor?.name ?? "object"}>`
    } else {
      out[k] = v
    }
  }
  return out
}

function describeRequest(req: any): Record<string, any> {
  if (!req || typeof req !== "object") return { kind: "non-object", value: String(req).slice(0, 200) }
  if (typeof req.url !== "string") return { kind: "no-url", ctor: req.constructor?.name }
  return {
    kind: "Request",
    url: req.url,
    method: req.method,
    mode: req.mode,
    credentials: req.credentials,
    cache: req.cache,
    redirect: req.redirect,
    referrer: req.referrer,
    integrity: req.integrity,
    keepalive: req.keepalive,
    signal_present: !!req.signal,
    signal_aborted: req.signal?.aborted === true,
    signal_reason: req.signal?.aborted === true ? describeAbortReason(req.signal) : null,
    headers: sanitizeHeaders(req.headers),
  }
}

function attachSourceListener(
  sig: AbortSignal | undefined | null,
  source: string,
  fire: (source: string, sig: AbortSignal) => void,
): () => void {
  if (!sig) return () => {}
  if (sig.aborted) {
    fire(source + "(pre-aborted)", sig)
    return () => {}
  }
  const listener = () => fire(source, sig)
  sig.addEventListener("abort", listener, { once: true })
  return () => sig.removeEventListener("abort", listener)
}

export function wrapBodyForDebug(
  res: Response,
  seq: number,
  startMs: number,
  enabled = process.env.OPENCODE_FETCH_BODY_DEBUG === "1",
): Response {
  if (!enabled || !res.body) return res
  let debugBody: ReadableStream<Uint8Array>
  let passthroughBody: ReadableStream<Uint8Array>
  try {
    ;[debugBody, passthroughBody] = res.body.tee()
  } catch (e) {
    try {
      fetchDebug.error(`fetch #${seq} wrapBodyForDebug tee threw`, {
        seq,
        error: describeError(e),
        locked: res.body.locked,
      })
    } catch {}
    // tee() failed before creating branches. Only the untouched original
    // response is safe to return; a locked body must keep its real error.
    if (!res.body.locked) return res
    throw e
  }
  try {
    const wrapped = new Response(passthroughBody, {
      headers: new Headers(res.headers),
      status: res.status,
      statusText: res.statusText,
    })
    void consumeForDebug(debugBody, seq, startMs)
    return wrapped
  } catch (e) {
    // After a successful tee(), res.body is locked/disturbed. Never fall back
    // to it; cancel both branches and preserve the construction error.
    void debugBody.cancel(e).catch(() => {})
    void passthroughBody.cancel(e).catch(() => {})
    try {
      fetchDebug.error(`fetch #${seq} wrapBodyForDebug init threw after tee`, {
        seq,
        error: describeError(e),
      })
    } catch {}
    throw e
  }
}

async function consumeForDebug(stream: ReadableStream<Uint8Array>, seq: number, startMs: number) {
  const reader = stream.getReader()
  let chunkCount = 0
  let totalBytes = 0
  let firstChunkMs: number | null = null
  let lastChunkMs: number | null = null
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) {
        fetchDebug.info(`fetch #${seq} body done`, {
          seq,
          chunk_count: chunkCount,
          total_bytes: totalBytes,
          first_chunk_ms: firstChunkMs,
          last_chunk_ms: lastChunkMs,
          total_ms: Date.now() - startMs,
        })
        return
      }
      chunkCount++
      totalBytes += value.byteLength
      const now = Date.now() - startMs
      const delta = lastChunkMs !== null ? now - lastChunkMs : null
      lastChunkMs = now
      if (chunkCount === 1) {
        firstChunkMs = now
        const previewBytes = value.slice(0, 512)
        let preview: string
        try {
          preview = new TextDecoder().decode(previewBytes)
        } catch {
          preview = `<${previewBytes.byteLength} bytes, decode failed>`
        }
        fetchDebug.info(`fetch #${seq} body first chunk`, {
          seq,
          size: value.byteLength,
          at_ms: now,
          preview,
        })
      } else if (chunkCount <= 5 || chunkCount % 50 === 0) {
        fetchDebug.info(`fetch #${seq} body chunk #${chunkCount}`, {
          seq,
          size: value.byteLength,
          at_ms: now,
          delta_ms: delta,
        })
      }
    }
  } catch (e) {
    try {
      fetchDebug.error(`fetch #${seq} body read threw`, {
        seq,
        chunk_count: chunkCount,
        total_bytes: totalBytes,
        at_ms: Date.now() - startMs,
        error: describeError(e),
      })
    } catch {}
  } finally {
    try {
      reader.releaseLock()
    } catch {}
  }
}

// 正式业务代码：本地 provider 直连 dispatcher
// 背景：octo AI 等本地预配 provider 走华为内网域名（octoai-llm.ucd.huawei.com 等），
// 在某些用户机器上（系统代理 / ClashX 增强模式 / Surge / TUN 模式 / 公司网关）会出现
// 6 秒规律 fetch failed with "Request was cancelled." code: 0（signal 全程未 abort），
// 参见 https://github.com/nodejs/undici/issues/2161。
// 解决方案：针对本地 provider 强制使用无代理 dispatcher，并保留有限的 header/body/connect timeout，绕过系统代理。
//
// 可通过环境变量关闭：OPENCODE_DISABLE_BYPASS_DISPATCHER=1
const LOCAL_PROVIDER_IDS = new Set(["bpit-beta"])
const REMOVED_PROVIDER_IDS = new Set(["opencode", "bpit"])
const LOCAL_PROVIDER_HOST_PATTERNS = [/\.huawei\.com$/i, /^localhost$/i, /^127\.0\.0\.\d+$/, /^::1$/]
const LOCAL_PROVIDER_DISPATCHER_TIMEOUT_MS = 10 * 60 * 1000

let _bypassDispatcher: any = null
let _bypassDispatcherInited = false
async function getBypassDispatcher(): Promise<any | null> {
  if (_bypassDispatcherInited) return _bypassDispatcher
  _bypassDispatcherInited = true
  // Bun.fetch 不读 HTTP_PROXY，无需修复
  if (typeof process === "undefined" || !process.versions?.node) return null
  if (process.env.OPENCODE_DISABLE_BYPASS_DISPATCHER === "1") return null
  try {
    const mod = await import("undici")
    _bypassDispatcher = new mod.Agent({
      // Undici dispatcher 超时（当前 10 分钟；不是本地 SSE idle fallback）：覆盖上游长时间不返回 header/body 的情况。
      headersTimeout: LOCAL_PROVIDER_DISPATCHER_TIMEOUT_MS,
      bodyTimeout: LOCAL_PROVIDER_DISPATCHER_TIMEOUT_MS,
      // 连接建立仍给 30s 兜底
      connectTimeout: 30_000,
      // 短 keepalive，避免连接池里的陈旧连接被服务端 RST
      keepAliveTimeout: 1_000,
      keepAliveMaxTimeout: 5_000,
    })
    return _bypassDispatcher
  } catch {
    return null
  }
}

function shouldUseBypassDispatcher(providerID: string, url: string): boolean {
  if (LOCAL_PROVIDER_IDS.has(providerID)) return true
  try {
    const u = new URL(url)
    for (const pattern of LOCAL_PROVIDER_HOST_PATTERNS) {
      if (pattern.test(u.hostname)) return true
    }
  } catch {}
  return false
}

export type SSEStreamContext = {
  providerID?: string
  modelID?: string
  sessionID?: string
  parentSessionID?: string
  gatewayRequestID?: string
  dispatcherActive?: boolean
  optionsTimeoutMs?: number | false | null
  chunkTimeoutMs?: number | null
  responseHeadersMs?: number
  requestStartedAt?: number
}

function sseContextFields(context: SSEStreamContext | undefined) {
  return {
    provider_id: context?.providerID ?? null,
    model_id: context?.modelID ?? null,
    session_id: context?.sessionID ?? null,
    parent_session_id: context?.parentSessionID ?? null,
    gateway_request_id: context?.gatewayRequestID ?? null,
    dispatcher_active: context?.dispatcherActive ?? null,
    options_timeout_ms: context?.optionsTimeoutMs ?? null,
    chunk_timeout_ms: context?.chunkTimeoutMs ?? null,
    response_headers_ms: context?.responseHeadersMs ?? null,
    request_started_at: context?.requestStartedAt ?? null,
  }
}

export function wrapSSE(
  res: Response,
  ms: number,
  ctl: AbortController | undefined,
  seq?: number,
  cleanup?: () => void,
  context?: SSEStreamContext,
) {
  let cleaned = false
  const done = () => {
    if (cleaned) return
    cleaned = true
    try {
      cleanup?.()
    } catch {}
  }
  if (!res.body) {
    done()
    return res
  }
  if (!res.headers.get("content-type")?.includes("text/event-stream")) {
    done()
    return res
  }

  let reader: ReadableStreamDefaultReader<Uint8Array>
  try {
    reader = res.body.getReader()
  } catch (error) {
    done()
    throw error
  }
  let pullCount = 0
  const pullStartMs = Date.now()
  let finished = false
  let cancelled = false
  let readerReleased = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutMs = typeof ms === "number" && ms > 0 ? ms : 0
  const timed = timeoutMs > 0 && ctl !== undefined
  let timedOut = false
  let chunkCount = 0
  let totalBytes = 0
  let firstChunkAt: number | undefined
  let lastChunkAt: number | undefined

  const clearTimer = () => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }
  const releaseReader = () => {
    if (readerReleased) return
    readerReleased = true
    try {
      reader.releaseLock()
    } catch {}
  }
  const summary = (reason: "ended" | "error" | "timeout" | "cancelled", extra: Record<string, unknown> = {}) => ({
    seq,
    reason,
    pull_count: pullCount,
    chunk_count: chunkCount,
    received_bytes: totalBytes,
    first_body_chunk_ms: firstChunkAt ?? null,
    last_body_chunk_ms: lastChunkAt ?? null,
    body_ended: reason === "ended",
    total_ms: Date.now() - pullStartMs,
    ...sseContextFields(context),
    ...extra,
  })

  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (finished || cancelled) return
      pullCount++
      let part: { done: boolean; value?: Uint8Array }
      try {
        part = await (timed
          ? new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
              const id = setTimeout(() => {
                if (timer === id) timer = undefined
                timedOut = true
                const err = new Error("SSE read timed out")
                if (FETCH_DEBUG_ENABLED && seq !== undefined) {
                  fetchDebug.error(`fetch #${seq} SSE chunk timeout fired`, {
                    ...summary("timeout", { message: err.message }),
                  })
                }
                ctl?.abort(err)
                reject(err)
              }, timeoutMs)
              timer = id
              reader.read().then(
                (value) => {
                  if (timer === id) {
                    clearTimeout(id)
                    timer = undefined
                  }
                  resolve(value)
                },
                (err) => {
                  if (timer === id) {
                    clearTimeout(id)
                    timer = undefined
                  }
                  reject(err)
                },
              )
            })
          : reader.read())
      } catch (error) {
        clearTimer()
        if (finished || cancelled) return
        finished = true
        if (FETCH_DEBUG_ENABLED && seq !== undefined && !timedOut) {
          fetchDebug.error(`fetch #${seq} SSE body read failed`, {
            ...summary("error", { body_error: describeError(error) }),
          })
        }
        try {
          await reader.cancel(error)
        } catch {}
        releaseReader()
        done()
        throw error
      }
      if (finished || cancelled) return
      if (part.value !== undefined) {
        chunkCount++
        totalBytes += part.value.byteLength
        const at = Date.now() - pullStartMs
        firstChunkAt ??= at
        lastChunkAt = at
      }
      if (part.done) {
        finished = true
        clearTimer()
        if (FETCH_DEBUG_ENABLED && seq !== undefined) {
          fetchDebug.info(`fetch #${seq} SSE stream ended`, summary("ended"))
        }
        releaseReader()
        done()
        try {
          ctrl.close()
        } catch {}
        return
      }
      try {
        if (part.value !== undefined) ctrl.enqueue(part.value)
      } catch (error) {
        finished = true
        clearTimer()
        if (FETCH_DEBUG_ENABLED && seq !== undefined) {
          fetchDebug.error(`fetch #${seq} SSE enqueue failed`, {
            ...summary("error", { body_error: describeError(error) }),
          })
        }
        ctl?.abort(error)
        try {
          await reader.cancel(error)
        } catch {}
        releaseReader()
        done()
      }
    },
    async cancel(reason) {
      if (cancelled) return
      cancelled = true
      clearTimer()
      if (FETCH_DEBUG_ENABLED && seq !== undefined) {
        fetchDebug.warn(`fetch #${seq} SSE consumer cancelled`, {
          ...summary("cancelled", { abort_reason: describeAbortReason({ reason } as any) }),
        })
      }
      ctl?.abort(reason)
      try {
        await reader.cancel(reason)
      } catch {}
      releaseReader()
      done()
    },
  })

  try {
    return new Response(body, {
      headers: new Headers(res.headers),
      status: res.status,
      statusText: res.statusText,
    })
  } catch (error) {
    cancelled = true
    clearTimer()
    ctl?.abort(error)
    void reader.cancel(error).catch(() => {})
    releaseReader()
    done()
    throw error
  }
}

function googleVertexAnthropicBaseURL(project: string | undefined, location: string | undefined) {
  if (!project) return
  if (location !== "eu" && location !== "us") return
  // Continental multi-regions require Regional Endpoint Platform domains.
  return `https://aiplatform.${location}.rep.googleapis.com/v1/projects/${project}/locations/${location}/publishers/anthropic/models`
}

function googleVertexEndpoint(location: string) {
  if (location === "global") return "aiplatform.googleapis.com"
  if (location === "eu" || location === "us") return `aiplatform.${location}.rep.googleapis.com`
  return `${location}-aiplatform.googleapis.com`
}

type BundledSDK = {
  languageModel(modelId: string): LanguageModelV3
  chat?: (modelId: string) => LanguageModelV3
  responses?: (modelId: string) => LanguageModelV3
}

const BUNDLED_PROVIDERS: Record<string, () => Promise<(opts: any) => BundledSDK>> = {
  "@ai-sdk/amazon-bedrock": () => import("@ai-sdk/amazon-bedrock").then((m) => m.createAmazonBedrock),
  "@ai-sdk/amazon-bedrock/mantle": () => import("@ai-sdk/amazon-bedrock/mantle").then((m) => m.createBedrockMantle),
  "@ai-sdk/anthropic": () => import("@ai-sdk/anthropic").then((m) => m.createAnthropic),
  "@ai-sdk/azure": () => import("@ai-sdk/azure").then((m) => m.createAzure),
  "@ai-sdk/google": () => import("@ai-sdk/google").then((m) => m.createGoogleGenerativeAI),
  "@ai-sdk/google-vertex": () => import("@ai-sdk/google-vertex").then((m) => m.createVertex),
  "@ai-sdk/google-vertex/anthropic": () =>
    import("@ai-sdk/google-vertex/anthropic").then((m) => m.createVertexAnthropic),
  "@ai-sdk/openai": () => import("@ai-sdk/openai").then((m) => m.createOpenAI),
  "@ai-sdk/openai-compatible": () => import("@ai-sdk/openai-compatible").then((m) => m.createOpenAICompatible),
  "@openrouter/ai-sdk-provider": () => import("@openrouter/ai-sdk-provider").then((m) => m.createOpenRouter),
  "@ai-sdk/xai": () => import("@ai-sdk/xai").then((m) => m.createXai),
  "@ai-sdk/mistral": () => import("@ai-sdk/mistral").then((m) => m.createMistral),
  "@ai-sdk/groq": () => import("@ai-sdk/groq").then((m) => m.createGroq),
  "@ai-sdk/deepinfra": () => import("@ai-sdk/deepinfra").then((m) => m.createDeepInfra),
  "@ai-sdk/cerebras": () => import("@ai-sdk/cerebras").then((m) => m.createCerebras),
  "@ai-sdk/cohere": () => import("@ai-sdk/cohere").then((m) => m.createCohere),
  "@ai-sdk/gateway": () => import("@ai-sdk/gateway").then((m) => m.createGateway),
  "@ai-sdk/togetherai": () => import("@ai-sdk/togetherai").then((m) => m.createTogetherAI),
  "@ai-sdk/perplexity": () => import("@ai-sdk/perplexity").then((m) => m.createPerplexity),
  "@ai-sdk/vercel": () => import("@ai-sdk/vercel").then((m) => m.createVercel),
  "@ai-sdk/alibaba": () => import("@ai-sdk/alibaba").then((m) => m.createAlibaba),
  "gitlab-ai-provider": () => import("gitlab-ai-provider").then((m) => m.createGitLab),
  "@ai-sdk/github-copilot": () => import("./sdk/copilot/copilot-provider").then((m) => m.createOpenaiCompatible),
  "venice-ai-sdk-provider": () => import("venice-ai-sdk-provider").then((m) => m.createVenice),
}

type CustomModelLoader = (
  sdk: any,
  modelID: string,
  options?: Record<string, any>,
  model?: Model,
) => Promise<any>
type CustomVarsLoader = (options: Record<string, any>) => Record<string, string>
type CustomDiscoverModels = () => Promise<Record<string, Model>>
type CustomLoader = (provider: Info) => Effect.Effect<{
  autoload: boolean
  getModel?: CustomModelLoader
  vars?: CustomVarsLoader
  options?: Record<string, any>
  discoverModels?: CustomDiscoverModels
}>

type CustomDep = {
  auth: (id: string) => Effect.Effect<Auth.Info | undefined>
  config: () => Effect.Effect<Config.Info>
  env: () => Effect.Effect<Record<string, string | undefined>>
  get: (key: string) => Effect.Effect<string | undefined>
}

function useLanguageModel(sdk: any) {
  return sdk.responses === undefined && sdk.chat === undefined
}

function selectAzureLanguageModel(sdk: any, modelID: string, useChat: boolean) {
  if (useChat && sdk.chat) return sdk.chat(modelID)
  if (sdk.responses) return sdk.responses(modelID)
  if (sdk.messages) return sdk.messages(modelID)
  if (sdk.chat) return sdk.chat(modelID)
  return sdk.languageModel(modelID)
}

function selectBedrockMantleLanguageModel(sdk: BundledSDK, modelID: string) {
  if (modelID === "openai.gpt-oss-safeguard-20b" || modelID === "openai.gpt-oss-safeguard-120b")
    return sdk.chat?.(modelID) ?? sdk.languageModel(modelID)
  return sdk.responses?.(modelID) ?? sdk.languageModel(modelID)
}

function custom(dep: CustomDep): Record<string, CustomLoader> {
  return {
    anthropic: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "anthropic-beta": "interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14",
          },
        },
      }),
    "bpit-beta": Effect.fnUntraced(function* (input: Info) {
      input.name = "BPIT Beta"

      const snapshot = yield* Effect.tryPromise({
        try: () =>
          import("./models-snapshot.js").then((m) => m.snapshot as Record<string, ModelsDev.Provider> | undefined),
        catch: () => undefined,
      }).pipe(Effect.catch(() => Effect.succeed(undefined)))

      const bpitBetaProvider = snapshot?.["bpit-beta"]
      if (bpitBetaProvider) {
        const models: Record<string, Model> = {}
        for (const [key, model] of Object.entries(bpitBetaProvider.models)) {
          models[key] = fromModelsDevModel(bpitBetaProvider, model)
        }
        input.models = models
      }

      return {
        autoload: true,
        options: {},
      }
    }),
    openai: () =>
      Effect.succeed({
        autoload: false,
        async getModel(sdk: any, modelID: string, _options?: Record<string, any>) {
          return sdk.responses(modelID)
        },
        options: {},
      }),
    xai: () =>
      Effect.succeed({
        autoload: false,
        async getModel(sdk: any, modelID: string, _options?: Record<string, any>) {
          return sdk.responses(modelID)
        },
        options: {},
      }),
    "github-copilot": () =>
      Effect.succeed({
        autoload: false,
        async getModel(sdk: any, modelID: string, _options?: Record<string, any>) {
          if (useLanguageModel(sdk)) return sdk.languageModel(modelID)
          return shouldUseCopilotResponsesApi(modelID) ? sdk.responses(modelID) : sdk.chat(modelID)
        },
        options: {},
      }),
    azure: Effect.fnUntraced(function* (provider: Info) {
      const env = yield* dep.env()
      const auth = yield* dep.auth(provider.id)
      const resource = iife(() => {
        return [
          provider.options?.resourceName,
          auth?.type === "api" ? auth.metadata?.resourceName : undefined,
          auth?.type === "oauth" ? auth.accountId : undefined,
          env["AZURE_RESOURCE_NAME"],
        ].find((name) => typeof name === "string" && name.trim() !== "")
      })

      if (!resource && !provider.options?.baseURL) {
        return {
          autoload: false,
          async getModel() {
            throw new Error(
              "AZURE_RESOURCE_NAME is missing, set it using env var or reconnecting the azure provider and setting it",
            )
          },
        }
      }

      return {
        autoload: false,
        async getModel(sdk: any, modelID: string, options?: Record<string, any>) {
          return selectAzureLanguageModel(sdk, modelID, Boolean(options?.["useCompletionUrls"]))
        },
        options: {
          resourceName: resource,
        },
        vars(_options): Record<string, string> {
          if (resource) {
            return {
              AZURE_RESOURCE_NAME: resource,
            }
          }
          return {}
        },
      }
    }),
    "azure-cognitive-services": Effect.fnUntraced(function* (provider: Info) {
      const resourceName = yield* dep.get("AZURE_COGNITIVE_SERVICES_RESOURCE_NAME")
      return {
        autoload: false,
        async getModel(sdk: any, modelID: string, options?: Record<string, any>) {
          return selectAzureLanguageModel(sdk, modelID, Boolean(options?.["useCompletionUrls"]))
        },
        options: {
          baseURL: resourceName
            ? `https://${resourceName}.cognitiveservices.azure.com/openai${provider.options?.useDeploymentBasedUrls ? "" : "/v1"}`
            : undefined,
        },
      }
    }),
    "amazon-bedrock": Effect.fnUntraced(function* () {
      const providerConfig = (yield* dep.config()).provider?.["amazon-bedrock"]
      const auth = yield* dep.auth("amazon-bedrock")
      const env = yield* dep.env()

      // Region precedence: 1) config file, 2) env var, 3) default
      const configRegion = providerConfig?.options?.region
      const envRegion = env["AWS_REGION"]
      const defaultRegion = configRegion ?? envRegion ?? "us-east-1"

      // Profile: config file takes precedence over env var
      const configProfile = providerConfig?.options?.profile
      const envProfile = env["AWS_PROFILE"]
      const profile = configProfile ?? envProfile

      const awsAccessKeyId = env["AWS_ACCESS_KEY_ID"]

      // TODO: Using process.env directly because Env.set only updates a process.env shallow copy,
      // until the scope of the Env API is clarified (test only or runtime?)
      const awsBearerToken = iife(() => {
        const envToken = process.env.AWS_BEARER_TOKEN_BEDROCK
        if (envToken) return envToken
        if (auth?.type === "api") {
          process.env.AWS_BEARER_TOKEN_BEDROCK = auth.key
          return auth.key
        }
        return undefined
      })

      const awsWebIdentityTokenFile = env["AWS_WEB_IDENTITY_TOKEN_FILE"]

      const containerCreds = Boolean(
        process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI,
      )

      if (!profile && !awsAccessKeyId && !awsBearerToken && !awsWebIdentityTokenFile && !containerCreds)
        return { autoload: false }

      const { fromNodeProviderChain } = yield* Effect.promise(() => import("@aws-sdk/credential-providers"))

      const providerOptions: Record<string, any> = {
        region: defaultRegion,
      }

      // Only use credential chain if no bearer token exists
      // Bearer token takes precedence over credential chain (profiles, access keys, IAM roles, web identity tokens)
      if (!awsBearerToken) {
        // Build credential provider options (only pass profile if specified)
        const credentialProviderOptions = profile ? { profile } : {}

        providerOptions.credentialProvider = fromNodeProviderChain(credentialProviderOptions)
      }

      // Add custom endpoint if specified (endpoint takes precedence over baseURL)
      const endpoint = providerConfig?.options?.endpoint ?? providerConfig?.options?.baseURL
      if (endpoint) {
        providerOptions.baseURL = endpoint
      }

      return {
        autoload: true,
        options: providerOptions,
        async getModel(sdk: any, modelID: string, options?: Record<string, any>, model?: Model) {
          if (model?.api.npm === "@ai-sdk/amazon-bedrock/mantle") return selectBedrockMantleLanguageModel(sdk, modelID)

          // Skip region prefixing if model already has a cross-region inference profile prefix
          // Models from models.dev may already include prefixes like us., eu., global., etc.
          if (modelID.startsWith("arn:")) {
            return sdk.languageModel(modelID)
          }

          const crossRegionPrefixes = ["global.", "us.", "eu.", "jp.", "apac.", "au."]
          if (crossRegionPrefixes.some((prefix) => modelID.startsWith(prefix))) {
            return sdk.languageModel(modelID)
          }

          // Region resolution precedence (highest to lowest):
          // 1. options.region from opencode.json provider config
          // 2. defaultRegion from AWS_REGION environment variable
          // 3. Default "us-east-1" (baked into defaultRegion)
          const region = options?.region ?? defaultRegion

          let regionPrefix = region.split("-")[0]

          switch (regionPrefix) {
            case "us": {
              const modelRequiresPrefix = [
                "nova-micro",
                "nova-lite",
                "nova-pro",
                "nova-premier",
                "nova-2",
                "claude",
                "deepseek.r1",
              ].some((m) => modelID.includes(m))
              const isGovCloud = region.startsWith("us-gov")
              if (modelRequiresPrefix && !isGovCloud) {
                modelID = `${regionPrefix}.${modelID}`
              }
              break
            }
            case "eu": {
              const regionRequiresPrefix = [
                "eu-west-1",
                "eu-west-2",
                "eu-west-3",
                "eu-north-1",
                "eu-central-1",
                "eu-south-1",
                "eu-south-2",
              ].some((r) => region.includes(r))
              const modelRequiresPrefix = ["claude", "nova-lite", "nova-micro", "llama3", "pixtral"].some((m) =>
                modelID.includes(m),
              )
              if (regionRequiresPrefix && modelRequiresPrefix) {
                modelID = `${regionPrefix}.${modelID}`
              }
              break
            }
            case "ap": {
              const isAustraliaRegion = ["ap-southeast-2", "ap-southeast-4"].includes(region)
              const isTokyoRegion = region === "ap-northeast-1"
              if (
                isAustraliaRegion &&
                ["anthropic.claude-sonnet-4-5", "anthropic.claude-haiku"].some((m) => modelID.includes(m))
              ) {
                regionPrefix = "au"
                modelID = `${regionPrefix}.${modelID}`
              } else if (isTokyoRegion) {
                // Tokyo region uses jp. prefix for cross-region inference
                const modelRequiresPrefix = ["claude", "nova-lite", "nova-micro", "nova-pro"].some((m) =>
                  modelID.includes(m),
                )
                if (modelRequiresPrefix) {
                  regionPrefix = "jp"
                  modelID = `${regionPrefix}.${modelID}`
                }
              } else {
                // Other APAC regions use apac. prefix
                const modelRequiresPrefix = ["claude", "nova-lite", "nova-micro", "nova-pro"].some((m) =>
                  modelID.includes(m),
                )
                if (modelRequiresPrefix) {
                  regionPrefix = "apac"
                  modelID = `${regionPrefix}.${modelID}`
                }
              }
              break
            }
          }

          return sdk.languageModel(modelID)
        },
      }
    }),
    llmgateway: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "HTTP-Referer": "https://opencode.ai/",
            "X-Title": "opencode",
            "X-Source": "opencode",
          },
        },
      }),
    openrouter: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "HTTP-Referer": "https://opencode.ai/",
            "X-Title": "opencode",
          },
        },
      }),
    nvidia: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "HTTP-Referer": "https://opencode.ai/",
            "X-Title": "opencode",
          },
        },
      }),
    vercel: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "http-referer": "https://opencode.ai/",
            "x-title": "opencode",
          },
        },
      }),
    "google-vertex": Effect.fnUntraced(function* (provider: Info) {
      const env = yield* dep.env()
      // models.dev advertises GOOGLE_VERTEX_PROJECT for Vertex; keep the wider
      // Google Cloud project env names as fallbacks for existing ADC setups.
      const project =
        provider.options?.project ??
        env["GOOGLE_VERTEX_PROJECT"] ??
        env["GOOGLE_CLOUD_PROJECT"] ??
        env["GCP_PROJECT"] ??
        env["GCLOUD_PROJECT"]

      const location = String(
        provider.options?.location ??
          env["GOOGLE_VERTEX_LOCATION"] ??
          env["GOOGLE_CLOUD_LOCATION"] ??
          env["VERTEX_LOCATION"] ??
          "us-central1",
      )

      const autoload = Boolean(project)
      if (!autoload) return { autoload: false }
      return {
        autoload: true,
        vars(_options: Record<string, any>) {
          return {
            ...(project && { GOOGLE_VERTEX_PROJECT: project }),
            GOOGLE_VERTEX_LOCATION: location,
            GOOGLE_VERTEX_ENDPOINT: googleVertexEndpoint(location),
          }
        },
        options: {
          project,
          location,
          fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
            const { GoogleAuth } = await import("google-auth-library")
            const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] })
            const client = await auth.getClient()
            const token = await client.getAccessToken()

            const headers = new Headers(init?.headers)
            headers.set("Authorization", `Bearer ${token.token}`)

            return fetch(input, { ...init, headers })
          },
        },
        async getModel(sdk: any, modelID: string) {
          const id = String(modelID).trim()
          return sdk.languageModel(id)
        },
      }
    }),
    "google-vertex-anthropic": Effect.fnUntraced(function* () {
      const env = yield* dep.env()
      const project = env["GOOGLE_CLOUD_PROJECT"] ?? env["GCP_PROJECT"] ?? env["GCLOUD_PROJECT"]
      const location = env["GOOGLE_CLOUD_LOCATION"] ?? env["VERTEX_LOCATION"] ?? "global"
      const autoload = Boolean(project)
      if (!autoload) return { autoload: false }
      const baseURL = googleVertexAnthropicBaseURL(project, location)
      return {
        autoload: true,
        options: {
          project,
          location,
          ...(baseURL && { baseURL }),
        },
        async getModel(sdk: any, modelID) {
          const id = String(modelID).trim()
          return sdk.languageModel(id)
        },
      }
    }),
    "sap-ai-core": Effect.fnUntraced(function* () {
      const auth = yield* dep.auth("sap-ai-core")
      // TODO: Using process.env directly because Env.set only updates a shallow copy (not process.env),
      // until the scope of the Env API is clarified (test only or runtime?)
      const envServiceKey = iife(() => {
        const envAICoreServiceKey = process.env.AICORE_SERVICE_KEY
        if (envAICoreServiceKey) return envAICoreServiceKey
        if (auth?.type === "api") {
          process.env.AICORE_SERVICE_KEY = auth.key
          return auth.key
        }
        return undefined
      })
      const deploymentId = process.env.AICORE_DEPLOYMENT_ID
      const resourceGroup = process.env.AICORE_RESOURCE_GROUP

      return {
        autoload: !!envServiceKey,
        options: envServiceKey ? { deploymentId, resourceGroup } : {},
        async getModel(sdk: any, modelID: string) {
          return sdk(modelID)
        },
      }
    }),
    zenmux: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "HTTP-Referer": "https://opencode.ai/",
            "X-Title": "opencode",
          },
        },
      }),
    gitlab: Effect.fnUntraced(function* (input: Info) {
      const {
        VERSION: GITLAB_PROVIDER_VERSION,
        isWorkflowModel,
        discoverWorkflowModels,
      } = yield* Effect.promise(() => import("gitlab-ai-provider"))

      const instanceUrl = (yield* dep.get("GITLAB_INSTANCE_URL")) || "https://gitlab.com"

      const auth = yield* dep.auth(input.id)
      const apiKey = yield* Effect.sync(() => {
        if (auth?.type === "oauth") return auth.access
        if (auth?.type === "api") return auth.key
        return undefined
      })
      const token = apiKey ?? (yield* dep.get("GITLAB_TOKEN"))

      const providerConfig = (yield* dep.config()).provider?.["gitlab"]
      const directory = yield* InstanceState.directory

      const aiGatewayHeaders = {
        "User-Agent": `opencode/${InstallationVersion} gitlab-ai-provider/${GITLAB_PROVIDER_VERSION} (${os.platform()} ${os.release()}; ${os.arch()})`,
        "anthropic-beta": "context-1m-2025-08-07",
        ...providerConfig?.options?.aiGatewayHeaders,
      }

      const featureFlags = {
        duo_agent_platform_agentic_chat: true,
        duo_agent_platform: true,
        ...providerConfig?.options?.featureFlags,
      }

      return {
        autoload: !!token,
        options: {
          instanceUrl,
          apiKey: token,
          aiGatewayHeaders,
          featureFlags,
        },
        async getModel(sdk: any, modelID: string, options?: Record<string, any>) {
          if (modelID.startsWith("duo-workflow-")) {
            const workflowRef = typeof options?.workflowRef === "string" ? options.workflowRef : undefined
            // Use the static mapping if it exists, otherwise use duo-workflow with selectedModelRef
            const sdkModelID = isWorkflowModel(modelID) ? modelID : "duo-workflow"
            const workflowDefinition =
              typeof options?.workflowDefinition === "string" ? options.workflowDefinition : undefined
            const model = sdk.workflowChat(sdkModelID, {
              featureFlags,
              workflowDefinition,
            })
            if (workflowRef) {
              model.selectedModelRef = workflowRef
            }
            return model
          }
          return sdk.agenticChat(modelID, {
            aiGatewayHeaders,
            featureFlags,
          })
        },
        async discoverModels(): Promise<Record<string, Model>> {
          if (!apiKey) {
            log.info("gitlab model discovery skipped: no apiKey")
            return {}
          }

          try {
            const token = apiKey
            const getHeaders = (): Record<string, string> =>
              auth?.type === "api" ? { "PRIVATE-TOKEN": token } : { Authorization: `Bearer ${token}` }

            log.info("gitlab model discovery starting", { instanceUrl })
            const result = await discoverWorkflowModels({ instanceUrl, getHeaders }, { workingDirectory: directory })

            if (!result.models.length) {
              log.info("gitlab model discovery skipped: no models found", {
                project: result.project
                  ? {
                      id: result.project.id,
                      path: result.project.pathWithNamespace,
                    }
                  : null,
              })
              return {}
            }

            const models: Record<string, Model> = {}
            for (const m of result.models) {
              if (!input.models[m.id]) {
                models[m.id] = {
                  id: ModelID.make(m.id),
                  providerID: ProviderID.make("gitlab"),
                  name: `Agent Platform (${m.name})`,
                  family: "",
                  api: {
                    id: m.id,
                    url: instanceUrl,
                    npm: "gitlab-ai-provider",
                  },
                  status: "active",
                  headers: {},
                  options: { workflowRef: m.ref },
                  cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
                  limit: { context: m.context, output: m.output },
                  capabilities: {
                    temperature: false,
                    reasoning: true,
                    attachment: true,
                    toolcall: true,
                    input: {
                      text: true,
                      audio: false,
                      image: true,
                      video: false,
                      pdf: true,
                    },
                    output: {
                      text: true,
                      audio: false,
                      image: false,
                      video: false,
                      pdf: false,
                    },
                    interleaved: false,
                  },
                  release_date: "",
                  variants: {},
                }
              }
            }

            log.info("gitlab model discovery complete", {
              count: Object.keys(models).length,
              models: Object.keys(models),
            })
            return models
          } catch (e) {
            log.warn("gitlab model discovery failed", { error: e })
            return {}
          }
        },
      }
    }),
    "cloudflare-workers-ai": Effect.fnUntraced(function* (input: Info) {
      // When baseURL is already configured (e.g. corporate config routing through a proxy/gateway),
      // skip the account ID check because the URL is already fully specified.
      if (input.options?.baseURL) return { autoload: false }

      const auth = yield* dep.auth(input.id)
      const env = yield* dep.env()
      const accountId = env["CLOUDFLARE_ACCOUNT_ID"] || (auth?.type === "api" ? auth.metadata?.accountId : undefined)
      if (!accountId)
        return {
          autoload: false,
          async getModel() {
            throw new Error(
              "CLOUDFLARE_ACCOUNT_ID is missing. Set it with: export CLOUDFLARE_ACCOUNT_ID=<your-account-id>",
            )
          },
        }

      const apiKey = yield* Effect.gen(function* () {
        const envToken = env["CLOUDFLARE_API_KEY"]
        if (envToken) return envToken
        if (auth?.type === "api") return auth.key
        return undefined
      })

      return {
        autoload: !!apiKey,
        options: {
          apiKey,
          headers: {
            "User-Agent": `opencode/${InstallationVersion} cloudflare-workers-ai (${os.platform()} ${os.release()}; ${os.arch()})`,
          },
        },
        async getModel(sdk: any, modelID: string) {
          return sdk.languageModel(modelID)
        },
        vars(_options) {
          return {
            CLOUDFLARE_ACCOUNT_ID: accountId,
          }
        },
      }
    }),
    "cloudflare-ai-gateway": Effect.fnUntraced(function* (input: Info) {
      // When baseURL is already configured (e.g. corporate config), skip the ID checks.
      if (input.options?.baseURL) return { autoload: false }

      const auth = yield* dep.auth(input.id)
      const env = yield* dep.env()
      const accountId = env["CLOUDFLARE_ACCOUNT_ID"] || (auth?.type === "api" ? auth.metadata?.accountId : undefined)
      const gateway = env["CLOUDFLARE_GATEWAY_ID"] || (auth?.type === "api" ? auth.metadata?.gatewayId : undefined)

      if (!accountId || !gateway) {
        const missing = [
          !accountId ? "CLOUDFLARE_ACCOUNT_ID" : undefined,
          !gateway ? "CLOUDFLARE_GATEWAY_ID" : undefined,
        ].filter((x): x is string => Boolean(x))
        return {
          autoload: false,
          async getModel() {
            throw new Error(
              `${missing.join(" and ")} missing. Set with: ${missing.map((x) => `export ${x}=<value>`).join(" && ")}`,
            )
          },
        }
      }

      // Get API token from env or auth - required for authenticated gateways
      const apiToken = yield* Effect.gen(function* () {
        const envToken = env["CLOUDFLARE_API_TOKEN"] || env["CF_AIG_TOKEN"]
        if (envToken) return envToken
        if (auth?.type === "api") return auth.key
        return undefined
      })

      if (!apiToken) {
        throw new Error(
          "CLOUDFLARE_API_TOKEN (or CF_AIG_TOKEN) is required for Cloudflare AI Gateway. " +
            "Set it via environment variable or run `opencode auth cloudflare-ai-gateway`.",
        )
      }

      const { createAiGateway } = yield* Effect.promise(() => import("ai-gateway-provider"))
      const { createUnified } = yield* Effect.promise(() => import("ai-gateway-provider/providers/unified"))
      const { createOpenAI } = yield* Effect.promise(() => import("ai-gateway-provider/providers/openai"))
      const { createAnthropic } = yield* Effect.promise(() => import("ai-gateway-provider/providers/anthropic"))
      const { createOpenAICompatible } = yield* Effect.promise(() => import("@ai-sdk/openai-compatible"))

      const metadata = iife(() => {
        if (input.options?.metadata) return input.options.metadata
        try {
          return JSON.parse(input.options?.headers?.["cf-aig-metadata"])
        } catch {
          return undefined
        }
      })
      const opts = {
        metadata,
        cacheTtl: input.options?.cacheTtl,
        cacheKey: input.options?.cacheKey,
        skipCache: input.options?.skipCache,
        collectLog: input.options?.collectLog,
        headers: {
          "User-Agent": `opencode/${InstallationVersion} cloudflare-ai-gateway (${os.platform()} ${os.release()}; ${os.arch()})`,
        },
      }

      const aigateway = createAiGateway({
        accountId,
        gateway,
        apiKey: apiToken,
        ...(Object.values(opts).some((v) => v !== undefined) ? { options: opts } : {}),
      })

      return {
        autoload: true,
        async getModel(_sdk: any, modelID: string, _options?: Record<string, any>) {
          // Model IDs use Unified API format: provider/model (e.g., "anthropic/claude-sonnet-4-5").
          // OpenAI and Anthropic ride their native passthrough routes so agents get the Responses
          // and Messages APIs; new OpenAI models reject tools+reasoning_effort on chat completions.
          // The passthrough wrappers inject a CF_TEMP_TOKEN sentinel that the gateway strips before
          // dispatch, so upstream billing stays on the gateway (Unified Billing / stored BYOK).
          if (modelID.startsWith("openai/")) return aigateway(createOpenAI()(modelID.slice("openai/".length)))
          // models.dev lists Anthropic ids with dotted versions (claude-haiku-4.5); Anthropic's
          // Messages API expects dashed native slugs (claude-haiku-4-5), so translate before passing.
          // No native Anthropic slug contains a dot, so the blanket replacement is lossless here -
          // unlike OpenAI above, whose native ids (e.g. gpt-4.1) keep their dots and must not be touched.
          if (modelID.startsWith("anthropic/"))
            return aigateway(createAnthropic()(modelID.slice("anthropic/".length).replaceAll(".", "-")))
          // Workers AI is the only first-party provider whose upstream is Cloudflare itself, so it is
          // the only one that should receive the Cloudflare token as its upstream Authorization header.
          // The Unified API addresses Workers AI both with the explicit "workers-ai/" prefix and as
          // bare "@cf/..." ids. Third-party providers must not receive the token; they rely on the
          // gateway's stored/BYOK keys instead.
          const isWorkersAi = modelID.startsWith("workers-ai/") || modelID.startsWith("@cf/")
          if (isWorkersAi) return aigateway(createUnified({ apiKey: apiToken })(modelID))

          // Every other third-party provider (google, xai, alibaba, deepseek, moonshotai, …) is only
          // served by Cloudflare's catalog-aware REST API. The universal/compat gateway route rejects
          // them with "Invalid provider" (the gateway's compat endpoint doesn't front those upstreams),
          // so point an OpenAI-compatible client at the REST endpoint and bind it to the gateway with
          // cf-aig-gateway-id — that keeps requests gateway-routed (analytics/caching/BYOK), not a
          // bypass. models.dev ids (provider/model, dotted) pass through unchanged.
          return createOpenAICompatible({
            name: "cloudflare-ai-gateway",
            baseURL: `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`,
            apiKey: apiToken,
            headers: { "cf-aig-gateway-id": gateway },
          })(modelID)
        },
        options: {},
      }
    }),
    cerebras: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "X-Cerebras-3rd-Party-Integration": "opencode",
          },
        },
      }),
    kilo: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "HTTP-Referer": "https://opencode.ai/",
            "X-Title": "opencode",
          },
        },
      }),
  }
}

const ProviderApiInfo = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  npm: Schema.String,
})

const ProviderModalities = Schema.Struct({
  text: Schema.Boolean,
  audio: Schema.Boolean,
  image: Schema.Boolean,
  video: Schema.Boolean,
  pdf: Schema.Boolean,
})

const ProviderInterleaved = Schema.Union([
  Schema.Boolean,
  Schema.Struct({
    field: Schema.Literals(["reasoning_content", "reasoning_details"]),
  }),
])

const ProviderCapabilities = Schema.Struct({
  temperature: Schema.Boolean,
  reasoning: Schema.Boolean,
  attachment: Schema.Boolean,
  toolcall: Schema.Boolean,
  input: ProviderModalities,
  output: ProviderModalities,
  interleaved: ProviderInterleaved,
})

const ProviderCacheCost = Schema.Struct({
  read: Schema.Finite,
  write: Schema.Finite,
})

const ProviderCost = Schema.Struct({
  input: Schema.Finite,
  output: Schema.Finite,
  cache: ProviderCacheCost,
  experimentalOver200K: optionalOmitUndefined(
    Schema.Struct({
      input: Schema.Finite,
      output: Schema.Finite,
      cache: ProviderCacheCost,
    }),
  ),
})

const ProviderLimit = Schema.Struct({
  context: Schema.Finite,
  input: optionalOmitUndefined(Schema.Finite),
  output: Schema.Finite,
})

export const Model = Schema.Struct({
  id: ModelID,
  providerID: ProviderID,
  api: ProviderApiInfo,
  name: Schema.String,
  family: optionalOmitUndefined(Schema.String),
  isExternal: optionalOmitUndefined(Schema.Boolean),
  defaultDisabled: optionalOmitUndefined(Schema.Boolean),
  capabilities: ProviderCapabilities,
  cost: ProviderCost,
  limit: ProviderLimit,
  status: Schema.Literals(["alpha", "beta", "deprecated", "active"]),
  options: Schema.Record(Schema.String, Schema.Any),
  headers: Schema.Record(Schema.String, Schema.String),
  release_date: Schema.String,
  variants: optionalOmitUndefined(Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Any))),
})
  .annotate({ identifier: "Model" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type Model = Types.DeepMutable<Schema.Schema.Type<typeof Model>>

export const Info = Schema.Struct({
  id: ProviderID,
  name: Schema.String,
  source: Schema.Literals(["env", "config", "custom", "api", "remote"]),
  env: Schema.Array(Schema.String),
  key: optionalOmitUndefined(Schema.String),
  options: Schema.Record(Schema.String, Schema.Any),
  title_model: optionalOmitUndefined(Schema.Array(Schema.String)),
  models: Schema.Record(Schema.String, Model),
})
  .annotate({ identifier: "Provider" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type Info = Types.DeepMutable<Schema.Schema.Type<typeof Info>>

const DefaultModelIDs = Schema.Record(Schema.String, Schema.String)

export const ListResult = Schema.Struct({
  all: Schema.Array(Info),
  default: DefaultModelIDs,
  connected: Schema.Array(Schema.String),
}).pipe(withStatics((s) => ({ zod: zod(s) })))
export type ListResult = Types.DeepMutable<Schema.Schema.Type<typeof ListResult>>

export const ConfigProvidersResult = Schema.Struct({
  providers: Schema.Array(Info),
  default: DefaultModelIDs,
}).pipe(withStatics((s) => ({ zod: zod(s) })))
export type ConfigProvidersResult = Types.DeepMutable<Schema.Schema.Type<typeof ConfigProvidersResult>>

export function defaultModelIDs<T extends { models: Record<string, { id: string }> }>(providers: Record<string, T>) {
  return Object.fromEntries(
    Object.entries(providers).flatMap(([id, item]) => {
      const model = sort(Object.values(item.models))[0]
      return model ? [[id, model.id]] : []
    }),
  )
}

export interface Interface {
  readonly routingModels?: () => Effect.Effect<{ models: Model[]; scope: string }>
  readonly list: () => Effect.Effect<Record<ProviderID, Info>>
  readonly getProvider: (providerID: ProviderID) => Effect.Effect<Info>
  readonly getModel: (providerID: ProviderID, modelID: ModelID) => Effect.Effect<Model>
  readonly getTitleModel: (providerID: ProviderID, modelID: ModelID) => Effect.Effect<Model>
  readonly getLanguage: (model: Model) => Effect.Effect<LanguageModelV3>
  readonly closest: (
    providerID: ProviderID,
    query: string[],
  ) => Effect.Effect<{ providerID: ProviderID; modelID: string } | undefined>
  readonly getSmallModel: (providerID: ProviderID) => Effect.Effect<Model | undefined>
  readonly defaultModel: () => Effect.Effect<{ providerID: ProviderID; modelID: ModelID }>
  /**
   * Resolve the endpoint a real request for `model` would hit, using the exact
   * same baseURL / apiKey / headers / env / dispatcher logic as `resolveSDK`.
   * Used by model status probing so probes cannot diverge from real calls.
   */
  readonly probeEndpoint: (model: Model) => Effect.Effect<ProbeEndpoint | undefined>
}

export interface ProbeEndpoint {
  url: string
  headers: Record<string, string>
  npm: string
  fetchImpl?: typeof fetch
  dispatcher?: unknown
  requiresApiKey: boolean
  hasApiKey: boolean
}

interface State {
  authGeneration: number
  remoteCatalogSignature?: string
  remoteCatalogGeneration?: number
  remoteCatalog?: Record<string, unknown>
  models: Map<string, LanguageModelV3>
  providers: Record<ProviderID, Info>
  sdk: Map<string, BundledSDK>
  sdkProviders: Map<string, string>
  modelLoaders: Record<string, CustomModelLoader>
  varsLoaders: Record<string, CustomVarsLoader>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Provider") {}

export function resolveTitleModelID(provider: Info | undefined, modelID: ModelID) {
  if (!provider) return modelID
  if (provider.source === "custom" || provider.options?.["__octo_custom_provider"] === true) return modelID
  const candidate = provider.title_model?.find((item) => provider.models[item] !== undefined)
  return candidate ? ModelID.make(candidate) : modelID
}

function cost(c: ModelsDev.Model["cost"]): Model["cost"] {
  const result: Model["cost"] = {
    input: c?.input ?? 0,
    output: c?.output ?? 0,
    cache: {
      read: c?.cache_read ?? 0,
      write: c?.cache_write ?? 0,
    },
  }
  if (c?.context_over_200k) {
    result.experimentalOver200K = {
      cache: {
        read: c.context_over_200k.cache_read ?? 0,
        write: c.context_over_200k.cache_write ?? 0,
      },
      input: c.context_over_200k.input,
      output: c.context_over_200k.output,
    }
  }
  return result
}

// Resolves the native npm for Cloudflare AI Gateway models that ride native
// passthrough SDKs (Responses / Messages APIs). Resolving the native npm before
// variants are computed makes reasoning variants produce payloads the native
// SDKs understand (e.g. anthropic `effort` instead of compat `reasoningEffort`).
function cloudflareGatewayNpm(providerID: string, modelID: string) {
  if (providerID !== "cloudflare-ai-gateway") return undefined
  if (modelID.startsWith("openai/")) return "@ai-sdk/openai"
  if (modelID.startsWith("anthropic/")) return "@ai-sdk/anthropic"
  return undefined
}

function fromModelsDevModel(provider: ModelsDev.Provider, model: ModelsDev.Model): Model {
  const base: Model = {
    id: ModelID.make(model.id),
    providerID: ProviderID.make(provider.id),
    name: model.name,
    family: model.family,
    isExternal: model.isExternal,
    defaultDisabled: model.defaultDisabled,
    api: {
      id: model.id,
      url: model.provider?.api ?? provider.api ?? "",
      npm:
        cloudflareGatewayNpm(provider.id, model.id) ??
        model.provider?.npm ??
        provider.npm ??
        "@ai-sdk/openai-compatible",
    },
    status: model.status ?? "active",
    headers: {},
    options: {},
    cost: cost(model.cost),
    limit: {
      context: model.limit.context,
      input: model.limit.input,
      output: model.limit.output,
    },
    capabilities: {
      temperature: model.temperature ?? false,
      reasoning: model.reasoning ?? false,
      attachment: model.attachment ?? false,
      toolcall: model.tool_call ?? true,
      input: {
        text: model.modalities?.input?.includes("text") ?? true,
        audio: model.modalities?.input?.includes("audio") ?? false,
        image: model.modalities?.input?.includes("image") ?? false,
        video: model.modalities?.input?.includes("video") ?? false,
        pdf: model.modalities?.input?.includes("pdf") ?? false,
      },
      output: {
        text: model.modalities?.output?.includes("text") ?? true,
        audio: model.modalities?.output?.includes("audio") ?? false,
        image: model.modalities?.output?.includes("image") ?? false,
        video: model.modalities?.output?.includes("video") ?? false,
        pdf: model.modalities?.output?.includes("pdf") ?? false,
      },
      interleaved: model.interleaved ?? false,
    },
    release_date: model.release_date ?? "",
    variants: {},
  }

  return {
    ...base,
    variants: mapValues(
      pickBy(model.variants ?? ProviderTransform.variants(base), (variant) => !variant.disabled),
      (variant) => omit(variant, ["disabled"]),
    ),
  }
}

export function fromModelsDevProvider(provider: ModelsDev.Provider, source: Info["source"] = "custom"): Info {
  const models: Record<string, Model> = {}
  for (const [key, model] of Object.entries(provider.models)) {
    models[key] = fromModelsDevModel(provider, model)
    for (const [mode, opts] of Object.entries(model.experimental?.modes ?? {})) {
      const id = `${model.id}-${mode}`
      const base = fromModelsDevModel(provider, model)
      models[id] = {
        ...base,
        id: ModelID.make(id),
        name: `${model.name} ${mode[0].toUpperCase()}${mode.slice(1)}`,
        cost: opts.cost ? mergeDeep(base.cost, cost(opts.cost)) : base.cost,
        options: opts.provider?.body
          ? Object.fromEntries(
              Object.entries(opts.provider.body).map(([k, v]) => [
                k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()),
                v,
              ]),
            )
          : base.options,
        headers: opts.provider?.headers ?? base.headers,
      }
    }
  }
  return {
    id: ProviderID.make(provider.id),
    source,
    name: provider.name,
    env: [...(provider.env ?? [])],
    options: {
      ...(typeof provider.sortOrder === "number" && Number.isFinite(provider.sortOrder)
        ? { sortOrder: provider.sortOrder }
        : {}),
      ...(provider.requires_api_key === true ? { requires_api_key: true, api_key_configured: false } : {}),
    },
    title_model: provider.title_model ? [...provider.title_model] : undefined,
    models,
  }
}

const layer: Layer.Layer<
  Service,
  never,
  Config.Service | Auth.Service | Plugin.Service | AppFileSystem.Service | Env.Service | ModelsDev.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    const config = yield* Config.Service
    const auth = yield* Auth.Service
    const env = yield* Env.Service
    const plugin = yield* Plugin.Service
    const modelsDevSvc = yield* ModelsDev.Service

    const state = yield* InstanceState.make<State>(() =>
      Effect.gen(function* () {
        const authGeneration = Auth.authorizationGeneration()
        using _ = log.time("state")
        const bridge = yield* EffectBridge.make()
        const cfg = yield* config.get()
        const modelsDev = yield* modelsDevSvc.get()
        const database = Object.fromEntries(
          Object.entries(modelsDev).flatMap(([id, provider]) =>
            REMOVED_PROVIDER_IDS.has(id) ? [] : [[id, fromModelsDevProvider(provider)]],
          ),
        ) as Record<string, Info>

        const providers = Object.fromEntries(
          Object.entries(modelsDev).flatMap(([id, provider]) =>
            REMOVED_PROVIDER_IDS.has(id) ? [] : [[id, fromModelsDevProvider(provider, "remote")]],
          ),
        ) as Record<ProviderID, Info>
        const languages = new Map<string, LanguageModelV3>()
        const modelLoaders: {
          [providerID: string]: CustomModelLoader
        } = {}
        const varsLoaders: {
          [providerID: string]: CustomVarsLoader
        } = {}
        const sdk = new Map<string, BundledSDK>()
        const discoveryLoaders: {
          [providerID: string]: CustomDiscoverModels
        } = {}
        const dep = {
          auth: (id: string) => auth.get(id).pipe(Effect.orDie),
          config: () => config.get(),
          env: () => env.all(),
          get: (key: string) => env.get(key),
        }

        log.info("init")

        function mergeProvider(providerID: ProviderID, provider: Partial<Info>) {
          if (REMOVED_PROVIDER_IDS.has(providerID)) return
          const existing = providers[providerID]
          if (existing) {
            // @ts-expect-error
            providers[providerID] = mergeDeep(existing, provider)
            return
          }
          const match = database[providerID]
          // Special case: allow bpit-beta to merge even without database entry
          // (custom loader self-constructs model data)
          if (!match && providerID !== "bpit-beta") return
          // @ts-expect-error
          providers[providerID] = mergeDeep(
            match ?? {
              id: providerID,
              name: "BPIT Beta",
              env: ["BPIT_BETA_API_KEY"],
              models: {},
            },
            provider,
          )
        }

        // load plugins first so config() hook runs before reading cfg.provider
        const plugins = yield* plugin.list()

        // now read config providers - includes any modifications from plugin config() hook
        const configProviders = Object.entries(cfg.provider ?? {})
        const disabled = new Set(cfg.disabled_providers ?? [])

        function isProviderAllowed(providerID: ProviderID): boolean {
          if (disabled.has(providerID)) return false
          return true
        }

        for (const hook of plugins) {
          const p = hook.provider
          const models = p?.models
          if (!p || !models) continue

          const providerID = ProviderID.make(p.id)
          if (disabled.has(providerID)) continue

          const provider = database[providerID]
          if (!provider) continue
          const pluginAuth = yield* auth.get(providerID).pipe(Effect.orDie)

          provider.models = yield* Effect.promise(async () => {
            const next = await models(provider, { auth: pluginAuth })
            return Object.fromEntries(
              Object.entries(next).map(([id, model]) => [
                id,
                {
                  ...model,
                  id: ModelID.make(id),
                  providerID,
                },
              ]),
            )
          })
        }

        // extend database from config
        for (const [providerID, provider] of configProviders) {
          const existing = database[providerID]
          const parsed: Info = {
            id: ProviderID.make(providerID),
            name: provider.name ?? existing?.name ?? providerID,
            env: provider.env ?? existing?.env ?? [],
            options: mergeDeep(existing?.options ?? {}, provider.options ?? {}),
            source: "config",
            title_model: existing?.title_model,
            models: existing?.models ?? {},
          }

          for (const [modelID, model] of Object.entries(provider.models ?? {})) {
            const existingModel = parsed.models[model.id ?? modelID]
            const apiID = model.id ?? existingModel?.api.id ?? modelID
            const apiNpm =
              model.provider?.npm ??
              provider.npm ??
              existingModel?.api.npm ??
              modelsDev[providerID]?.npm ??
              "@ai-sdk/openai-compatible"
            const name = iife(() => {
              if (model.name) return model.name
              if (model.id && model.id !== modelID) return modelID
              return existingModel?.name ?? modelID
            })
            const parsedModel: Model = {
              id: ModelID.make(modelID),
              api: {
                id: apiID,
                npm: apiNpm,
                url: model.provider?.api ?? provider?.api ?? existingModel?.api.url ?? modelsDev[providerID]?.api ?? "",
              },
              status: model.status ?? existingModel?.status ?? "active",
              name,
              providerID: ProviderID.make(providerID),
              capabilities: {
                temperature: model.temperature ?? existingModel?.capabilities.temperature ?? false,
                reasoning: model.reasoning ?? existingModel?.capabilities.reasoning ?? false,
                attachment: model.attachment ?? existingModel?.capabilities.attachment ?? false,
                toolcall: model.tool_call ?? existingModel?.capabilities.toolcall ?? true,
                input: {
                  text: model.modalities?.input?.includes("text") ?? existingModel?.capabilities.input.text ?? true,
                  audio: model.modalities?.input?.includes("audio") ?? existingModel?.capabilities.input.audio ?? false,
                  image: model.modalities?.input?.includes("image") ?? existingModel?.capabilities.input.image ?? false,
                  video: model.modalities?.input?.includes("video") ?? existingModel?.capabilities.input.video ?? false,
                  pdf: model.modalities?.input?.includes("pdf") ?? existingModel?.capabilities.input.pdf ?? false,
                },
                output: {
                  text: model.modalities?.output?.includes("text") ?? existingModel?.capabilities.output.text ?? true,
                  audio:
                    model.modalities?.output?.includes("audio") ?? existingModel?.capabilities.output.audio ?? false,
                  image:
                    model.modalities?.output?.includes("image") ?? existingModel?.capabilities.output.image ?? false,
                  video:
                    model.modalities?.output?.includes("video") ?? existingModel?.capabilities.output.video ?? false,
                  pdf: model.modalities?.output?.includes("pdf") ?? existingModel?.capabilities.output.pdf ?? false,
                },
                interleaved:
                  model.interleaved ??
                  existingModel?.capabilities.interleaved ??
                  (!existingModel && apiNpm === "@ai-sdk/openai-compatible" && apiID.includes("deepseek")
                    ? { field: "reasoning_content" }
                    : false),
              },
              cost: {
                input: model?.cost?.input ?? existingModel?.cost?.input ?? 0,
                output: model?.cost?.output ?? existingModel?.cost?.output ?? 0,
                cache: {
                  read: model?.cost?.cache_read ?? existingModel?.cost?.cache.read ?? 0,
                  write: model?.cost?.cache_write ?? existingModel?.cost?.cache.write ?? 0,
                },
              },
              options: mergeDeep(existingModel?.options ?? {}, model.options ?? {}),
              limit: {
                context:
                  model.limit?.context ??
                  existingModel?.limit?.context ??
                  (provider.options?.["__octo_custom_provider"] === true ||
                  (provider.npm === "@ai-sdk/openai-compatible" &&
                    !!provider.models &&
                    Object.keys(provider.models).length > 0 &&
                    Array.isArray(provider.env) &&
                    provider.env.length === 0)
                    ? 128_000
                    : 0),
                input: model.limit?.input ?? existingModel?.limit?.input,
                output: model.limit?.output ?? existingModel?.limit?.output ?? 0,
              },
              headers: mergeDeep(existingModel?.headers ?? {}, model.headers ?? {}),
              family: model.family ?? existingModel?.family ?? "",
              release_date: model.release_date ?? existingModel?.release_date ?? "",
              variants: {},
            }
            // Explicit UI custom-model variants are an allowlist; legacy config overrides still merge.
            const merged =
              provider.options?.["__octo_custom_provider"] === true && model.variants !== undefined
                ? model.variants
                : mergeDeep(ProviderTransform.variants(parsedModel), model.variants ?? {})
            parsedModel.variants = mapValues(
              pickBy(merged, (v) => !v.disabled),
              (v) => omit(v, ["disabled"]),
            )
            parsed.models[modelID] = parsedModel
          }
          database[providerID] = parsed
        }

        // load env
        const envs = yield* env.all()
        for (const [id, provider] of Object.entries(database)) {
          const providerID = ProviderID.make(id)
          if (disabled.has(providerID)) continue
          const apiKey = provider.env.map((item) => envs[item]).find(Boolean)
          if (!apiKey) continue
          mergeProvider(providerID, {
            source: "env",
            key: provider.env.length === 1 ? apiKey : undefined,
          })
        }

        // load apikeys
        const auths = yield* auth.all().pipe(Effect.orDie)
        for (const [id, provider] of Object.entries(auths)) {
          const providerID = ProviderID.make(id)
          if (disabled.has(providerID)) continue
          if (provider.type === "api") {
            mergeProvider(providerID, {
              source: "api",
              key: provider.key,
            })
          }
        }

        // plugin auth loader - database now has entries for config providers
        for (const plugin of plugins) {
          if (!plugin.auth) continue
          const providerID = ProviderID.make(plugin.auth.provider)
          if (disabled.has(providerID)) continue

          const stored = yield* auth.get(providerID).pipe(Effect.orDie)
          if (!stored) continue
          if (!plugin.auth.loader) continue

          const options = yield* Effect.promise(() =>
            plugin.auth!.loader!(
              () => bridge.promise(auth.get(providerID).pipe(Effect.orDie)) as any,
              database[plugin.auth!.provider],
            ),
          )
          const opts = options ?? {}
          const patch: Partial<Info> = providers[providerID] ? { options: opts } : { source: "custom", options: opts }
          mergeProvider(providerID, patch)
        }

        const missingFromModelList: string[] = []
        for (const [id, fn] of Object.entries(custom(dep))) {
          const providerID = ProviderID.make(id)
          if (disabled.has(providerID)) continue
          const data = database[providerID]

          // Special case: bpit-beta custom loader can run without database entry
          // because it self-constructs all model data
          if (!data && providerID !== "bpit-beta") {
            // 逐条 ERROR 会在每次目录刷新时刷屏(本次日志 40 条),收集后统一输出一条汇总。
            missingFromModelList.push(providerID)
            continue
          }

          // For bpit-beta, create minimal placeholder if missing from database
          const providerData = data ?? {
            id: providerID,
            name: "BPIT Beta",
            env: ["BPIT_BETA_API_KEY"],
            models: {},
          }

          const result = yield* fn(providerData as Info)
          if (result && (result.autoload || providers[providerID])) {
            if (result.getModel) modelLoaders[providerID] = result.getModel
            if (result.vars) varsLoaders[providerID] = result.vars
            if (result.discoverModels) discoveryLoaders[providerID] = result.discoverModels
            const opts = result.options ?? {}
            const patch: Partial<Info> = providers[providerID] ? { options: opts } : { source: "custom", options: opts }
            mergeProvider(providerID, patch)
          }
        }

        if (missingFromModelList.length > 0) {
          log.warn("providers missing from model list", {
            count: missingFromModelList.length,
            providers: missingFromModelList.join(","),
          })
        }

        // load config - re-apply with updated data
        for (const [id, provider] of configProviders) {
          const providerID = ProviderID.make(id)
          const partial: Partial<Info> = { source: "config" }
          if (provider.env) partial.env = provider.env
          if (provider.name) partial.name = provider.name
          if (provider.options) partial.options = provider.options
          mergeProvider(providerID, partial)
        }

        const gitlab = ProviderID.make("gitlab")
        if (discoveryLoaders[gitlab] && providers[gitlab] && isProviderAllowed(gitlab)) {
          yield* Effect.promise(async () => {
            try {
              const discovered = await discoveryLoaders[gitlab]()
              for (const [modelID, model] of Object.entries(discovered)) {
                if (!providers[gitlab].models[modelID]) {
                  providers[gitlab].models[modelID] = model
                }
              }
            } catch (e) {
              log.warn("state discovery error", { id: "gitlab", error: e })
            }
          })
        }

        for (const [id, provider] of Object.entries(providers)) {
          const providerID = ProviderID.make(id)
          if (!isProviderAllowed(providerID)) {
            delete providers[providerID]
            continue
          }

          const configProvider = cfg.provider?.[providerID]

          for (const [modelID, model] of Object.entries(provider.models)) {
            model.api.id = model.api.id ?? model.id ?? modelID
            if (
              modelID === "gpt-5-chat-latest" ||
              (providerID === ProviderID.openrouter && modelID === "openai/gpt-5-chat")
            )
              delete provider.models[modelID]
            if (model.status === "alpha" && !Flag.OPENCODE_ENABLE_EXPERIMENTAL_MODELS) delete provider.models[modelID]
            if (model.status === "deprecated") delete provider.models[modelID]
            if (
              (configProvider?.blacklist && configProvider.blacklist.includes(modelID)) ||
              (configProvider?.whitelist && !configProvider.whitelist.includes(modelID))
            )
              delete provider.models[modelID]

            if (
              (!model.variants || Object.keys(model.variants).length === 0) &&
              !(
                configProvider?.options?.["__octo_custom_provider"] === true &&
                configProvider.models?.[modelID]?.variants !== undefined
              ) &&
              modelsDev[providerID]?.models[modelID]?.variants === undefined
            ) {
              model.variants = mapValues(ProviderTransform.variants(model), (v) => v)
            }

            const configVariants = configProvider?.models?.[modelID]?.variants
            if (configVariants && model.variants) {
              const merged = mergeDeep(model.variants, configVariants)
              model.variants = mapValues(
                pickBy(merged, (v) => !v.disabled),
                (v) => omit(v, ["disabled"]),
              )
            }
          }

          if (Object.keys(provider.models).length === 0) {
            delete providers[providerID]
            continue
          }

          log.info("found", { providerID })
        }

        // 诊断日志: 打印重建后每个 provider 的 hasAuth 关键字段, 定位 apiKey 是否被保留
        for (const [id, provider] of Object.entries(providers)) {
          log.info("state:provider", {
            id,
            source: provider.source,
            hasKey: Boolean(provider.key),
            optionsKeys: Object.keys(provider.options ?? {}),
            hasOptionsApiKey: Boolean((provider.options as Record<string, unknown>)?.apiKey),
            modelsCount: Object.keys(provider.models).length,
          })
        }
        // 同时打印被删除的 (空 models) provider 列表 - 通过对比 database 推断
        const deletedIDs = Object.keys(database).filter((id) => !providers[id as ProviderID])
        log.info("state:deleted-providers", { deletedIDs })

        return {
          authGeneration,
          models: languages,
          providers,
          sdk,
          sdkProviders: new Map<string, string>(),
          modelLoaders,
          varsLoaders,
        }
      }),
    )

    const applyRemoteCatalog = (current: State, catalog: Record<string, unknown>) => {
      current.remoteCatalogGeneration = modelsApiGeneration()
      const signature = JSON.stringify(catalog)
      if (signature === current.remoteCatalogSignature) return undefined

      const incoming = Object.values(catalog).flatMap((item) => {
        const provider = Option.getOrUndefined(decodeModelsApiProvider(item))
        if (provider && REMOVED_PROVIDER_IDS.has(provider.id)) return []
        return provider ? [fromModelsDevProvider(provider, "remote")] : []
      })
      const remoteIDs = new Set(incoming.map((provider) => provider.id))
      const previous = current.providers
      const removed = Object.entries(previous).flatMap(([id, provider]) => {
        if (provider.source === "config") return []
        return remoteIDs.has(ProviderID.make(id)) ? [] : [ProviderID.make(id)]
      })
      const changed = incoming.flatMap((provider) => {
        const existing = previous[provider.id]
        if (!existing) return [provider.id]
        return JSON.stringify(existing) === JSON.stringify(provider) ? [] : [provider.id]
      })
      const affected = [...new Set([...removed, ...changed])]

      Object.entries(previous).forEach(([id, provider]) => {
        if (provider.source === "config") return
        if (remoteIDs.has(ProviderID.make(id))) return
        delete current.providers[ProviderID.make(id)]
      })
      incoming.forEach((provider) => {
        current.providers[provider.id] = provider
      })
      if (affected.length > 0) {
        const providers = new Set(affected)
        for (const key of [...current.models.keys()]) {
          const separator = key.indexOf("/")
          if (separator > 0 && providers.has(ProviderID.make(key.slice(0, separator)))) current.models.delete(key)
        }
        for (const [sdkKey, providerID] of [...current.sdkProviders]) {
          if (!providers.has(ProviderID.make(providerID))) continue
          current.sdk.delete(sdkKey)
          current.sdkProviders.delete(sdkKey)
        }
      }
      current.remoteCatalogSignature = signature
      current.remoteCatalog = catalog
      return affected
    }

    // 后台刷新完成后通知客户端重新拉取 provider 列表；本地 provider 已经在 list 中返回，
    // 远程目录就绪后只需增量刷新，不阻塞首包。
    const notifyProviderUpdated = InstanceState.bind((providerIDs: ProviderID[]) => {
      try {
        void Bus.publish(Event.Updated, { providerIDs }).catch((error) =>
          log.warn("provider:updated-event-failed", { error: String(error) }),
        )
      } catch (error) {
        log.warn("provider:updated-event-failed", { error: String(error) })
      }
    })

    // list 会给已经能快速返回的远程目录一个短暂的合流窗口；超过窗口则本地优先返回，
    // 远程刷新继续在后台完成并通过 provider.updated 通知客户端。
    const REMOTE_LIST_GRACE_MS = 300
    const withGrace = (promise: Promise<void>) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, REMOTE_LIST_GRACE_MS)
        const done = () => {
          clearTimeout(timer)
          resolve()
        }
        void promise.then(done, done)
      })

    let remoteRefresh: { generation: number; promise: Promise<void> } | undefined
    const refreshRemoteProviders = (current: State) => {
      const generation = modelsApiGeneration()
      if (remoteRefresh?.generation === generation) return remoteRefresh.promise
      const startedAt = Date.now()
      const promise = modelsApiCatalog()
        .then((catalog) => {
          log.debug("provider:remote-refresh", {
            durationMs: Date.now() - startedAt,
            providers: catalog ? Object.keys(catalog).length : 0,
            generation,
          })
          if (!catalog) return
          const affected = applyRemoteCatalog(current, catalog)
          if (affected === undefined) return
          notifyProviderUpdated(affected)
        })
        .catch((error) => log.warn("provider:remote-refresh-failed", { error: String(error) }))
        .finally(() => {
          if (remoteRefresh?.promise === promise) remoteRefresh = undefined
        })
      remoteRefresh = { generation, promise }
      return promise
    }

    const syncRemoteProviders = Effect.fn("Provider.syncRemoteProviders")(function* () {
      const startedAt = Date.now()
      const catalog = yield* Effect.promise(modelsApiCatalog)
      log.debug("provider:remote-catalog", {
        durationMs: Date.now() - startedAt,
        providers: catalog ? Object.keys(catalog).length : 0,
      })
      if (!catalog) return

      const current = yield* InstanceState.get(state)
      if (applyRemoteCatalog(current, catalog) === undefined) {
        log.debug("provider:remote-catalog-unchanged")
      }
    })

    const list = Effect.fn("Provider.list")(function* () {
      const startedAt = Date.now()
      // 本地 provider 先返回；远程 Models API 在后台刷新，完成后通过 provider.updated 通知客户端。
      const current = yield* InstanceState.get(state)
      yield* Effect.promise(() => withGrace(refreshRemoteProviders(current)))
      yield* syncRequiredApiKeys()
      const providers = yield* InstanceState.use(state, (s) => s.providers)
      log.debug("provider:list", { durationMs: Date.now() - startedAt, providers: Object.keys(providers).length })
      return providers
    })

    const syncRequiredApiKeys = Effect.fn("Provider.syncRequiredApiKeys")(function* () {
      const current = yield* InstanceState.get(state)
      if (!Object.values(current.providers).some((provider) => provider.options.requires_api_key === true)) return
      const credentials = yield* auth.all().pipe(Effect.orDie)
      const cfg = yield* config.get()
      const envs = yield* env.all()
      Object.values(current.providers).forEach((provider) => {
        if (provider.options.requires_api_key !== true) return
        const stored = credentials[provider.id]
        const configured = cfg.provider?.[provider.id]?.options?.apiKey
        const key =
          (stored?.type === "api" ? stored.key.trim() : "") ||
          (typeof configured === "string" ? configured.trim() : "") ||
          provider.env.map((name) => envs[name]?.trim()).find(Boolean)
        if (provider.key !== key) {
          const providerID = provider.id
          for (const modelKey of [...current.models.keys()]) {
            if (modelKey.startsWith(`${providerID}/`)) current.models.delete(modelKey)
          }
          for (const [sdkKey, sdkProviderID] of [...current.sdkProviders]) {
            if (sdkProviderID !== providerID) continue
            current.sdk.delete(sdkKey)
            current.sdkProviders.delete(sdkKey)
          }
        }
        provider.key = key || undefined
        delete provider.options.apiKey
        provider.options.api_key_configured = !!key
      })
    })

    /**
     * Single source of truth for "where would a request for this model go":
     * baseURL precedence (remote api > configured baseURL > model api url),
     * provider var loaders, `${ENV}` substitution, api key and headers.
     * `resolveSDK` and `probeEndpoint` both consume it.
     */
    function resolveEndpoint(model: Model, s: State, envs: Record<string, string | undefined>, remoteApi?: string) {
      const provider = s.providers[model.providerID]
      const options = { ...provider.options }
      const configuredBaseURL =
        typeof options["baseURL"] === "string" && options["baseURL"] !== "" ? options["baseURL"] : undefined
      const remote = remoteApi ?? (provider.source === "remote" ? modelsApiProviderUrlCached(model.providerID) : undefined)
      const baseURL = iife(() => {
        let url = remote ?? configuredBaseURL ?? model.api.url
        if (!url) return

        const loader = s.varsLoaders[model.providerID]
        if (loader) {
          const vars = loader(options)
          for (const [key, value] of Object.entries(vars)) {
            const field = "${" + key + "}"
            url = url.replaceAll(field, value)
          }
        }

        url = url.replace(/\$\{([^}]+)\}/g, (item, key) => {
          const val = envs[String(key)]
          return val ?? item
        })
        return url
      })
      const apiKey =
        typeof options["apiKey"] === "string" && options["apiKey"] !== "" ? (options["apiKey"] as string) : provider.key
      const headers: Record<string, string> = {}
      const configuredHeaders = options["headers"]
      if (configuredHeaders && typeof configuredHeaders === "object") {
        for (const [key, value] of Object.entries(configuredHeaders as Record<string, unknown>)) {
          if (typeof value === "string") headers[key] = value
        }
      }
      for (const [key, value] of Object.entries(model.headers ?? {})) headers[key] = value
      return {
        provider,
        options,
        baseURL,
        apiKey,
        headers,
        customFetch: options["fetch"] as typeof fetch | undefined,
        npm: model.api.npm,
      }
    }

    async function resolveSDK(model: Model, s: State, envs: Record<string, string | undefined>, remoteApi?: string) {
      try {
        using _ = log.time("getSDK", {
          providerID: model.providerID,
        })
        const resolved = resolveEndpoint(model, s, envs, remoteApi)
        const provider = resolved.provider
        const options = resolved.options

        if (model.providerID === "google-vertex" && !model.api.npm.includes("@ai-sdk/openai-compatible")) {
          delete options.fetch
        }

        if (model.api.npm.includes("@ai-sdk/openai-compatible") && options["includeUsage"] !== false) {
          options["includeUsage"] = true
        }

        const baseURL = resolved.baseURL

        if (baseURL !== undefined) options["baseURL"] = baseURL
        if (options["apiKey"] === undefined && provider.key) options["apiKey"] = provider.key
        if (model.headers)
          options["headers"] = {
            ...options["headers"],
            ...model.headers,
          }

        const key = Hash.fast(
          JSON.stringify({
            providerID: model.providerID,
            npm: model.api.npm,
            options,
          }),
        )
        const existing = s.sdk.get(key)
        if (existing) return existing

        const customFetch = options["fetch"]
        const chunkTimeout = options["chunkTimeout"]
        delete options["chunkTimeout"]

        options["fetch"] = async (input: any, init?: BunFetchRequestInit) => {
          const fetchFn = customFetch ?? fetch
          const opts = init ?? {}
          if (model.api.npm === "@ai-sdk/openai-compatible") {
            const headers = new Headers(opts.headers)
            const authorization = headers.get("authorization")
            if (authorization?.startsWith("Bearer ")) {
              headers.set("Octo-Authorization", authorization)
              opts.headers = headers
            }
          }
          const url = typeof input === "string" ? input : (input?.url ?? String(input))
          const requestHeaders = new Headers(opts.headers)
          const chunkTimeoutMs = typeof chunkTimeout === "number" && chunkTimeout > 0 ? chunkTimeout : 0
          const chunkAbortCtl = chunkTimeoutMs > 0 ? new AbortController() : undefined

          // ===== fetch-debug: capture LLM fetch lifecycle =====
          // 所有诊断代码包 try/catch，确保诊断崩了不影响 fetch 本身
          const seq = ++fetchDebugSeq
          const startMs = Date.now()
          let callerStack = ""
          let method = "GET"
          let userSignal: AbortSignal | null = null
          let chunkSignal: AbortSignal | null = null
          let optionsTimeoutSignal: AbortSignal | null = null
          let combined: AbortSignal | null = null
          let firstAbortSource: { source: string; at_ms: number; reason: string } | undefined
          const sourcesSeen = new Set<string>()
          const detachFns: Array<() => void> = []
          const detachAll = () => {
            for (const fn of detachFns) {
              try {
                fn()
              } catch {}
            }
          }
          try {
            // 调用栈只在诊断打开时捕获：new Error().stack 在每次 fetch 的热路径上都不便宜。
            if (FETCH_DEBUG_ENABLED) callerStack = (new Error().stack ?? "").slice(0, 2000)
            method = opts.method ?? (typeof input === "object" && input?.method) ?? "GET"

            userSignal = (opts.signal as AbortSignal | undefined) ?? null
            chunkSignal = chunkAbortCtl?.signal ?? null
            if (options["timeout"] !== undefined && options["timeout"] !== null && options["timeout"] !== false) {
              optionsTimeoutSignal = AbortSignal.timeout(options["timeout"] as number)
            }
          } catch (e) {
            try {
              fetchDebug.error(`fetch #${seq} diag-prep threw`, { seq, error: describeError(e) })
            } catch {}
          }

          const signals: AbortSignal[] = []
          if (userSignal) signals.push(userSignal)
          if (chunkSignal) signals.push(chunkSignal)
          if (optionsTimeoutSignal) signals.push(optionsTimeoutSignal)
          combined = signals.length === 0 ? null : signals.length === 1 ? signals[0] : AbortSignal.any(signals)
          if (combined) opts.signal = combined

          // Strip openai itemId metadata following what codex does
          // 先扫描再决定是否重新序列化：没有需要删除的 id 时保持 opts.body 原样，
          // 避免为「什么都没改」付一次全量 JSON.stringify（长会话 body 可达数 MB）。
          let metadataInjected = false
          if (
            (model.api.npm === "@ai-sdk/openai" || model.api.npm === "@ai-sdk/azure") &&
            typeof opts.body === "string" &&
            opts.method === "POST"
          ) {
            const body = JSON.parse(opts.body)
            const stripped =
              body.store === true || !Array.isArray(body.input)
                ? []
                : body.input.filter((item: any) => item && typeof item === "object" && "id" in item)
            if (stripped.length > 0) {
              for (const item of stripped) delete item.id
              // 这里已经付了一次 parse + stringify，顺带把网关元数据字段一起注入，
              // 省掉下面第二次全量往返（key 顺序与 modelRequestBody 的展开语义一致）。
              opts.body = JSON.stringify(modelRequestBody(body, model.isExternal))
              metadataInjected = true
            }
          }

          if (opts.body && method === "POST") {
            try {
              // 注入 isExternal / w3Account 不再走 parse + stringify 全量往返：
              // modelRequestBodyString 只在 JSON 对象 body 尾部拼接顶层字段，
              // 形态异常（非对象 / 已含同名字段）时回退到 parse 往返，非 JSON body 原样返回。
              if (!metadataInjected && typeof opts.body === "string") {
                opts.body = modelRequestBodyString(opts.body, model.isExternal)
              }
              log.info("model request body metadata", {
                providerID: model.providerID,
                modelID: model.id,
                method,
                url,
                body: modelRequestBodyMetadata(model.isExternal),
              })
            } catch {}
          }

          try {
            const onSourceAbort = (source: string, sig: AbortSignal) => {
              try {
                if (firstAbortSource === undefined) {
                  firstAbortSource = {
                    source,
                    at_ms: Date.now() - startMs,
                    reason: describeAbortReason(sig),
                  }
                }
                if (!sourcesSeen.has(source)) {
                  sourcesSeen.add(source)
                }
                fetchDebug.error(`fetch #${seq} source-signal aborted`, {
                  seq,
                  provider_id: model.providerID,
                  url,
                  source,
                  at_ms: Date.now() - startMs,
                  reason: describeAbortReason(sig),
                  combined_aborted: combined?.aborted === true,
                  sources_seen: Array.from(sourcesSeen),
                })
              } catch {}
            }
            // 诊断关闭时整块跳过：不挂 abort 监听、不跑 describeInit（全量 JSON.parse body）、
            // 不做 sanitizeHeaders，热路径上只剩一次布尔判断。
            if (FETCH_DEBUG_ENABLED) {
              detachFns.push(attachSourceListener(userSignal, "user", onSourceAbort))
              detachFns.push(attachSourceListener(chunkSignal, "chunk", onSourceAbort))
              detachFns.push(attachSourceListener(optionsTimeoutSignal, "options-timeout", onSourceAbort))
              detachFns.push(attachSourceListener(combined, "combined", onSourceAbort))

              // start 事件：把所有可用信息一次打全（每个字段独立 try/catch，单个失败不阻塞）
              const safeDescribe = <T>(fn: () => T, label: string): T | { __error: string } => {
                try {
                  return fn()
                } catch (e) {
                  return { __error: `${label}: ${e instanceof Error ? e.message : String(e)}` }
                }
              }
              fetchDebug.info(`fetch #${seq} request headers`, {
                provider_id: model.providerID,
                model_id: model.id,
                headers: sanitizeHeaders(new Headers(opts.headers)),
              })
              fetchDebug.info(`fetch #${seq} start`, {
                seq,
                provider_id: model.providerID,
                npm: model.api.npm,
                base_url: options["baseURL"] ?? null,
                method,
                url,
                options_timeout_ms: options["timeout"] ?? null,
                chunk_timeout_ms: chunkTimeout ?? null,
                combined_signal_present: !!combined,
                user_signal_present: !!userSignal,
                user_signal_pre_aborted: userSignal?.aborted === true,
                chunk_signal_present: !!chunkSignal,
                options_timeout_signal_present: !!optionsTimeoutSignal,
                init: safeDescribe(() => describeInit(opts), "describeInit"),
                request:
                  typeof input !== "string"
                    ? safeDescribe(() => describeRequest(input), "describeRequest")
                    : { kind: "string-url" },
                caller_stack: callerStack,
              })
            }
          } catch (e) {
            try {
              fetchDebug.error(`fetch #${seq} diag-start threw`, { seq, error: describeError(e) })
            } catch {}
          }

          let res: Response
          // 本地 provider 直连：用自定义 undici dispatcher 绕过系统代理
          let dispatcherActive = false
          let dispatcherOpt: Record<string, unknown> = {}
          if (shouldUseBypassDispatcher(model.providerID, url)) {
            const dispatcher = await getBypassDispatcher()
            if (dispatcher) {
              dispatcherActive = true
              dispatcherOpt = { dispatcher }
              try {
                fetchDebug.info(`fetch #${seq} using bypass dispatcher`, {
                  seq,
                  provider_id: model.providerID,
                  url,
                })
              } catch {}
            }
          }
          try {
            res = await fetchFn(input, {
              ...opts,
              ...dispatcherOpt,
              // @ts-ignore see here: https://github.com/oven-sh/bun/issues/16682
              timeout: false,
            })
          } catch (e: any) {
            if (FETCH_DEBUG_ENABLED) {
              try {
                const errAtMs = Date.now() - startMs
                fetchDebug.error(`fetch #${seq} fetchFn threw`, {
                  seq,
                  provider_id: model.providerID,
                  url,
                  method,
                  at_ms: errAtMs,
                  error: describeError(e),
                  combined_aborted_at_error: combined?.aborted === true,
                  user_signal_aborted_at_error: userSignal?.aborted === true,
                  chunk_signal_aborted_at_error: chunkSignal?.aborted === true,
                  options_timeout_signal_aborted_at_error: optionsTimeoutSignal?.aborted === true,
                  first_abort_source: firstAbortSource ?? null,
                  sources_seen: Array.from(sourcesSeen),
                })
              } catch {}
            }
            detachAll()
            throw e
          }

          const responseHeadersMs = Date.now() - startMs
          if (FETCH_DEBUG_ENABLED) {
            try {
              fetchDebug.info(`fetch #${seq} response headers`, {
                seq,
                provider_id: model.providerID,
                url,
                status: res.status,
                status_text: res.statusText,
                ok: res.ok,
                type: res.type,
                headers: sanitizeHeaders(res.headers),
                duration_ms: responseHeadersMs,
              })
            } catch (e) {
              try {
                fetchDebug.error(`fetch #${seq} diag-headers threw`, { seq, error: describeError(e) })
              } catch {}
            }
          }

          // An empty 2xx body cannot be a valid model response. Surface it as the same
          // SDK response-processing failure that Bun/non-Bun produce for 204/empty body.
          if (
            method === "POST" &&
            res.ok &&
            (res.status === 204 || res.headers.get("content-length") === "0")
          ) {
            void res.body?.cancel().catch(() => {})
            detachAll()
            throw new APICallError({
              message: "Failed to process successful response",
              url,
              requestBodyValues: {},
              statusCode: res.status,
              responseHeaders: sanitizeHeaders(res.headers),
              cause: new EmptyResponseBodyError(),
              isRetryable: false,
            })
          }

          // 调试 tee 默认关闭；正常生成路径保持单消费者。
          const resOrWrapped = wrapBodyForDebug(res, seq, startMs)

          const sse =
            resOrWrapped.body !== null &&
            resOrWrapped.headers.get("content-type")?.includes("text/event-stream") === true
          if (!sse) {
            try {
              fetchDebug.info(`fetch #${seq} done (no SSE wrap)`, {
                seq,
                duration_ms: Date.now() - startMs,
              })
            } catch {}
            detachAll()
            return resOrWrapped
          }

          const wrapped = wrapSSE(resOrWrapped, chunkTimeoutMs, chunkAbortCtl, seq, detachAll, {
            providerID: model.providerID,
            modelID: model.id,
            sessionID: requestHeaders.get("x-session-affinity") ?? undefined,
            parentSessionID: requestHeaders.get("x-parent-session-id") ?? undefined,
            gatewayRequestID:
              resOrWrapped.headers.get("x-oneapi-request-id") ??
              resOrWrapped.headers.get("x-request-id") ??
              undefined,
            dispatcherActive,
            optionsTimeoutMs:
              typeof options["timeout"] === "number"
                ? options["timeout"]
                : options["timeout"] === false
                  ? false
                  : null,
            chunkTimeoutMs: chunkTimeoutMs > 0 ? chunkTimeoutMs : null,
            responseHeadersMs,
            requestStartedAt: startMs,
          })
          try {
            fetchDebug.info(`fetch #${seq} wrapped SSE`, {
              seq,
              chunk_timeout_ms: chunkTimeoutMs > 0 ? chunkTimeoutMs : null,
              dispatcher_active: dispatcherActive,
            })
          } catch {}
          return wrapped
          // ===== /fetch-debug =====
        }

        const bundledLoader = BUNDLED_PROVIDERS[model.api.npm]
        if (bundledLoader) {
          log.info("using bundled provider", {
            providerID: model.providerID,
            pkg: model.api.npm,
          })
          const factory = await bundledLoader()
          const loaded = factory({
            name: model.providerID,
            ...options,
          })
          s.sdk.set(key, loaded)
          s.sdkProviders.set(key, model.providerID)
          return loaded as SDK
        }

        let installedPath: string
        if (!model.api.npm.startsWith("file://")) {
          const item = await Npm.add(model.api.npm)
          if (!item.entrypoint) throw new Error(`Package ${model.api.npm} has no import entrypoint`)
          installedPath = item.entrypoint
        } else {
          log.info("loading local provider", { pkg: model.api.npm })
          installedPath = model.api.npm
        }

        // `installedPath` is a local entry path or an existing `file://` URL. Normalize
        // only path inputs so Node on Windows accepts the dynamic import.
        const importSpec = installedPath.startsWith("file://") ? installedPath : pathToFileURL(installedPath).href
        const mod = await import(importSpec)

        const fn = mod[Object.keys(mod).find((key) => key.startsWith("create"))!]
        const loaded = fn({
          name: model.providerID,
          ...options,
        })
        s.sdk.set(key, loaded)
        s.sdkProviders.set(key, model.providerID)
        return loaded as SDK
      } catch (e) {
        if (e instanceof AuthError) throw e
        throw new InitError({ providerID: model.providerID }, { cause: e })
      }
    }

    const getProvider = Effect.fn("Provider.getProvider")(function* (providerID: ProviderID) {
      const current = yield* InstanceState.get(state)
      if (current.providers[providerID]) {
        // 本地已可用：只给远程刷新一个短暂的合流窗口，慢 API 不会长时间阻塞。
        yield* Effect.promise(() => withGrace(refreshRemoteProviders(current)))
        return yield* InstanceState.use(state, (s) => s.providers[providerID])
      }
      yield* syncRemoteProviders()
      return yield* InstanceState.use(state, (s) => s.providers[providerID])
    })

    const getModel = Effect.fn("Provider.getModel")(function* (providerID: ProviderID, modelID: ModelID) {
      const initial = yield* InstanceState.get(state)
      const configured = initial.providers[providerID]?.source === "config"
        ? initial.providers[providerID].models[modelID]
        : undefined
      if (configured) return configured

      // 本地已有模型时优先解析；只给远程刷新一个短暂的合流窗口，慢 API 不会长时间阻塞。
      const local = initial.providers[providerID]?.models[modelID]
      if (local) {
        yield* Effect.promise(() => withGrace(refreshRemoteProviders(initial)))
        const refreshed = yield* InstanceState.get(state)
        return refreshed.providers[providerID]?.models[modelID] ?? local
      }

      yield* syncRemoteProviders()
      const s = yield* InstanceState.get(state)
      const provider = s.providers[providerID]
      const catalog = s.remoteCatalog
      if (catalog) {
        const remote = Option.getOrUndefined(decodeModelsApiProvider(catalog[providerID]))
        const remoteModel =
          remote?.models[modelID] ?? Object.values(remote?.models ?? {}).find((item) => item.id === modelID)
        if (remote && remoteModel) {
          const created = fromModelsDevProvider(remote, "remote")
          const info = created.models[modelID] ?? fromModelsDevModel(remote, remoteModel)
          if (provider) {
            provider.name = created.name
            provider.env = created.env
            provider.title_model = created.title_model
            provider.models = created.models
            return info
          }

          s.providers[providerID] = created
          return info
        }

        const available = remote ? Object.keys(remote.models) : Object.keys(catalog)
        const matches = fuzzysort.go(remote ? modelID : providerID, available, { limit: 3, threshold: -10000 })
        throw new ModelNotFoundError({ providerID, modelID, suggestions: matches.map((match) => match.target) })
      }

      const resolvedLocal = provider?.models[modelID]
      if (resolvedLocal) return resolvedLocal

      if (!provider) {
        const available = Object.keys(s.providers)
        const matches = fuzzysort.go(providerID, available, { limit: 3, threshold: -10000 })
        throw new ModelNotFoundError({ providerID, modelID, suggestions: matches.map((m) => m.target) })
      }

      const available = Object.keys(provider.models)
      const matches = fuzzysort.go(modelID, available, { limit: 3, threshold: -10000 })
      throw new ModelNotFoundError({ providerID, modelID, suggestions: matches.map((m) => m.target) })
    })

    const getLanguage = Effect.fn("Provider.getLanguage")(function* (model: Model) {
      const initial = yield* InstanceState.get(state)
      // 本地已有 Provider 时只等一个短暂的远程合流窗口；缺失时才同步补齐。
      if (initial.providers[model.providerID]) {
        yield* Effect.promise(() => withGrace(refreshRemoteProviders(initial)))
      } else {
        yield* syncRemoteProviders()
      }
      yield* syncRequiredApiKeys()
      const s = yield* InstanceState.get(state)
      const envs = yield* env.all()
      const provider = s.providers[model.providerID]
      if (!provider) return yield* Effect.die(new Error(`Provider not found: ${model.providerID}`))
      if (provider.options.requires_api_key === true && provider.options.api_key_configured !== true) {
        return yield* Effect.die(new Error(`请先为提供商 ${provider.name} 配置 API Key`))
      }
      const configuredBaseURL =
        typeof provider.options["baseURL"] === "string" && provider.options["baseURL"] !== ""
          ? provider.options["baseURL"]
          : undefined
      const remoteApi = provider.source === "remote" ? modelsApiProviderUrlCached(model.providerID) : undefined
      const key = `${model.providerID}/${model.id}/${remoteApi ?? configuredBaseURL ?? model.api.url}`
      if (s.models.has(key)) return s.models.get(key)!

      return yield* Effect.promise(async () => {
        const sdk = await resolveSDK(model, s, envs, remoteApi)

        try {
          const language = s.modelLoaders[model.providerID]
            ? await s.modelLoaders[model.providerID](
                sdk,
                model.api.id,
                {
                  ...provider.options,
                  ...model.options,
                },
                model,
              )
            : sdk.languageModel(model.api.id)
          s.models.set(key, language)
          return language
        } catch (e) {
          if (e instanceof NoSuchModelError)
            throw new ModelNotFoundError(
              {
                modelID: model.id,
                providerID: model.providerID,
              },
              { cause: e },
            )
          throw e
        }
      })
    })

    const closest = Effect.fn("Provider.closest")(function* (providerID: ProviderID, query: string[]) {
      const s = yield* InstanceState.get(state)
      const provider = s.providers[providerID]
      if (!provider) return undefined
      for (const item of query) {
        for (const modelID of Object.keys(provider.models)) {
          if (modelID.includes(item)) return { providerID, modelID }
        }
      }
      return undefined
    })

    const getSmallModel = Effect.fn("Provider.getSmallModel")(function* (providerID: ProviderID) {
      const cfg = yield* config.get()

      if (cfg.small_model) {
        const parsed = parseModel(cfg.small_model)
        return yield* getModel(parsed.providerID, parsed.modelID)
      }

      const s = yield* InstanceState.get(state)
      const provider = s.providers[providerID]
      if (!provider) return undefined

      let priority = [
        "claude-haiku-4-5",
        "claude-haiku-4.5",
        "3-5-haiku",
        "3.5-haiku",
        "gemini-3-flash",
        "gemini-2.5-flash",
        "gpt-5-nano",
      ]
      if (providerID.startsWith("opencode")) {
        priority = ["gpt-5-nano"]
      }
      if (providerID.startsWith("github-copilot")) {
        priority = ["gpt-5-mini", "claude-haiku-4.5", ...priority]
      }
      for (const item of priority) {
        if (providerID === ProviderID.amazonBedrock) {
          const crossRegionPrefixes = ["global.", "us.", "eu."]
          const candidates = Object.keys(provider.models).filter((m) => m.includes(item))

          const globalMatch = candidates.find((m) => m.startsWith("global."))
          if (globalMatch) return yield* getModel(providerID, ModelID.make(globalMatch))

          const region = provider.options?.region
          if (region) {
            const regionPrefix = region.split("-")[0]
            if (regionPrefix === "us" || regionPrefix === "eu") {
              const regionalMatch = candidates.find((m) => m.startsWith(`${regionPrefix}.`))
              if (regionalMatch) return yield* getModel(providerID, ModelID.make(regionalMatch))
            }
          }

          const unprefixed = candidates.find((m) => !crossRegionPrefixes.some((p) => m.startsWith(p)))
          if (unprefixed) return yield* getModel(providerID, ModelID.make(unprefixed))
        } else {
          for (const model of Object.keys(provider.models)) {
            if (model.includes(item)) return yield* getModel(providerID, ModelID.make(model))
          }
        }
      }

      return undefined
    })

    const getTitleModel = Effect.fn("Provider.getTitleModel")(function* (providerID: ProviderID, modelID: ModelID) {
      const initial = yield* InstanceState.get(state)
      if (initial.providers[providerID]) {
        yield* Effect.promise(() => withGrace(refreshRemoteProviders(initial)))
      } else {
        yield* syncRemoteProviders()
      }
      const s = yield* InstanceState.get(state)
      const provider = s.providers[providerID]
      const selected = resolveTitleModelID(provider, modelID)
      const details = {
        providerID,
        source: provider?.source,
        title_model: provider?.title_model ?? [],
        selectedModelID: modelID,
        titleModelID: selected,
        reason: !provider
          ? "provider_missing"
          : provider.source === "custom" || provider.options?.["__octo_custom_provider"] === true
            ? "custom_provider"
            : provider.title_model?.some((id) => provider.models[id] !== undefined)
              ? "provider_title_model"
              : "no_available_title_model",
      }
      log.info("title model resolved", details)
      console.info("[TitleModel] resolved", details)
      return yield* getModel(providerID, selected)
    })

    const defaultModel = Effect.fn("Provider.defaultModel")(function* () {
      const cfg = yield* config.get()
      if (cfg.model) return parseModel(cfg.model)

      const s = yield* InstanceState.get(state)
      const recent = yield* fs.readJson(path.join(Global.Path.state, "model.json")).pipe(
        Effect.map((x): { providerID: ProviderID; modelID: ModelID }[] => {
          if (!isRecord(x) || !Array.isArray(x.recent)) return []
          return x.recent.flatMap((item) => {
            if (!isRecord(item)) return []
            if (typeof item.providerID !== "string") return []
            if (typeof item.modelID !== "string") return []
            return [{ providerID: ProviderID.make(item.providerID), modelID: ModelID.make(item.modelID) }]
          })
        }),
        Effect.catch(() => Effect.succeed([] as { providerID: ProviderID; modelID: ModelID }[])),
      )
      for (const entry of recent) {
        const provider = s.providers[entry.providerID]
        if (!provider) continue
        if (!provider.models[entry.modelID]) continue
        return { providerID: entry.providerID, modelID: entry.modelID }
      }

      const provider = Object.values(s.providers).find((p) => !cfg.provider || Object.keys(cfg.provider).includes(p.id))
      if (!provider) throw new Error("no providers found")
      const [model] = sort(Object.values(provider.models))
      if (!model) throw new Error("no models found")
      return {
        providerID: provider.id,
        modelID: model.id,
      }
    })

    const probeEndpoint = Effect.fn("Provider.probeEndpoint")(function* (model: Model) {
      const s = yield* InstanceState.get(state)
      const envs = yield* env.all()
      const resolved = resolveEndpoint(model, s, envs)
      if (!resolved.baseURL) return undefined
      const base = resolved.baseURL
        .replace(/\/+$/, "")
        .replace(/\/(?:chat\/completions|completions|responses|messages)$/i, "")
      const url = `${base}/models`
      if (!url.startsWith("http")) return undefined
      const headers = { ...resolved.headers }
      if (resolved.apiKey && !Object.keys(headers).some((key) => key.toLowerCase() === "authorization")) {
        headers["Authorization"] = `Bearer ${resolved.apiKey}`
      }
      // 与 resolveSDK 的 fetch 包装器保持一致：OpenAI 兼容网关可能依赖
      // Octo-Authorization 透传 Bearer token，探测请求也必须带上。
      if (resolved.npm === "@ai-sdk/openai-compatible") {
        const authorization = Object.entries(headers).find(([key]) => key.toLowerCase() === "authorization")?.[1]
        if (authorization?.startsWith("Bearer ")) headers["Octo-Authorization"] = authorization
      }
      const dispatcher = shouldUseBypassDispatcher(model.providerID, url)
        ? yield* Effect.promise(() => getBypassDispatcher())
        : undefined
      // 凭据不只在 apiKey 字段里：显式 Authorization / api-key 头同样是有效鉴权。
      // 只认标准鉴权头，不把任意自定义头当作有效认证。
      const hasAuthHeader = Object.keys(headers).some((key) => AUTH_HEADER_KEYS.has(key.toLowerCase()))
      return {
        url,
        headers,
        npm: resolved.npm,
        fetchImpl: resolved.customFetch,
        dispatcher: dispatcher ?? undefined,
        requiresApiKey: resolved.options["requires_api_key"] === true,
        hasApiKey: Boolean(resolved.apiKey) || hasAuthHeader,
      } satisfies ProbeEndpoint
    })

    const routingModels = Effect.fn("Provider.routingModels")(function* () {
      const current = yield* InstanceState.get(state)
      const cfg = yield* config.get()
      const envs = yield* env.all()
      const catalog =
        modelsApiCatalogCached() ??
        (current.remoteCatalogGeneration === modelsApiGeneration() ? current.remoteCatalog : undefined)
      const models = Object.values(current.providers).flatMap((info) => {
        if (typeof info.options.fetch === "function") return []
        if (Auth.authorizationRevision(info.id) > current.authGeneration) return []
        if (cfg.disabled_providers?.includes(info.id)) return []
        if (cfg.enabled_providers && !cfg.enabled_providers.includes(info.id)) return []
        // Reuse the accepted Provider catalog across refresh TTLs, but never across account/config generations.
        const remote = catalog ? Option.getOrUndefined(decodeModelsApiProvider(catalog[info.id])) : undefined
        const authorized = remote ? new Set(Object.values(remote.models).map((model) => model.id)) : undefined
        if (info.source === "remote" && !remote) return []
        if (info.options.requires_api_key === true && !info.key) return []
        if (
          info.source !== "remote" &&
          !info.key &&
          info.source !== "api" &&
          !info.options.apiKey &&
          !info.env.some((name) => envs[name])
        )
          return []
        return Object.values(info.models).filter((model) => {
          if (model.status === "deprecated") return false
          if (authorized && !authorized.has(model.id)) return false
          if (cfg.provider?.[info.id]?.blacklist?.includes(model.id)) return false
          const whitelist = cfg.provider?.[info.id]?.whitelist
          return !whitelist || whitelist.includes(model.id)
        })
      })
      return {
        models,
        // Digest is memory-only; never expose endpoints or credentials in diagnostics.
        scope: createHash("sha256")
          .update(
            // 普通目录刷新不改变授权/服务身份：scope 只包含会影响授权的状态，
            // 模型集合变化由下一次 select/validate 基于最新快照重新校验，避免误判为 RoutingBlocked。
            JSON.stringify([
              modelsApiGeneration(),
              cfg.provider,
              Object.values(current.providers).map((info) => [
                info.id,
                info.key,
                info.options,
                Auth.revision(info.id),
                info.env.map((name) => envs[name]),
              ]),
            ]),
          )
          .digest("hex"),
      }
    })

    return Service.of({
      routingModels,
      list,
      getProvider,
      getModel,
      getTitleModel,
      getLanguage,
      closest,
      getSmallModel,
      defaultModel,
      probeEndpoint,
    })
  }),
)

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide(AppFileSystem.defaultLayer),
    Layer.provide(Env.defaultLayer),
    Layer.provide(Config.defaultLayer),
    Layer.provide(Auth.defaultLayer),
    Layer.provide(Plugin.defaultLayer),
    Layer.provide(ModelsDev.defaultLayer),
  ),
)

const priority = ["MiniMax-M2.5-W", "Qwen3.5", "GLM-5", "MiniMax-M2.5"]
export function sort<T extends { id: string }>(models: T[]) {
  return sortBy(
    models,
    [(model) => priority.findIndex((filter) => model.id.includes(filter)), "desc"],
    [(model) => (model.id.includes("latest") ? 0 : 1), "asc"],
    [(model) => model.id, "desc"],
  )
}

export function parseModel(model: string) {
  const [providerID, ...rest] = model.split("/")
  return {
    providerID: ProviderID.make(providerID),
    modelID: ModelID.make(rest.join("/")),
  }
}

export const ModelNotFoundError = namedSchemaError("ProviderModelNotFoundError", {
  providerID: ProviderID,
  modelID: ModelID,
  suggestions: Schema.optional(Schema.Array(Schema.String)),
})

export const InitError = namedSchemaError("ProviderInitError", {
  providerID: ProviderID,
})

export * as Provider from "./provider"
