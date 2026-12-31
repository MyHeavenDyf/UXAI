import { transportPrefix } from "./events"
import { Effect } from "effect"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { AppRuntime } from "@/effect/app-runtime"
import { extract, type ExtractResult } from "@/memory/extract"
import { MemoryStore } from "@/memory/store"
import * as Persist from "@/memory/persist"
import { WithInstance } from "@/project/with-instance"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"
import type { MessageV2 } from "@/session/message-v2"
import type { ControlPlane } from "./control"
import { CONTINUE_RECOVERY_ROOT_KEY, stripContinueRecovery } from "./continue-recovery"
import { collectRuntimeEvents, HISTORY_PAGE } from "./event-log"

type DshEvent = { type?: string; seq?: number; time?: number; data?: Record<string, unknown> }
type AssistantErrorShape = { name: string; data: Record<string, unknown> }
type ModelRef = { provider?: string; model?: string }

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

/** DSH built-in tool names that have a product-side UI/alias. */
const TOOL_NAME_ALIASES: Record<string, string> = {
  subagent: "task",
  web_fetch: "webfetch",
  todo_write: "todowrite",
  ask_user_question: "question",
}

/** DSH model-facing argument names → product tool-part input names. */
const INPUT_ALIASES: Record<string, string> = {
  file_path: "filePath",
  old_string: "oldString",
  new_string: "newString",
  replace_all: "replaceAll",
  agent_preset: "subagent_type",
}

function numberValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

function modelOf(event: DshEvent): ModelRef | undefined {
  const data = asRecord(event.data)
  if (event.type === "request/header") {
    const config = asRecord(asRecord(data.header).config)
    const provider = typeof config.provider === "string" ? config.provider : undefined
    const model = typeof config.model === "string" ? config.model : undefined
    if (provider !== undefined || model !== undefined) {
      return { ...(provider === undefined ? {} : { provider }), ...(model === undefined ? {} : { model }) }
    }
    return
  }
  if (event.type === "assistant/message") {
    const source = asRecord(asRecord(data.message).source)
    const provider = typeof source.provider === "string" ? source.provider : undefined
    const model = typeof source.model === "string" ? source.model : undefined
    if (provider !== undefined || model !== undefined) {
      return { ...(provider === undefined ? {} : { provider }), ...(model === undefined ? {} : { model }) }
    }
  }
}

function toolNameOf(raw: unknown) {
  const name = typeof raw === "string" && raw.length > 0 ? raw : "tool"
  return TOOL_NAME_ALIASES[name] ?? name
}

function normalizeToolInput(input: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...input }
  for (const [from, to] of Object.entries(INPUT_ALIASES)) {
    if (out[to] === undefined && out[from] !== undefined) out[to] = out[from]
  }
  return out
}

function contentParts(content: unknown, sessionID: string, messageID: string, time: number) {
  if (!Array.isArray(content)) return []
  const parts: MessageV2.Part[] = []
  let index = 0
  for (const raw of content) {
    const block = asRecord(raw)
    if (block.type === "text" || block.type === "reasoning") {
      parts.push({
        id: `prt_${messageID}_${index++}`,
        sessionID,
        messageID,
        type: block.type === "reasoning" ? "reasoning" : "text",
        text: String(block.text ?? ""),
        time: { start: time, end: time },
      } as unknown as MessageV2.Part)
      continue
    }
    if (block.type === "image" || block.type === "file") {
      // DSH stores durable attachment references, not inline bytes. The product
      // FilePart still needs a URL: an empty one renders as a file chip instead
      // of a broken image, and the asset library materializes the real file.
      const attachment = asRecord(block.attachment)
      const mediaType = typeof attachment.mediaType === "string" ? attachment.mediaType : undefined
      const name =
        typeof attachment.name === "string" && attachment.name.length > 0
          ? attachment.name
          : typeof attachment.attachmentId === "string"
            ? attachment.attachmentId
            : undefined
      parts.push({
        id: `prt_${messageID}_${index++}`,
        sessionID,
        messageID,
        type: "file",
        mime: mediaType ?? (block.type === "image" ? "image/png" : "application/octet-stream"),
        ...(name === undefined ? {} : { filename: name }),
        url: "",
      } as unknown as MessageV2.Part)
    }
  }
  return parts
}

function toolInput(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return asRecord(raw)
  try {
    const parsed = JSON.parse(raw)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { raw }
  } catch {
    return { raw }
  }
}

function contentToText(content: unknown) {
  if (!Array.isArray(content)) return typeof content === "string" ? content : ""
  return content
    .map((block) => {
      const value = asRecord(block)
      return value.type === "text" || value.type === "reasoning" ? String(value.text ?? "") : ""
    })
    .filter(Boolean)
    .join("\n")
}

function normalizeToolMetadata(
  name: string,
  input: Record<string, unknown>,
  meta: Record<string, unknown>,
  output: string,
) {
  const metadata: Record<string, unknown> = { ...meta }
  if (name === "bash") {
    if (typeof input.command === "string") metadata.command = input.command
    const exit = /\[exit code:\s*(-?\d+)\]/.exec(output)
    if (exit) metadata.exit = Number(exit[1])
  }
  if (name === "write" || name === "edit") {
    const path =
      typeof input.filePath === "string"
        ? input.filePath
        : typeof metadata.path === "string"
          ? metadata.path
          : undefined
    if (path !== undefined) metadata.path = path
    if (name === "write") {
      if (metadata.exists === undefined && typeof metadata.operation === "string") {
        metadata.exists = metadata.operation !== "create"
      }
    } else metadata.exists = true
  }
  if (name === "apply_patch") {
    const diffs = Array.isArray(metadata.diffs) ? metadata.diffs : []
    const files = diffs.flatMap((raw) => {
      const diff = asRecord(raw)
      const path = typeof diff.path === "string" ? diff.path : ""
      if (path.length === 0) return []
      const before = typeof diff.oldText === "string" ? diff.oldText : ""
      const after = typeof diff.newText === "string" ? diff.newText : ""
      return [
        {
          type: after.length === 0 && before.length > 0 ? "delete" : "update",
          filePath: path,
          relativePath: path,
          before,
          after,
        },
      ]
    })
    if (files.length > 0) metadata.files = files
  }
  return metadata
}

