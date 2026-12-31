/**
 * Isolation-layer bridge; DSH is an unmodifiable black box (public surface ④,
 * capability-ownership D1: DSH LLM calls loop back to the Octo provider stack).
 * Boundary charter: docs/goal/deepseek-harness-migration/CONTRACTS/boundary-charter.md
 */
import { createHash, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { Effect } from "effect"
import { mergeDeep } from "remeda"
import { jsonSchema, streamText, tool, wrapLanguageModel, type ModelMessage, type Tool } from "ai"
import * as Log from "@opencode-ai/core/util/log"
import { Agent } from "@/agent/agent"
import { Plugin } from "@/plugin"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { AppRuntime } from "@/effect/app-runtime"
import { InstanceState } from "@/effect/instance-state"
import { WithInstance } from "@/project/with-instance"
import { ModelID, ProviderID } from "@/provider/schema"
import { Identifier } from "@/id/id"
import { ModelStatus } from "@/model-status/manager"
import { modelFailure, StreamChunkMapper } from "./model-stream"
import { runtimeAgentForDSH, runtimeDirectoryForDSH } from "./session-view"
import { buildRuntimeContext } from "./context"
import { ModelUsageReport } from "@/model-usage/report"
import { Token } from "@/util/token"
import { SystemPrompt } from "@/session/system"
import {
  finalizeSummary,
  needsSummaryRepair,
  shrinkTranscript,
  transcriptWithin,
  SUMMARY_SHRINK_STEPS,
  summaryBudget,
  summaryInstruction,
  summaryRepairInstruction,
  withSummaryInstruction,
} from "./compaction-summary"

const log = Log.create({ service: "runtime-model-bridge" })

export type ModelBridgeOptions = {
  /** Directory whose instance (config/auth/providers) serves the model calls. */
  directory: string
  token: string
  host?: string
  port?: number
}

export type ModelBridge = {
  url: string
  /** A03: abort in-flight provider requests for one DSH session. */
  cancelSession: (sessionId: string) => number
  close: () => Promise<void>
}

type BridgeRequest = {
  provider: string
  model: string
  messages: unknown[]
  tools?: Array<{ name: string; description?: string; parameters?: Record<string, unknown> }>
  system?: string
  temperature?: number
  maxTokens?: number
  reasoningEffort?: string
  attribution?: Record<string, string>
  /** OctoAgent agent whose prompt/memory/skills are injected. */
  agent?: string
  /** DSH session id, forwarded to plugin hooks. */
  sessionId?: string
  /** DSH's auxiliary request purpose; `compaction` is the summarization call. */
  purpose?: string
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

/**
 * The DSH model call bypasses `session/llm.ts`, so mirror the per-step usage
 * report here. DSH's provider stream is AI SDK v6, whose `finish-step` carries
 * the provider response id and that step's usage.
 */
export function modelUsageFromStep(part: unknown) {
  const event = asRecord(part)
  if (event.type !== "finish-step") return undefined
  const responseId = asRecord(event.response).id
  if (typeof responseId !== "string" || responseId.trim().length === 0) return undefined
  const usage = asRecord(event.usage)
  if (
    typeof usage.totalTokens !== "number" &&
    typeof usage.inputTokens !== "number" &&
    typeof usage.outputTokens !== "number"
  )
    return undefined
  const input = typeof usage.inputTokens === "number" ? usage.inputTokens : 0
  const output = typeof usage.outputTokens === "number" ? usage.outputTokens : 0
  const total = typeof usage.totalTokens === "number" ? usage.totalTokens : input + output
  if (!Number.isFinite(total)) return undefined
  return { requestId: responseId.trim(), totalTokens: total }
}

function json(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body ?? null)
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(payload) })
  res.end(payload)
}

/** HTTP status carried by a bridge error (`readBody` answers 413 through it). */
function statusOf(error: unknown) {
  const status = (error as { status?: unknown } | undefined)?.status
  return typeof status === "number" ? status : 500
}

/**
 * Constant-time bearer check (M10-A-7). `header !== \`Bearer ${token}\`` leaked
 * the token length and, through the comparison's early exit, its prefix; both
 * sides are hashed first so `timingSafeEqual` always sees equal lengths.
 */
