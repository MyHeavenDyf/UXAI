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

type DshEvent = { type?: string; seq?: number; time?: number; data?: Record<string, unknown> }

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function textBlocks(content: unknown, sessionID: string, messageID: string, time: number) {
  if (!Array.isArray(content)) return []
  const parts: MessageV2.Part[] = []
  let index = 0
  for (const raw of content) {
    const block = asRecord(raw)
    if (block.type !== "text" && block.type !== "reasoning") continue
    parts.push({
      id: `prt_${messageID}_${index++}`,
      sessionID,
      messageID,
      type: block.type === "reasoning" ? "reasoning" : "text",
      text: String(block.text ?? ""),
      time: { start: time, end: time },
    } as unknown as MessageV2.Part)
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
  options: { directory?: string; boundary?: number; parentID?: string } = {},
): MessageV2.WithParts[] {
  const out: MessageV2.WithParts[] = []
  const directory = options.directory ?? process.cwd()
  let providerID = "unknown"
  let modelID = "unknown"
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
    result?: { output: string; isError: boolean; time: number }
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
  let lastCreated = 0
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
        agent: "runtime",
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      } as unknown as MessageV2.Info,
      parts: [],
    }
    out.push(row)
    return row
  }

  const stateOf = (tool: PendingTool) => {
    if (!tool.result) return { status: "running", input: tool.input, time: { start: tool.start } }
    if (tool.result.isError) {
      return {
        status: "error",
        input: tool.input,
        error: tool.result.output,
        time: { start: tool.start, end: tool.result.time },
      }
    }
    return {
      status: "completed",
      input: tool.input,
      output: tool.result.output,
      title: tool.name,
      metadata: {},
      time: { start: tool.start, end: tool.result.time },
    }
  }

  const flush = (row: MessageV2.WithParts) => {
    for (const tool of pending.splice(0)) {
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
  }

  for (const raw of events) {
    const event = raw as DshEvent
    const data = asRecord(event.data)
    const time = typeof event.time === "number" ? event.time : Date.now()

    if (event.type === "request/header") {
      const config = asRecord(asRecord(data.header).config)
      if (typeof config.provider === "string") providerID = config.provider
      if (typeof config.model === "string") modelID = config.model
      continue
    }

    if (event.type === "user/message") {
      // DSH injects runtime context, the skill catalog and time snapshots as
      // synthetic user messages (`source.kind` = runtime-context / skill-catalog
      // / time-context). They are model input, not conversation: projecting them
      // made a plain "hi" show several large context bubbles in the transcript.
      const kind = asRecord(data.source).kind
      const injected = new Set(["runtime-context", "skill-catalog", "time-context"])
      if (typeof kind === "string" && injected.has(kind)) continue
      if (pending.length > 0) flush(assistantRow(messageIDOf(undefined, `tools_${event.seq ?? out.length}`), time, {}))
      const id = messageIDOf(data.id, `user_${event.seq ?? out.length}`)
      parentID = id
      out.push({
        info: {
          id,
          sessionID,
          role: "user",
          time: { created: nextCreated(time) },
          agent: "runtime",
          model: { providerID, modelID },
        } as unknown as MessageV2.Info,
        parts: textBlocks(data.content, sessionID, id, time),
      })
      boundary = time
      continue
    }

    if (event.type === "assistant/message") {
      const message = asRecord(data.message)
      const id = messageIDOf(message.id, `assistant_${event.seq ?? out.length}`)
      const row = assistantRow(id, time, asRecord(message.source))
      row.parts = textBlocks(message.content, sessionID, id, time)
      flush(row)
      boundary = time
      continue
    }

    if (event.type === "tool/call") {
      const callId = String(data.callId ?? `call_${event.seq ?? out.length}`)
      const tool: PendingTool = {
        callId,
        name: String(data.name ?? "tool"),
        input: toolInput(data.arguments),
        start: time,
      }
      pending.push(tool)
      tools.set(callId, tool)
      boundary = time
      continue
    }

    if (event.type === "tool/result") {
      const message = asRecord(data.message)
      const tool = tools.get(String(message.toolCallId ?? ""))
      if (!tool) continue
      const result = { output: contentToText(message.content), isError: message.isError === true, time }
      tool.result = result
      boundary = time
      if (tool.part) tool.part.state = stateOf(tool)
    }
  }

  if (pending.length > 0) flush(assistantRow(messageIDOf(undefined, `tools_${out.length}`), Date.now(), {}, boundary || Date.now()))

  return out
}

/**
 * Run OctoAgent's memory extraction for a DSH session.
 *
 * The extractor keeps its own guards (`OCTO_DISABLE_MEMORY`, config switch) and
 * cursor semantics; only the message source is replaced by a shadow service
 * backed by the DSH event log.
 */
export async function extractForRuntimeSession(input: {
  control: ControlPlane
  dshSessionID: string
  directory: string
}): Promise<ExtractResult | { outcome: "disabled" }> {
  if (Flag.OCTO_DISABLE_MEMORY) return { outcome: "disabled" }

  const page = await input.control.events(input.dshSessionID, 0, 100_000)
  const messages = toWithParts(page.events, input.dshSessionID)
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