function toolTitle(name: string, metadata: Record<string, unknown>) {
  return typeof metadata.title === "string" && metadata.title.length > 0 ? metadata.title : name
}

function abortedError(): AssistantErrorShape {
  return { name: "MessageAbortedError", data: { message: "aborted" } }
}

function failureError(failure: unknown, providerID: string): AssistantErrorShape | undefined {
  const record = asRecord(failure)
  const message = typeof record.message === "string" ? record.message : ""
  const code = typeof record.code === "string" ? record.code : ""
  if (message.length === 0 && code.length === 0) return
  const status = typeof record.status === "number" ? record.status : undefined
  const upperCode = code.toUpperCase()
  if (upperCode.includes("CONTEXT_WINDOW") || upperCode.includes("CONTEXT_LIMIT")) {
    return { name: "ContextOverflowError", data: { message: message || code } }
  }
  if (status === 401 || status === 403 || upperCode.includes("AUTH")) {
    return { name: "ProviderAuthError", data: { providerID, message: message || code } }
  }
  return {
    name: "APIError",
    data: { message: message || code, isRetryable: false, ...(status === undefined ? {} : { statusCode: status }) },
  }
}

function tokenUsage(raw: unknown) {
  const usage = asRecord(raw)
  if (Object.keys(usage).length === 0) return
  const total = typeof usage.totalTokens === "number" ? numberValue(usage.totalTokens) : undefined
  return {
    ...(total === undefined ? {} : { total }),
    input: numberValue(usage.inputTokens),
    output: numberValue(usage.outputTokens),
    reasoning: numberValue(usage.reasoningTokens),
    cache: {
      read: numberValue(usage.cacheReadTokens),
      write: numberValue(usage.cacheWriteTokens),
    },
  }
}

/** Characters of the text blocks of one summary payload (the checkpoint body DSH lands). */
function summaryTextLength(summary: unknown) {
  if (!Array.isArray(summary)) return 0
  return summary.reduce((total, block) => {
    const record = asRecord(block)
    return record.type === "text" ? total + String(record.text ?? "").length : total
  }, 0)
}

function isConversationUserMessage(data: Record<string, unknown>) {
  const kind = asRecord(data.source).kind
  // Legacy logs have no source. DSH native user input uses `kind: "user"`
  // (including user-rpc). A07: an Agent message delivered into a child's inbox
  // (or a historical Team mailbox delivery) is real conversation the child
  // received and must be visible in its session view. Other kinds remain
  // model context / control data and stay hidden.
  return (
    kind === undefined ||
    kind === "user" ||
    kind === "agent-message" ||
    kind === "team-message"
  )
}

/** Whether a raw DSH `user/message` event is a real product-visible user turn. */
export function isConversationUserEvent(event: unknown) {
  return isConversationUserMessage(asRecord(asRecord(event).data))
}

/** DSH message ids are free-form; the product contract expects OctoAgent's `msg_` prefix. */
function messageIDOf(raw: unknown, fallback: string) {
  const id = typeof raw === "string" && raw.length > 0 ? raw : fallback
  return id.startsWith("msg") ? id : `msg_${id}`
}

/**
 * Materialize a DSH event log into OctoAgent `MessageV2.WithParts` rows.
 *
 * Memory extraction reads OctoAgent messages through `Session.messages`, and
 * the product reads them through `GET /session/:id/message` (phase 8.4), so a
 * DSH session has to be projected into rows that satisfy the `MessageV2`
 * schema — including the assistant-only fields (`parentID`, `path`, `cost`,
 * `tokens`) the DSH log does not carry.
 */