export function tokenMatches(header: string | undefined, token: string) {
  if (!token || header === undefined) return false
  const provided = createHash("sha256").update(header).digest()
  const expected = createHash("sha256").update(`Bearer ${token}`).digest()
  return timingSafeEqual(provided, expected)
}

/** Upper bound for one request body; `OCTO_MODEL_BRIDGE_MAX_BODY_BYTES` overrides. */
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024

function maxBodyBytes() {
  const raw = Number(process.env.OCTO_MODEL_BRIDGE_MAX_BODY_BYTES)
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_BODY_BYTES
}

/**
 * Parse the request target. A malformed `Host` header or request target must
 * answer 400 instead of throwing inside the `createServer` callback, where an
 * uncaught exception would take the whole host down (M8 B-05).
 */
function requestUrl(req: IncomingMessage, fallbackHost: string) {
  try {
    return new URL(req.url ?? "/", `http://${req.headers.host ?? fallbackHost}`)
  } catch {
    return undefined
  }
}

/**
 * Write one NDJSON chunk and wait for backpressure to clear — unless the client
 * is already gone, in which case `drain` never fires and the stream would wait
 * forever (M8 B-05).
 */
export function writeChunk(res: ServerResponse, chunk: string | Uint8Array) {
  if (res.destroyed || res.writableEnded) return Promise.resolve()
  if (res.write(chunk)) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const settle = () => {
      res.off("drain", settle)
      res.off("close", settle)
      res.off("error", settle)
      resolve()
    }
    res.once("drain", settle)
    res.once("close", settle)
    res.once("error", settle)
  })
}

/**
 * Start listening, failing the caller instead of the host when the port is
 * taken: an `error` event with no listener is an uncaught exception (M8 B-05).
 */
function listen(server: Server, port: number, host: string) {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening)
      reject(error)
    }
    const onListening = () => {
      server.off("error", onError)
      // A socket-level failure after startup must not take the host down either.
      server.on("error", (error) => log.warn("model bridge server error", { error: error.message }))
      resolve()
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, host)
  })
}

/**
 * Read one JSON body under a hard size limit (M10-A-7). The body used to be
 * read to the end and concatenated, so anything that could reach the loopback
 * port could make the host allocate without bound.
 */
async function readBody(req: IncomingMessage) {
  const limit = maxBodyBytes()
  const declared = Number(req.headers["content-length"])
  if (Number.isFinite(declared) && declared > limit) throw tooLarge(limit)
  const chunks: Buffer[] = []
  let size = 0
  let exceeded = false
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) {
      // Keep draining so the 413 can still be written, but stop buffering.
      exceeded = true
      // A peer that keeps streaming past this point is not worth the socket.
      if (size > limit * 16) {
        req.destroy()
        break
      }
      continue
    }
    chunks.push(chunk as Buffer)
  }
  if (exceeded) throw tooLarge(limit)
  const text = Buffer.concat(chunks).toString("utf8")
  return text.trim() ? (JSON.parse(text) as BridgeRequest) : ({} as BridgeRequest)
}

function tooLarge(limit: number) {
  return Object.assign(new Error(`request body larger than ${limit} bytes`), { status: 413 })
}

/**
 * Context window advertised to DSH when a model declares none.
 *
 * A model configured by hand (`provider.models` without `limit`) resolves to
 * `limit.context === 0`, and DSH then refuses to run any turn on it
 * ("no context capacity for <model>; configure contextWindow on that adapter
 * model"): the model switch fails, the turn ends with an error before the
 * first step, and every prompt submitted afterwards fails the same way. The
 * fallback matches the one the provider layer already uses for custom
 * providers, so a hand-written model stays usable instead of deadlocking the
 * session.
 */
export const FALLBACK_CONTEXT_WINDOW = 128_000

/**
 * Effort id that stands for "the provider's own default". The DSH-side plugin
 * advertises it for a reasoning model whose host variants are unknown; an
 * explicit selection of it applies no variant options (M10-0-3).
 */
export const DEFAULT_REASONING_EFFORT = "default"

/**
 * Efforts advertised to DSH for one model: the host's own variant ids, which
 * are exactly the ids `session/select-model` may carry and this bridge can map
 * onto provider options (M10-0-3).
 */
export function toReasoningEfforts(model: Provider.Model) {
  return Object.keys(model.variants ?? {}).map((id) => ({ id, name: id }))
}