export function toWithParts(
  events: readonly unknown[],
  sessionID: string,
  options: {
    directory?: string
    boundary?: number
    parentID?: string
    agent?: string
    /**
     * `created` of the last row already emitted for this session. The live
     * bridge projects one committed event at a time, so without it every page
     * restarts at the turn boundary and the first assistant row ties with its
     * user row — consumers break that tie by id and the row can vanish.
     */
    after?: number
    resolveSessionID?: (dshSessionID: string) => string | undefined
    /**
     * Input tokens of the last routed request before this window, when the
     * window itself carries no assistant usage (the live bridge projects a
     * compaction transaction on its own). A post-compaction estimate needs it.
     */
    usageBaseline?: number
  } = {},
): MessageV2.WithParts[] {
  const out: MessageV2.WithParts[] = []
  const directory = options.directory ?? process.cwd()
  /** Parent log catalog: subagent display name → DSH child session id. */
  const subagentChildren = new Map<string, string>()
  for (const raw of events) {
    const event = raw as DshEvent
    if (event.type !== "subagent/catalog") continue
    const data = asRecord(event.data)
    if (typeof data.name === "string" && typeof data.childId === "string") {
      subagentChildren.set(data.name, data.childId)
    }
  }
  /**
   * Look ahead to the request that will serve each user turn. DSH appends the
   * `request/header` after the user message, so scanning forward in order left
   * the first user row with provider/model "unknown" (and the model picker
   * unable to restore itself).
   */
  const upcomingModels: ModelRef[] = new Array(events.length)
  let upcoming: ModelRef = {}
  for (let index = events.length - 1; index >= 0; index--) {
    const model = modelOf(events[index] as DshEvent)
    if (model !== undefined) upcoming = { ...upcoming, ...model }
    upcomingModels[index] = upcoming
  }
  let providerID = upcomingModels[0]?.provider ?? "unknown"
  let modelID = upcomingModels[0]?.model ?? "unknown"
  let agent = options.agent ?? "runtime"
  let parentID = messageIDOf(options.parentID, "dsh_root")
  /**
   * Tool calls DSH logs as standalone events. They are buffered and attached to
   * the assistant message of the turn they belong to; a call that is never
   * followed by one is flushed into a synthetic assistant row.
   */
  type PendingTool = {
    callId: string
    name: string
    input: Record<string, unknown>
    start: number
    part?: { state: unknown }
    result?: { output: string; isError: boolean; time: number; meta: Record<string, unknown> }
  }
  const pending: PendingTool[] = []
  const tools = new Map<string, PendingTool>()
  /**
   * Time of the last user/assistant/tool event. A committed assistant message
   * only carries its commit time; using the previous boundary as `created`
   * gives the UI a real turn duration instead of `0 秒` (and keeps multi-step
   * assistant rows in narrative order).
   */
  let boundary = options.boundary ?? 0
  /**
   * `created` of the previously emitted row. DSH message ids are not
   * chronological, so consumers break equal `created` values by id; an assistant
   * row that shares its user row's `created` can sort before it and disappear
   * from the turn (ninth review P0-03). Keep `created` strictly increasing.
   */
  let lastCreated = options.after ?? 0
  const nextCreated = (time: number) => (lastCreated = Math.max(time, lastCreated + 1))

  const assistantRow = (
    id: string,
    time: number,
    source: Record<string, unknown>,
    created = nextCreated(boundary > 0 ? Math.min(boundary, time) : time),
  ) => {
    lastCreated = created
    const row: MessageV2.WithParts = {
      info: {
        id,
        sessionID,
        role: "assistant",
        time: { created, completed: time },
        parentID,
        providerID: typeof source.provider === "string" ? source.provider : providerID,
        modelID: typeof source.model === "string" ? source.model : modelID,
        // DSH carries no equivalent of these fields; the projection fills the
        // schema-required ones with neutral values.
        mode: "dsh",
        agent,
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      } as unknown as MessageV2.Info,
      parts: [],
    }
    out.push(row)
    return row
  }

  const metadataFor = (tool: PendingTool) => {
    const result = tool.result
    if (result === undefined) return {}
    const metadata = normalizeToolMetadata(tool.name, tool.input, result.meta, result.output)
    if (tool.name === "task") {
      const name = typeof result.meta.name === "string" ? result.meta.name : ""
      if (name.length > 0) {
        const child = subagentChildren.get(name)
        const mapped = child === undefined ? undefined : options.resolveSessionID?.(child)
        if (mapped !== undefined) metadata.sessionId = mapped
      }
    }
    return metadata
  }

  const stateOf = (tool: PendingTool) => {
    if (!tool.result) return { status: "running", input: tool.input, time: { start: tool.start } }
    const metadata = metadataFor(tool)
    if (tool.result.isError) {
      return {
        status: "error",
        input: tool.input,
        error: tool.result.output,
        ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
        time: { start: tool.start, end: tool.result.time },
      }
    }
    return {
      status: "completed",
      input: tool.input,
      output:
        tool.result.output.length > 0
          ? tool.result.output
          : tool.name === "read_image" && typeof metadata.path === "string"
            ? `[image] ${metadata.path}`
            : "",
      title: toolTitle(tool.name, metadata),
      metadata,
      time: { start: tool.start, end: tool.result.time },
    }
  }

  const attach = (row: MessageV2.WithParts, tool: PendingTool) => {
    if (tool.part !== undefined) return
    const part = {
      id: `prt_${row.info.id}_tool_${tool.callId}`,
      sessionID,
      messageID: row.info.id,
      type: "tool",
      callID: tool.callId,
      tool: tool.name,
      state: stateOf(tool),
    } as unknown as MessageV2.Part
    row.parts.push(part)
    tool.part = part as unknown as { state: unknown }
  }

  const flush = (row: MessageV2.WithParts) => {
    for (const tool of pending.splice(0)) attach(row, tool)
  }

  let partial: MessageV2.WithParts | undefined
  /** Assistant row that ended the current turn (used to avoid duplicate abort rows). */
  let turnAssistant: MessageV2.WithParts | undefined
  type CompactionState = {
    manual: boolean
    provider?: string
    model?: string
    summary?: unknown
    checkpointID?: string
    /** Heuristic token price of the range the summary replaced (`compaction/summary`). */
    shadowedTokenCount?: number
    /** Surface seqs of the range the summary replaced, in surface order (`compaction/summary`). */
    shadowedSeqs?: number[]
    /** Provider usage of the summarization request, when DSH reported one. */
    usage?: ReturnType<typeof tokenUsage>
  }
  const compactions = new Map<string, CompactionState>()
  /**
   * Product row id of each DSH surface node that produced one, by event seq.
   * `compaction/summary` names the replaced range by seq; the product's
   * `filterCompacted` folds history by the row id of the first retained row
   * (`tail_start_id`), so the retained tail's first row is looked up here.
   */
  const rowIDBySeq = new Map<number, string>()
  /** DSH command lifecycle rows, keyed by DSH commandId (M13). */
  const commands = new Map<string, { row: MessageV2.WithParts; part: MessageV2.Part }>()
  let pendingContinue: string | undefined
  /** Input tokens (input + cache read/write) of the last routed request this window saw. */
  let lastUsageTokens: number | undefined
  /**
   * `tail_start_id` for one compaction: the first row after the replaced range
   * that the product would still show. DSH retains a token-priced tail and
   * never splits a tool-call/result pair, so the first surface seq after the
   * shadowed range is the retained tail's head; the row it belongs to (or the
   * next one that produced a row) is the anchor `filterCompacted` keeps from.
   */
  const tailStartIDOf = (shadowedSeqs: readonly number[] | undefined) => {
    if (shadowedSeqs === undefined || shadowedSeqs.length === 0) return undefined
    const last = Math.max(...shadowedSeqs)
    // Surface positions are not seq order after a replacement, so the retained
    // head is the smallest surface seq above the shadowed range.
    const candidates = [...rowIDBySeq.keys()].filter((seq) => seq > last).sort((left, right) => left - right)
    for (const seq of candidates) {
      const id = rowIDBySeq.get(seq)
      if (id !== undefined) return id
    }
    return undefined
  }

  /**
   * The product turn a compaction anchors on: a user row carrying the
   * `compaction` part, plus the `/compact` echo for a manual one. DSH lands the
   * same shape as a `compact-checkpoint` user message; a failed attempt has no
   * checkpoint, so the row is synthesized from the transaction state.
   */
  const compactionUserRow = (messageID: string, time: number, compactionId: string, state: CompactionState) => {
    const parts: MessageV2.Part[] = [
      {
        id: `prt_${messageID}_0`,
        sessionID,
        messageID,
        type: "compaction",
        auto: !state.manual,
        ...(state.shadowedSeqs === undefined ? {} : { tail_start_id: tailStartIDOf(state.shadowedSeqs) }),
      } as unknown as MessageV2.Part,
    ]
    if (state.manual) {
      parts.push({
        id: `prt_${messageID}_1`,
        sessionID,
        messageID,
        type: "text",
        text: "/compact",
        synthetic: true,
        time: { start: time, end: time },
      } as unknown as MessageV2.Part)
    }
    out.push({
      info: {
        id: messageID,
        sessionID,
        role: "user",
        time: { created: nextCreated(time) },
        agent,
        model: { providerID, modelID },
      } as unknown as MessageV2.Info,
      parts,
    })
    parentID = messageID
    boundary = time
    turnAssistant = undefined
    state.checkpointID = messageID
    compactions.set(compactionId, state)
  }

  /** The assistant summary row of one compaction attempt (a failure carries the error). */
  const compactionSummaryRow = (compactionId: string, time: number, state: CompactionState, error?: string) => {
    const row = assistantRow(
      messageIDOf(undefined, `compaction_summary_${compactionId}`),
      time,
      {
        ...(state.provider === undefined ? {} : { provider: state.provider }),
        ...(state.model === undefined ? {} : { model: state.model }),
      },
    )
    if (Array.isArray(state.summary)) row.parts = contentParts(state.summary, sessionID, row.info.id, time)
    const info = row.info as unknown as { summary?: boolean; finish?: string; error?: AssistantErrorShape }
    info.summary = true
    info.finish = error === undefined ? "stop" : "error"
    if (error !== undefined) {
      info.error = failureError({ message: error }, providerID) ?? {
        name: "APIError",
        data: { message: error, isRetryable: false },
      }
    }
    // The summarization request's own usage, like the in-tree summary message.
    if (state.usage !== undefined) (row.info as unknown as { tokens: unknown }).tokens = state.usage
    boundary = time
    turnAssistant = row
  }

  /**
   * Estimated input tokens of the next request after one compaction: the last
   * routed request minus the replaced range's shadow price plus the summary.
   * The in-tree engine dry-runs the next request; DSH logs neither its system
   * nor tool cost here, so the routed usage is the anchor and the shadow price
   * (DSH's own fixed estimator) the delta.
   */
  const compactionEstimate = (state: CompactionState) => {
    if (state.shadowedTokenCount === undefined) return undefined
    const baseline = lastUsageTokens ?? options.usageBaseline
    if (baseline === undefined) return undefined
    const summaryTokens =
      state.usage !== undefined && state.usage.output > 0
        ? state.usage.output
        : Math.ceil(summaryTextLength(state.summary) / 4)
    return {
      tokens: Math.max(0, baseline - state.shadowedTokenCount + summaryTokens),
      ...(state.provider === undefined ? {} : { providerID: state.provider }),
      ...(state.model === undefined ? {} : { modelID: state.model }),
    }
  }

  /** Stamp one post-compaction estimate on the anchor row's `compaction` part. */
  const attachCompactionEstimate = (
    messageID: string,
    estimate: { tokens: number; providerID?: string; modelID?: string },
  ) => {
    const anchor = out.find((row) => row.info.id === messageID)
    const part = anchor?.parts.find((item) => item.type === "compaction") as
      | { estimated_tokens?: number; estimated_provider_id?: string; estimated_model_id?: string }
      | undefined
    if (!part) return
    part.estimated_tokens = estimate.tokens
    if (estimate.providerID !== undefined) part.estimated_provider_id = estimate.providerID
    if (estimate.modelID !== undefined) part.estimated_model_id = estimate.modelID
  }

  for (let eventIndex = 0; eventIndex < events.length; eventIndex++) {
    const event = events[eventIndex] as DshEvent
    const data = asRecord(event.data)
    const time = typeof event.time === "number" ? event.time : Date.now()

    if (event.type === "turn/start") {
      partial = undefined
      turnAssistant = undefined
      continue
    }

    if (event.type === "agent-preset/selected") {
      if (options.agent === undefined && typeof data.agentPreset === "string" && data.agentPreset.length > 0) {
        agent = data.agentPreset
      }
      continue
    }

    if (event.type === "compaction/start") {
      const id = typeof data.compactionId === "string" ? data.compactionId : `compaction_${event.seq ?? out.length}`
      const state = compactions.get(id) ?? { manual: false }
      if (typeof data.sourceCommandId === "string") state.manual = true
      compactions.set(id, state)
      continue
    }

    if (event.type === "compaction/summary") {
      const id = typeof data.compactionId === "string" ? data.compactionId : `compaction_${event.seq ?? out.length}`
      const state = compactions.get(id) ?? { manual: typeof data.sourceCommandId === "string" }
      if (typeof data.sourceCommandId === "string") state.manual = true
      if (typeof data.provider === "string") {
        state.provider = data.provider
        providerID = data.provider
      }
      if (typeof data.model === "string") {
        state.model = data.model
        modelID = data.model
      }
      if (Array.isArray(data.summary)) state.summary = data.summary
      if (typeof data.shadowedTokenCount === "number") state.shadowedTokenCount = data.shadowedTokenCount
      if (Array.isArray(data.shadowedSeqs)) state.shadowedSeqs = data.shadowedSeqs.map(Number).filter(Number.isFinite)
      const summaryUsage = tokenUsage(data.usage)
      if (summaryUsage !== undefined) state.usage = summaryUsage
      compactions.set(id, state)
      continue
    }

    if (event.type === "compaction/end") {
      const id = typeof data.compactionId === "string" ? data.compactionId : `compaction_${event.seq ?? out.length}`
      const state = compactions.get(id)
      if (state === undefined) continue
      const error = typeof data.error === "string" ? data.error : undefined
      // A failed attempt never reaches DSH's commit stage, so it has no
      // checkpoint: `compaction/end{error}` is the only durable trace. Without
      // the synthesized anchor the product would show no compaction at all.
      if (state.checkpointID === undefined && (error !== undefined || state.summary !== undefined)) {
        compactionUserRow(messageIDOf(undefined, `compaction_${id}`), time, id, state)
      }
      if (state.checkpointID === undefined) continue
      compactionSummaryRow(id, time, state, error)
      if (error !== undefined) continue
      pendingContinue = id
      const estimate = compactionEstimate(state)
      if (estimate !== undefined) attachCompactionEstimate(state.checkpointID, estimate)
      continue
    }

    if (event.type === "request/header") {
      const config = asRecord(asRecord(data.header).config)
      if (typeof config.provider === "string") providerID = config.provider
      if (typeof config.model === "string") modelID = config.model
      continue
    }

    if (event.type === "command/run") {
      const commandId = typeof data.commandId === "string" ? data.commandId : undefined
      if (commandId === undefined) continue
      const name = typeof data.name === "string" ? data.name : ""
      const args = typeof data.args === "string" ? data.args : ""
      const userID = messageIDOf(undefined, `command_${commandId}`)
      // DSH's rawInput includes the separator whitespace; do not add a second
      // space when displaying the command.
      const text = `/${name}${args.length > 0 && !/^\s/.test(args) ? " " : ""}${args}`
      const part = {
        id: `prt_${userID}_0`,
        sessionID,
        messageID: userID,
        type: "text",
        text,
        metadata: { command: { id: commandId, name, arguments: args, kind: "run" } },
        time: { start: time },
      } as unknown as MessageV2.Part
      const row: MessageV2.WithParts = {
        info: {
          id: userID,
          sessionID,
          role: "user",
          time: { created: nextCreated(time) },
          agent,
          model: { providerID, modelID },
        } as unknown as MessageV2.Info,
        parts: [part],
      }
      out.push(row)
      commands.set(commandId, { row, part })
      parentID = userID
      continue
    }

    if (event.type === "command/done") {
      const commandId = typeof data.commandId === "string" ? data.commandId : undefined
      if (commandId === undefined) continue
      const kind = typeof data.kind === "string" ? data.kind : "error"
      const result = typeof data.text === "string" ? data.text : undefined
      const existing = commands.get(commandId)
      if (existing) {
        const metadata = (existing.part as { metadata?: Record<string, unknown> }).metadata ?? {}
        const command = (metadata.command ?? {}) as Record<string, unknown>
        ;(existing.part as { metadata?: Record<string, unknown> }).metadata = {
          ...metadata,
          command: { ...command, kind, ...(result === undefined ? {} : { result }), done: true },
        }
        const started = (existing.part as { time?: { start?: number } }).time?.start ?? time
        ;(existing.part as { time?: { start: number; end: number } }).time = { start: started, end: time }
        continue
      }
      // A page can start after `command/run`; keep the result as its own row
      // instead of silently dropping the direct output.
      const userID = messageIDOf(undefined, `command_${commandId}`)
      const part = {
        id: `prt_${userID}_0`,
        sessionID,
        messageID: userID,
        type: "text",
        text: result ?? "",
        metadata: { command: { id: commandId, kind, ...(result === undefined ? {} : { result }), done: true } },
        time: { start: time, end: time },
      } as unknown as MessageV2.Part
      out.push({
        info: {
          id: userID,
          sessionID,
          role: "user",
          time: { created: nextCreated(time) },
          agent,
          model: { providerID, modelID },
        } as unknown as MessageV2.Info,
        parts: [part],
      })
      commands.set(commandId, { row: out[out.length - 1]!, part })
      parentID = userID
      continue
    }

    if (event.type === "user/message") {
      partial = undefined
      const source = asRecord(data.source)
      if (source.kind === "compact-checkpoint") {
        const id = typeof source.compactionId === "string" ? source.compactionId : `compaction_${event.seq ?? out.length}`
        const state = compactions.get(id) ?? { manual: typeof source.sourceCommandId === "string" }
        if (typeof source.sourceCommandId === "string") state.manual = true
        compactionUserRow(messageIDOf(data.id, `compaction_${id}`), time, id, state)
        continue
      }
      // DSH writes model context, skill catalogs, time snapshots, goal/team
      // messages and compaction checkpoints as synthetic user messages. Only a
      // real user input (or a legacy log without a source) is conversation.
      if (!isConversationUserMessage(data)) continue
      pendingContinue = undefined
      if (pending.length > 0) flush(assistantRow(messageIDOf(undefined, `tools_${event.seq ?? out.length}`), time, {}))
      const id = messageIDOf(data.id, `user_${event.seq ?? out.length}`)
      if (typeof event.seq === "number") rowIDBySeq.set(event.seq, id)
      parentID = id
      turnAssistant = undefined
      const nextModel = upcomingModels[eventIndex]
      if (nextModel?.provider !== undefined) providerID = nextModel.provider
      if (nextModel?.model !== undefined) modelID = nextModel.model
      const parts = contentParts(data.content, sessionID, id, time)
      const root = out.findLast(
        (row) =>
          row.info.role === "user" &&
          !row.parts.some(
            (part) =>
              part.type === "text" &&
              part.synthetic === true &&
              asRecord(part.metadata).continue_recovery === true,
          ),
      )?.info.id
      for (const part of parts) {
        if (part.type !== "text") continue
        const text = stripContinueRecovery(part.text)
        if (text === undefined) continue
        part.text = text
        part.synthetic = true
        part.metadata = {
          ...asRecord(part.metadata),
          continue_recovery: true,
          ...(root === undefined ? {} : { [CONTINUE_RECOVERY_ROOT_KEY]: root }),
        }
      }
      out.push({
        info: {
          id,
          sessionID,
          role: "user",
          time: { created: nextCreated(time) },
          agent,
          model: { providerID, modelID },
        } as unknown as MessageV2.Info,
        parts,
      })
      boundary = time
      continue
    }

    // DSH stores interrupted provider output as a durable attempt, not a
    // message. Project only visible text, never reasoning or uncommitted calls.
    if (event.type === "assistant/attempt" && Array.isArray(data.stream)) {
      const text = transportPrefix(data)
      if (!text) continue
      const id = messageIDOf(undefined, `partial_${event.seq ?? out.length}`)
      const row = assistantRow(id, time, {})
      row.parts = contentParts([{ type: "text", text }], sessionID, id, time)
      partial = row
      continue
    }

    if (event.type === "assistant/message") {
      if (pendingContinue !== undefined) {
        const compaction = compactions.get(pendingContinue)
        const id = messageIDOf(undefined, `compaction_continue_${pendingContinue}`)
        const continueTime = boundary > 0 && boundary < time ? boundary : Math.max(0, time - 1)
        out.push({
          info: {
            id,
            sessionID,
            role: "user",
            time: { created: nextCreated(continueTime) },
            agent,
            model: { providerID: compaction?.provider ?? providerID, modelID: compaction?.model ?? modelID },
          } as unknown as MessageV2.Info,
          parts: [
            {
              id: `prt_${id}_0`,
              sessionID,
              messageID: id,
              type: "text",
              text: "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.",
              synthetic: true,
              metadata: { compaction_continue: true },
              time: { start: continueTime, end: continueTime },
            } as unknown as MessageV2.Part,
          ],
        })
        parentID = id
        pendingContinue = undefined
      }
      const message = asRecord(data.message)
      const id = messageIDOf(message.id, `assistant_${event.seq ?? out.length}`)
      if (typeof event.seq === "number") rowIDBySeq.set(event.seq, id)
      const row = assistantRow(id, time, asRecord(message.source))
      row.parts = contentParts(message.content, sessionID, id, time)
      // Retries may restart from the beginning or continue the visible text.
      // Never join attempts across turns or through a tool step.
      const first = row.parts.find((part) => part.type === "text")
      const prefix = partial?.parts[0]
      if (partial && prefix?.type === "text" && first && out.at(-2) === partial) {
        if (!first.text.startsWith(prefix.text)) first.text = prefix.text + "\n\n" + first.text
        out.splice(-2, 1)
      }
      partial = undefined
      const usage = tokenUsage(data.usage)
      if (usage !== undefined) (row.info as unknown as { tokens: unknown }).tokens = usage
      if (usage !== undefined) lastUsageTokens = usage.input + usage.cache.read + usage.cache.write
      if (data.interrupted === true) {
        ;(row.info as unknown as { error?: AssistantErrorShape }).error = abortedError()
      }
      // The assistant message advertises every tool call as a `tool-call`
      // content block before DSH appends the standalone lifecycle events. Attach
      // those parts to this row immediately so the UI shows a running tool card
      // while the tool is still executing.
      const content = Array.isArray(message.content) ? message.content : []
      for (const raw of content) {
        const block = asRecord(raw)
        if (block.type !== "tool-call") continue
        const callId = typeof block.id === "string" && block.id.length > 0 ? block.id : undefined
        if (callId === undefined) continue
        const existing = tools.get(callId)
        if (existing !== undefined) {
          attach(row, existing)
          continue
        }
        const tool: PendingTool = {
          callId,
          name: toolNameOf(block.name),
          input: normalizeToolInput(toolInput(block.arguments)),
          start: time,
        }
        tools.set(callId, tool)
        attach(row, tool)
      }
      flush(row)
      boundary = time
      turnAssistant = row
      continue
    }

    if (event.type === "tool/call") {
      const callId = String(data.callId ?? `call_${event.seq ?? out.length}`)
      const existing = tools.get(callId)
      if (existing !== undefined) {
        existing.start = time
        existing.name = toolNameOf(data.name)
        if (existing.part !== undefined && existing.result === undefined) {
          existing.part.state = stateOf(existing)
        }
      } else {
        const tool: PendingTool = {
          callId,
          name: toolNameOf(data.name),
          input: normalizeToolInput(toolInput(data.arguments)),
          start: time,
        }
        tools.set(callId, tool)
        pending.push(tool)
      }
      boundary = time
      continue
    }

    if (event.type === "tool/result") {
      const message = asRecord(data.message)
      const tool = tools.get(String(message.toolCallId ?? data.callId ?? ""))
      if (!tool) continue
      const result = {
        output: contentToText(message.content),
        isError: message.isError === true,
        time,
        meta: asRecord(data.meta),
      }
      tool.result = result
      boundary = time
      if (tool.part) tool.part.state = stateOf(tool)
      continue
    }

    if (event.type === "turn/end") {
      partial = undefined
      const reason = asRecord(data.reason)
      const kind = typeof reason.kind === "string" ? reason.kind : ""
      // The product's continue contract reads `finish` to tell a normally
      // completed turn from an interrupted one. DSH only exposes the outcome
      // on `turn/end`, so mirror it onto the turn's last assistant row.
      if (turnAssistant !== undefined) {
        if (kind === "completed") {
          ;(turnAssistant.info as unknown as { finish?: string }).finish = "stop"
        } else if (kind === "length" || kind === "max-tokens") {
          ;(turnAssistant.info as unknown as { finish?: string }).finish = "length"
        }
      }
      const currentError = asRecord((turnAssistant?.info as unknown as { error?: unknown } | undefined)?.error).name
      if ((kind === "aborted" || kind === "interrupted") && currentError !== "MessageAbortedError") {
        const row = assistantRow(messageIDOf(undefined, `aborted_${event.seq ?? out.length}`), time, {})
        ;(row.info as unknown as { error?: AssistantErrorShape }).error = abortedError()
        boundary = time
      }
      if (kind === "error") {
        const failure = failureError(reason.error, providerID)
        if (failure !== undefined) {
          const row = assistantRow(messageIDOf(undefined, `error_${event.seq ?? out.length}`), time, {})
          ;(row.info as unknown as { error?: AssistantErrorShape }).error = failure
          boundary = time
        }
      }
    }
  }

  if (pending.length > 0) flush(assistantRow(messageIDOf(undefined, `tools_${out.length}`), Date.now(), {}, boundary || Date.now()))
  // The retained tail is only known once every event is projected: the rows
  // after a compaction may lie past its `compaction/end` in the same log.
  for (const state of compactions.values()) {
    if (state.shadowedSeqs === undefined || state.checkpointID === undefined) continue
    const part = out
      .find((row) => row.info.id === state.checkpointID)
      ?.parts.find((item) => item.type === "compaction") as { tail_start_id?: string } | undefined
    const tail = tailStartIDOf(state.shadowedSeqs)
    if (part !== undefined && tail !== undefined) part.tail_start_id = tail
  }

  return out
}

/**
 * Minimum interval between two extractions of one session (M10-A-3).
 *
 * Every idle notice used to re-read the whole event log and start a new
 * extraction: a session that goes idle and running again quickly paid the full
 * read several times per turn, and two idle notices could run two concurrent
 * full reads of the same log.
 */
const MIN_INTERVAL_MS = 30_000

/** A cached log bigger than this is not kept; the next extraction re-reads it. */
const MAX_CACHED_EVENTS = 20_000

/** How long a session's cached log survives without an extraction (M10-A-3). */
export const MEMORY_STATE_IDLE_MS = 30 * 60 * 1000

type SessionLog = { events: unknown[]; lastSeq: number; at: number }
type ExtractionOutcome = ExtractResult | { outcome: "disabled" }

/** Events already read per session, so only the appended tail is fetched again. */
const sessionLogs = new Map<string, SessionLog>()
/** One in-flight extraction per session: concurrent idle notices share it. */
const inflight = new Map<string, Promise<ExtractionOutcome>>()
/** When each session was last extracted, for the minimum interval. */
const lastExtraction = new Map<string, number>()
/** A throttled idle notice is not lost: it runs when the interval expires. */
const trailing = new Map<string, ReturnType<typeof setTimeout>>()

function minIntervalMs() {
  const raw = Number(process.env.OCTO_MEMORY_MIN_INTERVAL_MS)
  return Number.isFinite(raw) && raw >= 0 ? raw : MIN_INTERVAL_MS
}