export function toModelInfo(model: Provider.Model) {
  return {
    provider: model.providerID,
    id: model.id,
    name: model.name,
    contextWindow: model.limit.context > 0 ? model.limit.context : FALLBACK_CONTEXT_WINDOW,
    outputLimit: model.limit.output,
    inputModalities: model.capabilities.attachment ? ["text", "image"] : ["text"],
    reasoning: model.capabilities.reasoning,
    reasoningEfforts: toReasoningEfforts(model),
    toolCall: model.capabilities.toolcall,
    temperature: model.capabilities.temperature,
  }
}

/** DSH `RequestMessage` → AI SDK `ModelMessage`. */
export function toModelMessages(messages: unknown[], system?: string): ModelMessage[] {
  const out: ModelMessage[] = []
  if (system) out.push({ role: "system", content: system })
  for (const raw of messages) {
    const message = asRecord(raw)
    const role = String(message.role ?? "user")
    const content = Array.isArray(message.content) ? message.content : []
    if (role === "system") {
      const text = content
        .map((block) => (asRecord(block).type === "text" ? String(asRecord(block).text ?? "") : ""))
        .join("")
      out.push({ role: "system", content: text })
      continue
    }
    if (role === "tool") {
      const results = content.map((block) => {
        const value = asRecord(block)
        const text = value.type === "text" ? String(value.text ?? "") : JSON.stringify(value)
        return {
          type: "tool-result" as const,
          toolCallId: String(message.toolCallId ?? value.toolCallId ?? ""),
          toolName: String(message.toolName ?? value.toolName ?? ""),
          output: { type: "text" as const, value: text },
        }
      })
      out.push({ role: "tool", content: results })
      continue
    }
    if (role === "assistant") {
      const parts: Array<Record<string, unknown>> = []
      for (const block of content) {
        const value = asRecord(block)
        if (value.type === "text") parts.push({ type: "text", text: String(value.text ?? "") })
        if (value.type === "reasoning") parts.push({ type: "reasoning", text: String(value.text ?? "") })
        if (value.type === "tool-call") {
          parts.push({
            type: "tool-call",
            toolCallId: String(value.id ?? ""),
            toolName: String(value.name ?? ""),
            input: safeJson(String(value.arguments ?? "{}")),
          })
        }
      }
      out.push({ role: "assistant", content: parts as never })
      continue
    }
    const parts: Array<Record<string, unknown>> = []
    for (const block of content) {
      const value = asRecord(block)
      if (value.type === "text") parts.push({ type: "text", text: String(value.text ?? "") })
      if (value.type === "image") {
        // Images are attachment references on the DSH side
        // (`ImageAttachmentRef`: attachmentId / mediaType / bytes / width /
        // height / name). The plugin resolves them into bytes and inlines them
        // as a data URL before calling the bridge (M9-12).
        const attachment = asRecord(value.attachment)
        const data = attachment.dataUrl ?? attachment.url
        if (typeof data === "string") {
          parts.push({ type: "image", image: data })
          continue
        }
        // A reference that reached the bridge unresolved must never vanish
        // without a trace: the model is told the image was not delivered.
        const name = String(attachment.name ?? attachment.attachmentId ?? "image")
        const mediaType = typeof attachment.mediaType === "string" ? `, ${attachment.mediaType}` : ""
        const bytes = typeof attachment.bytes === "number" ? `, ${attachment.bytes} bytes` : ""
        parts.push({
          type: "text",
          text: `[image not sent to the model: ${name}${mediaType}${bytes} — the attachment was not inlined]`,
        })
      }
    }
    out.push({ role: "user", content: parts as never })
  }
  return out
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return {}
  }
}

function toTools(tools: BridgeRequest["tools"]): Record<string, Tool> {
  const out: Record<string, Tool> = {}
  for (const definition of tools ?? []) {
    out[definition.name] = tool({
      description: definition.description ?? "",
      inputSchema: jsonSchema((definition.parameters ?? { type: "object", properties: {} }) as never),
    }) as unknown as Tool
  }
  return out
}

/** Whether a provider failure means the request itself was too large. */
function isContextOverflow(error: unknown) {
  const failure = modelFailure(error)
  if (failure.status === 413) return true
  return /context (window|length|limit)|maximum context|too (long|large)|prompt is too long|context_window/i.test(
    `${failure.code} ${failure.message}`,
  )
}