function seqOf(event: unknown) {
  const seq = (event as { seq?: unknown } | undefined)?.seq
  return typeof seq === "number" && Number.isFinite(seq) ? seq : undefined
}

/**
 * The session's event log, read incrementally (M10-A-3).
 *
 * A cached log is resumed at its last known position instead of zero. That read
 * starts *at* the last cached event, so the overlap doubles as an integrity
 * check: a log that was replaced or truncated (the position is gone) falls back
 * to a full read instead of silently extracting a stale prefix.
 */
async function readSessionLog(control: ControlPlane, dshSessionID: string) {
  const cached = sessionLogs.get(dshSessionID)
  if (!cached) return collectRuntimeEvents(control, dshSessionID, HISTORY_PAGE, 0)
  const tail = await collectRuntimeEvents(control, dshSessionID, HISTORY_PAGE, cached.lastSeq)
  if (seqOf(tail[0]) !== cached.lastSeq) return collectRuntimeEvents(control, dshSessionID, HISTORY_PAGE, 0)
  return [...cached.events, ...tail.slice(1)]
}

/** Remember what was read, unless the log grew past the cache ceiling. */
function rememberSessionLog(dshSessionID: string, events: unknown[]) {
  if (events.length > MAX_CACHED_EVENTS) {
    sessionLogs.delete(dshSessionID)
    return
  }
  const lastSeq = events.reduce<number>((max, event) => Math.max(max, seqOf(event) ?? 0), 0)
  sessionLogs.set(dshSessionID, { events, lastSeq, at: Date.now() })
}

/** Run a throttled extraction once the minimum interval has passed. */
function scheduleTrailing(input: { control: ControlPlane; dshSessionID: string; directory: string }, delayMs: number) {
  if (trailing.has(input.dshSessionID)) return
  const timer = setTimeout(() => {
    trailing.delete(input.dshSessionID)
    void extractForRuntimeSession(input).catch(() => {})
  }, Math.max(0, delayMs))
  timer.unref?.()
  trailing.set(input.dshSessionID, timer)
}

/** Drop every per-session state of a deleted session (M10-A-3). */
export function releaseMemorySessionState(dshSessionID: string) {
  sessionLogs.delete(dshSessionID)
  lastExtraction.delete(dshSessionID)
  const timer = trailing.get(dshSessionID)
  if (timer) clearTimeout(timer)
  trailing.delete(dshSessionID)
}

/** Drop the state of sessions that have not been extracted for too long. */
export function sweepMemorySessionState(now = Date.now()) {
  const cutoff = now - MEMORY_STATE_IDLE_MS
  const expired = new Set<string>()
  for (const [sessionID, log] of sessionLogs) if (log.at < cutoff) expired.add(sessionID)
  for (const [sessionID, at] of lastExtraction) if (at < cutoff) expired.add(sessionID)
  for (const sessionID of expired) releaseMemorySessionState(sessionID)
  return expired.size
}