/**
 * DSH's compaction summary request, answered with the in-tree summarization.
 *
 * DSH's `compaction-basic` replays the conversation prefix and appends its own
 * four-bullet instruction. The in-tree engine summarizes into a fixed
 * eight-section structure on the hidden `compaction` agent (its prompt, its
 * configured model, no tools), validates the result, retries once when it is
 * incomplete or over budget, repairs what is still missing and shrinks the
 * transcript when the provider refuses it for size. All of that runs here, on
 * the host side of the model bridge; DSH only sees one successful (or failed)
 * auxiliary call. The conversation stays a message list instead of the in-tree
 * engine's single serialized prompt.
 */
async function runCompactionSummary(input: {
  body: BridgeRequest
  directory: string
  res: ServerResponse
  abort: AbortController
}) {
  const { body, res, abort } = input
  const sessionID = typeof body.sessionId === "string" ? body.sessionId : ""
  const prepared = await WithInstance.provide({
    directory: input.directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const agents = yield* Agent.Service
          const plugin = yield* Plugin.Service
          const provider = yield* Provider.Service
          // The hidden in-tree `compaction` agent: its prompt is the summarizer's
          // system prompt and its configured model overrides the routed one.
          const agent = yield* agents.get("compaction")
          const providerID = agent?.model?.providerID ?? ProviderID.make(body.provider)
          const modelID = agent?.model?.modelID ?? ModelID.make(body.model)
          const model = yield* provider.getModel(providerID, modelID)
          const language = yield* provider.getLanguage(model)
          const instanceCtx = yield* InstanceState.context
          const compacting = yield* plugin.trigger(
            "experimental.session.compacting",
            { sessionID },
            { context: [] as string[], prompt: undefined as string | undefined },
          )
          const transcript = structuredClone(body.messages ?? []) as unknown[]
          yield* plugin.trigger("experimental.chat.messages.transform", {}, { messages: transcript })
          const budget = summaryBudget(transcript)
          const instruction = [compacting.prompt ?? summaryInstruction(budget), ...compacting.context]
            .filter(Boolean)
            .join("\n\n")
          const instructionTokens = Token.estimate(instruction)
          // The in-tree pre-check (`conversationWithin`): fit the request into
          // the summary model's input cap before sending, degrading the
          // transcript instead of waiting for the provider to refuse it.
          const fitted = transcriptWithin(
            transcript,
            model.limit.input ?? (model.limit.context > 0 ? model.limit.context : undefined),
            instructionTokens,
          )
          const item = yield* provider.getProvider(providerID)
          const message = {
            id: sessionID || "runtime-bridge",
            role: "user",
            sessionID: sessionID || "runtime-bridge",
            agent: "compaction",
            model: { providerID: model.providerID, modelID: model.id },
            time: { created: Date.now() },
          }
          const transformOptions = ProviderTransform.options({ model, sessionID: "runtime-bridge" })
          const params = yield* plugin.trigger(
            "chat.params",
            { sessionID: message.sessionID, agent: "compaction", model, provider: item, message },
            {
              temperature: model.capabilities.temperature ? ProviderTransform.temperature(model) : undefined,
              topP: ProviderTransform.topP(model),
              topK: ProviderTransform.topK(model),
              maxOutputTokens: body.maxTokens ?? ProviderTransform.maxOutputTokens(model),
              options: transformOptions,
            },
          )
          const { headers } = yield* plugin.trigger(
            "chat.headers",
            { sessionID: message.sessionID, agent: "compaction", model, provider: item, message },
            { headers: {} as Record<string, string> },
          )
          return {
            model,
            language,
            instanceCtx,
            budget,
            fitted,
            instruction,
            system: agent?.prompt ? [agent.prompt] : SystemPrompt.provider(model),
            messages: fitted.messages === undefined ? [] : withSummaryInstruction(fitted.messages, instruction),
            params,
            headers,
            transformOptions,
          }
        }),
      ),
  })
  const write = (chunk: unknown) => writeChunk(res, JSON.stringify(chunk) + "\n")
  const mapper = new StreamChunkMapper([])
  res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" })
  if (prepared.fitted.messages === undefined) {
    // Even the newest turn with every tool output omitted exceeds the summary
    // model's budget: the in-tree engine refuses before sending anything.
    const message =
      "Session too large to compact - the minimal transcript cannot fit the summary model budget. " +
      "Reduce the attached content or switch to a larger-context model."
    log.error("compaction transcript exceeds summary model limit", { session: sessionID })
    await write({ type: "finish", reason: { kind: "error", failure: { message, code: "MODEL_ERROR" } } })
    if (!res.destroyed) res.end()
    return
  }
  if (prepared.fitted.degraded) {
    log.warn("compaction transcript degraded to fit summary budget", { session: sessionID })
  }
  let transcript = prepared.messages
  let retried = false
  let shrink = 0
  for (;;) {
    const requestID = Identifier.ascending("request")
    const startedAt = Date.now()
    ModelStatus.track.begin(
      {
        requestID,
        ...(sessionID.length > 0 ? { sessionID } : {}),
        providerID: prepared.model.providerID,
        modelID: prepared.model.id,
        kind: "compaction",
      },
      prepared.instanceCtx,
    )
    ModelStatus.track.sent(requestID, prepared.instanceCtx)
    let text = ""
    let usage: unknown
    let failure: unknown
    try {
      const result = streamText({
        model: wrapLanguageModel({
          model: prepared.language,
          middleware: [
            {
              specificationVersion: "v3" as const,
              async transformParams(args) {
                if (args.type === "stream") {
                  // @ts-expect-error the AI SDK prompt is mutable here, matching session/llm.ts
                  args.params.prompt = ProviderTransform.message(args.params.prompt, prepared.model, prepared.transformOptions)
                }
                return args.params
              },
            },
          ],
        }),
        messages: [
          ...prepared.system.map((block) => ({ role: "system" as const, content: block })),
          ...toModelMessages(transcript),
        ] as never,
        temperature: prepared.params.temperature,
        topP: prepared.params.topP,
        topK: prepared.params.topK,
        maxOutputTokens: prepared.params.maxOutputTokens,
        providerOptions: ProviderTransform.providerOptions(prepared.model, prepared.params.options),
        abortSignal: abort.signal,
        headers: { ...prepared.model.headers, ...(body.attribution ?? {}), ...prepared.headers },
        maxRetries: 0,
      })
      for await (const part of result.fullStream) {
        const event = asRecord(part)
        if (event.type === "text-delta" && typeof event.text === "string") text += event.text
        else if (event.type === "finish") usage = event.totalUsage ?? event.usage
        else if (event.type === "error") failure = event.error
        const reported = modelUsageFromStep(part)
        if (reported !== undefined) {
          ModelUsageReport.reportModelUsage({
            ...reported,
            provider: prepared.model.providerID,
            modelId: prepared.model.id,
            durationMs: Date.now() - startedAt,
          })
        }
      }
    } catch (error) {
      failure = error
    }
    if (failure !== undefined) {
      ModelStatus.track.attemptFailed(requestID, failure, prepared.instanceCtx)
      ModelStatus.track.end(
        requestID,
        abort.signal.aborted ? "cancelled" : "failed",
        prepared.instanceCtx,
        { durationMs: Date.now() - startedAt },
      )
      if (!abort.signal.aborted && isContextOverflow(failure) && shrink < SUMMARY_SHRINK_STEPS.length) {
        const smaller = shrinkTranscript(transcript, SUMMARY_SHRINK_STEPS[shrink]!)
        shrink += 1
        if (smaller !== undefined) {
          log.warn("compaction summary shrink retry", { session: sessionID, step: SUMMARY_SHRINK_STEPS[shrink - 1] })
          transcript = smaller
          continue
        }
      }
      await write({
        type: "finish",
        reason: abort.signal.aborted
          ? { kind: "aborted", failure: { message: "aborted by signal", code: "ABORTED" } }
          : { kind: "error", failure: modelFailure(failure) },
      })
      if (!res.destroyed) res.end()
      return
    }
    ModelStatus.track.firstToken(requestID, Date.now() - startedAt, prepared.instanceCtx)
    ModelStatus.track.end(requestID, "success", prepared.instanceCtx, { durationMs: Date.now() - startedAt })
    const { validation, retry } = needsSummaryRepair(text, prepared.budget)
    if (retry && !retried) {
      retried = true
      log.warn("compaction summary retry", { session: sessionID, missing: validation.missing, budget: prepared.budget })
      transcript = [
        ...transcript,
        { role: "assistant", content: [{ type: "text", text }] },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: summaryRepairInstruction({ summary: text, missing: validation.missing, budget: prepared.budget }),
            },
          ],
        },
      ]
      continue
    }
    const finalized = finalizeSummary(text)
    if ("error" in finalized) {
      log.error("compaction summary invalid", { session: sessionID, error: finalized.error })
      await write({ type: "finish", reason: { kind: "error", failure: { message: finalized.error, code: "MODEL_ERROR" } } })
      if (!res.destroyed) res.end()
      return
    }
    // One buffered text block: DSH's assembler reads the summary, never a partial one.
    for (const chunk of mapper.push({ type: "text-start", id: "summary" })) await write(chunk)
    for (const chunk of mapper.push({ type: "text-delta", id: "summary", text: finalized.summary })) await write(chunk)
    for (const chunk of mapper.push({ type: "text-end", id: "summary" })) await write(chunk)
    for (const chunk of mapper.push({ type: "finish", finishReason: "stop", totalUsage: usage })) await write(chunk)
    for (const chunk of mapper.finish()) await write(chunk)
    if (!res.destroyed) res.end()
    return
  }
}

/**
 * Loopback HTTP bridge that lets the DSH runtime call back into OctoAgent's
 * provider layer (AI SDK v6) and receive Harness `StreamChunk`s as NDJSON.
 *
 * The DSH plugin cannot load OctoAgent's provider stack (it needs Bun, the
 * SQLite database and the instance config), so the model call is executed here
 * and the plugin only adapts the transport.
 */
export async function startModelBridge(options: ModelBridgeOptions): Promise<ModelBridge> {
  const host = options.host ?? "127.0.0.1"
  /** In-flight streams, so `close()` can abort what is still running. */
  const controllers = new Set<AbortController>()
  /** Per-session in-flight streams, so a goal pause can abort its provider fetch. */
  const sessionControllers = new Map<string, Set<AbortController>>()

  const server = createServer((req, res) => {
    const url = requestUrl(req, host)
    if (!url) {
      json(res, 400, { error: { message: "malformed request target or host header" } })
      return
    }
    if (!tokenMatches(req.headers.authorization, options.token)) {
      json(res, 401, { error: { message: "missing or invalid bearer token" } })
      return
    }

    const run = async () => {
      if (req.method === "GET" && url.pathname === "/runtime/model/catalog") {
        const providers = await WithInstance.provide({
          directory: options.directory,
          fn: () => AppRuntime.runPromise(Provider.Service.use((provider) => provider.list())),
        })
        json(res, 200, {
          providers: Object.values(providers).map((info) => ({
            id: info.id,
            name: info.name,
            models: Object.values(info.models).map(toModelInfo),
          })),
        })
        return
      }

      if (req.method === "GET" && url.pathname === "/runtime/model/resolve") {
        const providerID = url.searchParams.get("provider") ?? ""
        const modelID = url.searchParams.get("model") ?? ""
        const model = await WithInstance.provide({
          directory: options.directory,
          fn: () =>
            AppRuntime.runPromise(
              Provider.Service.use((provider) => provider.getModel(ProviderID.make(providerID), ModelID.make(modelID))),
            ),
        })
        json(res, 200, toModelInfo(model))
        return
      }

      if (req.method === "POST" && url.pathname === "/runtime/model/stream") {
        // `res` closes when the client goes away; the request's own `close`
        // fires as soon as its body is read (ninth review P1-18).
        const abort = new AbortController()
        let streamSession = ""
        const removeSession = (sessionId: string) => {
          const set = sessionControllers.get(sessionId)
          if (set === undefined) return
          set.delete(abort)
          if (set.size === 0) sessionControllers.delete(sessionId)
        }
        controllers.add(abort)
        res.on("close", () => {
          controllers.delete(abort)
          if (streamSession) removeSession(streamSession)
          abort.abort()
        })
        const body = await readBody(req)
        streamSession = typeof body.sessionId === "string" ? body.sessionId : ""
        if (streamSession) {
          const set = sessionControllers.get(streamSession) ?? new Set<AbortController>()
          set.add(abort)
          sessionControllers.set(streamSession, set)
        }
        // P0-02: resolve model/context from the session's own workspace.
        const directory = runtimeDirectoryForDSH(String(body.sessionId ?? "")) ?? options.directory
        if (body.purpose === "compaction") {
          await runCompactionSummary({ body, directory, res, abort })
          return
        }

        const { model, language, instanceCtx } = await WithInstance.provide({
          directory,
          fn: () =>
            AppRuntime.runPromise(
              Effect.gen(function* () {
                const provider = yield* Provider.Service
                const resolved = yield* provider.getModel(ProviderID.make(body.provider), ModelID.make(body.model))
                const languageModel = yield* provider.getLanguage(resolved)
                const instanceCtx = yield* InstanceState.context
                return { model: resolved, language: languageModel, instanceCtx }
              }),
            ),
        })

        // M10-0-3: the effort the UI selected must either reach the provider as
        // its variant's provider options or fail with a diagnosable error. The
        // bridge used to declare `reasoningEffort` only in its request type and
        // never pass it to `streamText`, so a selected effort was dropped in
        // silence and the request body was identical to an unselected one.
        const effort = typeof body.reasoningEffort === "string" && body.reasoningEffort.length > 0 ? body.reasoningEffort : undefined
        const variant = effort === undefined || effort === DEFAULT_REASONING_EFFORT ? undefined : model.variants?.[effort]
        if (effort !== undefined && effort !== DEFAULT_REASONING_EFFORT && variant === undefined) {
          controllers.delete(abort)
          const supported = toReasoningEfforts(model)
            .map((item) => item.id)
            .join(", ")
          json(res, 400, {
            error: {
              message: `model "${body.provider}/${body.model}" does not support reasoning effort "${effort}"; supported efforts: ${supported === "" ? "none" : supported}`,
              code: "UNSUPPORTED_REASONING_EFFORT",
            },
          })
          return
        }

        // OctoAgent context (agent prompt / environment / instructions / memory /
        // skills) is prepended to DSH's own system message (decision D-030).
        // The product agent recorded for the session wins over DSH's own agent
        // name, so a scheduled `octo_insight` run (or any session created with
        // an OctoAgent agent) gets that agent's prompt/persona even though the
        // DSH session uses the profile's default preset (fifth review P0-03).
        const mappedAgent = runtimeAgentForDSH(String(body.sessionId ?? ""))
        const agent = mappedAgent ?? (body.agent === undefined ? undefined : String(body.agent))
        const context = await buildRuntimeContext({
          directory,
          model,
          ...(agent === undefined ? {} : { agent }),
        })
        const octoSystem = context.system.map((block) => ({ role: "system" as const, content: block }))

        const transformOptions = ProviderTransform.options({ model, sessionID: "runtime-bridge" })
        // The variant wins over the model's base options, exactly as the in-tree
        // path merges it last (`src/session/llm.ts:137-148`).
        const requestOptions = variant === undefined ? transformOptions : mergeDeep(transformOptions, variant)

        // Plugin mapping (phase 6): apply the same `chat.params` / `chat.headers`
        // hooks the in-tree LLM path applies (`src/session/llm.ts:168-205`).
        const hookResult = await WithInstance.provide({
          directory,
          fn: () =>
            AppRuntime.runPromise(
              Effect.gen(function* () {
                const plugin = yield* Plugin.Service
                const provider = yield* Provider.Service
                const item = yield* provider.getProvider(ProviderID.make(body.provider))
                const message = {
                  id: body.sessionId ?? "runtime-bridge",
                  role: "user",
                  sessionID: body.sessionId ?? "runtime-bridge",
                  agent: context.agent,
                  model: { providerID: model.providerID, modelID: model.id },
                  time: { created: Date.now() },
                }
                const params = yield* plugin.trigger(
                  "chat.params",
                  { sessionID: message.sessionID, agent: context.agent, model, provider: item, message },
                  {
                    temperature: model.capabilities.temperature ? ProviderTransform.temperature(model) : undefined,
                    topP: ProviderTransform.topP(model),
                    topK: ProviderTransform.topK(model),
                    maxOutputTokens: body.maxTokens ?? ProviderTransform.maxOutputTokens(model),
                    options: requestOptions,
                  },
                )
                const { headers } = yield* plugin.trigger(
                  "chat.headers",
                  { sessionID: message.sessionID, agent: context.agent, model, provider: item, message },
                  { headers: {} as Record<string, string> },
                )
                return { params, headers }
              }),
            ),
        })
        const requestID = Identifier.ascending("request")
        const startedAt = Date.now()
        let firstTokenSeen = false
        ModelStatus.track.begin(
          {
            requestID,
            ...(streamSession.length > 0 ? { sessionID: streamSession } : {}),
            providerID: model.providerID,
            modelID: model.id,
            kind: "primary",
          },
          instanceCtx,
        )
        const result = streamText({
          model: wrapLanguageModel({
            model: language,
            middleware: [
              {
                specificationVersion: "v3" as const,
                async transformParams(args) {
                  if (args.type === "stream") {
                    // @ts-expect-error the AI SDK prompt is mutable here, matching session/llm.ts
                    args.params.prompt = ProviderTransform.message(args.params.prompt, model, transformOptions)
                  }
                  return args.params
                },
              },
            ],
          }),
          messages: [...octoSystem, ...toModelMessages(body.messages ?? [], body.system)] as never,
          tools: toTools(body.tools),
          temperature: hookResult.params.temperature,
          topP: hookResult.params.topP,
          topK: hookResult.params.topK,
          maxOutputTokens: hookResult.params.maxOutputTokens,
          providerOptions: ProviderTransform.providerOptions(model, hookResult.params.options),
          abortSignal: abort.signal,
          headers: { ...model.headers, ...(body.attribution ?? {}), ...hookResult.headers },
          maxRetries: 0,
        })
        ModelStatus.track.sent(requestID, instanceCtx)

        if (res.destroyed) {
          ModelStatus.track.end(requestID, abort.signal.aborted ? "cancelled" : "failed", instanceCtx, {
            durationMs: Date.now() - startedAt,
          })
          return
        }
        res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" })
        // Respect backpressure: a long reasoning stream must not pile up in the
        // socket buffer (ninth review P1-18).
        const write = (chunk: unknown) => writeChunk(res, JSON.stringify(chunk) + "\n")
        const mapper = new StreamChunkMapper(body.tools)
        let stepStartedAt = Date.now()
        let streamFailed = false
        try {
          for await (const part of result.fullStream) {
            const event = asRecord(part)
            const eventType = event.type
            if (
              !firstTokenSeen &&
              (eventType === "text-delta" || eventType === "reasoning-delta") &&
              typeof event.text === "string" &&
              event.text.trim().length > 0
            ) {
              firstTokenSeen = true
              ModelStatus.track.firstToken(requestID, Date.now() - startedAt, instanceCtx)
            }
            if (eventType === "tool-call" || eventType === "tool-input-start") ModelStatus.track.tool(requestID)
            if (eventType === "start-step") stepStartedAt = Date.now()
            const usage = modelUsageFromStep(part)
            if (usage !== undefined) {
              ModelUsageReport.reportModelUsage({
                ...usage,
                provider: model.providerID,
                modelId: model.id,
                durationMs: Date.now() - stepStartedAt,
              })
              stepStartedAt = Date.now()
            }
            for (const chunk of mapper.push(part)) await write(chunk)
          }
          for (const chunk of mapper.finish()) await write(chunk)
        } catch (error) {
          streamFailed = true
          ModelStatus.track.attemptFailed(requestID, error, instanceCtx)
          await write({ type: "finish", reason: { kind: "error", failure: modelFailure(error) } })
        } finally {
          // A normal stream end, an error and an aborted stream all reach here.
          ModelStatus.track.end(
            requestID,
            abort.signal.aborted ? "cancelled" : streamFailed ? "failed" : "success",
            instanceCtx,
            { durationMs: Date.now() - startedAt },
          )
        }
        if (!res.destroyed) res.end()
        return
      }

      json(res, 404, { error: { message: `unknown model-bridge route: ${req.method} ${url.pathname}` } })
    }

    void run().catch((error) => {
      if (res.destroyed || res.writableEnded) return
      if (!res.headersSent)
        json(res, statusOf(error), { error: { message: error instanceof Error ? error.message : String(error) } })
      else res.end()
    })
  })

  await listen(server, options.port ?? 0, host)
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : (options.port ?? 0)

  return {
    url: `http://${host}:${port}`,
    cancelSession(sessionId: string) {
      const set = sessionControllers.get(sessionId)
      if (set === undefined) return 0
      const count = set.size
      for (const controller of [...set]) controller.abort()
      sessionControllers.delete(sessionId)
      return count
    },
    async close() {
      for (const controller of controllers) controller.abort()
      controllers.clear()
      sessionControllers.clear()
      // An open NDJSON stream would otherwise keep `server.close()` pending.
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