async function runExtraction(input: {
  control: ControlPlane
  dshSessionID: string
  directory: string
}): Promise<ExtractionOutcome> {
  if (Flag.OCTO_DISABLE_MEMORY) return { outcome: "disabled" }

  const now = Date.now()
  const last = lastExtraction.get(input.dshSessionID)
  const interval = minIntervalMs()
  if (last !== undefined && now - last < interval) {
    // The log is not read again and no second extraction starts; the notice is
    // replayed when the interval expires so nothing is lost.
    scheduleTrailing(input, interval - (now - last))
    return { parsed: 0, applied: 0, outcome: "throttled" }
  }
  lastExtraction.set(input.dshSessionID, now)

  // The log is read in bounded pages (M8 B-09) and only from the last known
  // position (M10-A-3): one 100k call silently truncated a longer session, and
  // re-reading the whole log on every idle notice made a long session pay for
  // its whole history again and again.
  const events = await readSessionLog(input.control, input.dshSessionID)
  rememberSessionLog(input.dshSessionID, events)
  const messages = toWithParts(events, input.dshSessionID, { directory: input.directory })
  if (messages.length < 2) return { parsed: 0, applied: 0, outcome: "no-messages" }

  return WithInstance.provide({
    directory: input.directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const agents = yield* Agent.Service
          const provider = yield* Provider.Service
          const llm = yield* LLM.Service
          const config = yield* Config.Service
          const cfg = yield* config.get()
          if (MemoryStore.disabled(cfg.memory)) return { parsed: 0, applied: 0, outcome: "disabled" } as ExtractResult

          const shadowSessions = {
            messages: (_input: { sessionID: string }) => Effect.succeed(messages),
          }

          return yield* extract({
            sessionID: input.dshSessionID,
            scopeID: Persist.scopeID(input.directory),
            agent: agents,
            provider,
            llm,
            sessions: shadowSessions as never,
            memoryModel: cfg.memory?.model,
            batchTokens: cfg.memory?.batch_tokens,
            personalEnabled: !MemoryStore.personalDisabled(cfg.memory),
            commitGuard: () => !Flag.OCTO_DISABLE_MEMORY,
            configGuard: () => !Flag.OCTO_DISABLE_MEMORY,
            personalGuard: () => !Flag.OCTO_DISABLE_MEMORY,
          })
        }),
      ),
  })
}

/**
 * Run OctoAgent's memory extraction for a DSH session.
 *
 * The extractor keeps its own guards (`OCTO_DISABLE_MEMORY`, config switch) and
 * cursor semantics; only the message source is replaced by a shadow service
 * backed by the DSH event log. Concurrent calls for one session share a single
 * run (M10-A-3).
 */
export function extractForRuntimeSession(input: {
  control: ControlPlane
  dshSessionID: string
  directory: string
}): Promise<ExtractionOutcome> {
  const running = inflight.get(input.dshSessionID)
  if (running) return running
  const tracked = runExtraction(input).finally(() => {
    if (inflight.get(input.dshSessionID) === tracked) inflight.delete(input.dshSessionID)
  })
  inflight.set(input.dshSessionID, tracked)
  return tracked
}
