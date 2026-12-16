import { Effect } from "effect"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Bus } from "@/bus"
import { MessageV2 } from "@/session/message-v2"
import * as Log from "@opencode-ai/core/util/log"
import type { AgentRuntime } from "./adapter"
import { toWithParts } from "./memory"
import { RuntimeSessionMap } from "./session-map"
import { Evidence } from "./evidence"
import { TaskPlan } from "./task-plan"

const log = Log.create({ service: "runtime-event-bridge" })

type Publishable = ReadonlyArray<readonly [unknown, unknown]>

function publish(directory: string, events: Publishable) {
  if (events.length === 0) return
  void WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const bus = yield* Bus.Service
          for (const [definition, payload] of events) yield* bus.publish(definition as never, payload as never)
        }),
      ),
  }).catch((error) => log.warn("runtime event bridge publish failed", { error: String(error) }))
}

/** Assistant info for a provisional streaming row (same shape as the history projection). */
function assistantInfo(
  runtime: AgentRuntime,
  sessionID: string,
  messageID: string,
  directory: string,
  time: number,
  parentID?: string,
  created = time,
) {
  const [row] = toWithParts(
    [
      {
        type: "assistant/message",
        seq: 0,
        time,
        data: {
          message: {
            id: messageID,
            source: { kind: "model", provider: runtime.provider, model: runtime.model },
            content: [],
          },
        },
      },
    ],
    sessionID,
    { directory },
  )
  // The product builds the transcript as a parent/child tree. A provisional
  // assistant row without its real user parent is dropped as an orphan, so
  // bind it to the latest committed user message.
  if (parentID) (row!.info as { parentID?: string }).parentID = parentID
  ;(row!.info as { time?: { created: number; completed: number } }).time = { created, completed: time }
  return row!.info
}

function emptyPart(sessionID: string, messageID: string, index: number, type: "text" | "reasoning", time: number) {
  return {
    id: `prt_${messageID}_${index}`,
    sessionID,
    messageID,
    type,
    text: "",
    time: { start: time, end: time },
  } as unknown as MessageV2.Part
}

type StreamState = {
  messageID: string
  attemptID: string
  parts: Map<string, { id: string }>
  deltas: number
}

/**
 * Bridge DSH runtime events onto the product event bus (review §3.4).
 *
 * History reads and live events share one projection: every committed message is
 * materialized with `toWithParts`, so the ids in `message.updated` /
 * `message.part.updated` are exactly the ids a later history request returns.
 *
 * Live streaming: DSH publishes `agent/assistant-stream` chunks in-process
 * (R-42) before the message is committed, but the durable message id is only
 * known at commit. The bridge streams into a provisional message id and removes
 * it when the committed row arrives; the committed row then carries the
 * authoritative ids. If no live chunk arrived (older runtime / control stream
 * unavailable) the durable `stream` records are replayed as catch-up deltas
 * instead, preserving the previous behaviour.
 */
export function attachRuntimeEventBridge(runtime: AgentRuntime) {
  const streams = new Map<string, StreamState>()
  /**
   * Sessions whose committed message has already been published while the
   * control-plane stream may still deliver its frames (the SDK notification can
   * beat the loopback SSE). Drop those late chunks; a new turn clears the mark.
   */
  const committed = new Set<string>()
  const toolCalls = new Map<string, { name: string; input: string }>()
  const lastUser = new Map<string, string>()
  /**
   * DSH-shaped tool events of the current step, per session. They are folded
   * into the assistant row at commit time so the live row carries the same
   * tool parts as the history projection (ninth review P1-16).
   */
  const turnToolEvents = new Map<string, Array<{ type: string; time: number; data: Record<string, unknown> }>>()
  /** DSH event time of the latest committed user message (turn start for the UI). */
  const lastUserTime = new Map<string, number>()

  const removeProvisional = (directory: string, sessionID: string, messageID: string) =>
    publish(directory, [[MessageV2.Event.Removed, { sessionID, messageID }]])

  return runtime.onAnyEvent((event) => {
    if (event.type === "turn.started") {
      committed.delete(event.sessionId)
      turnToolEvents.delete(event.sessionId)
      return
    }
    if (event.type === "part.delta") {
      const mapping = RuntimeSessionMap.get(event.sessionId)
      if (!mapping) return
      // A commit without prior live chunks means the stream lost the race; the
      // authoritative message is already on the bus, so late chunks are noise.
      if (committed.has(event.sessionId) && !streams.has(event.sessionId)) return
      const chunk = (event as { chunk?: { type?: string; index?: number; text?: string } }).chunk
      if (!chunk || (chunk.type !== "text-delta" && chunk.type !== "reasoning-delta")) return
      const type = chunk.type === "text-delta" ? "text" : "reasoning"
      const index = Number(chunk.index ?? 0)
      const attemptID = String((event as { attemptId?: string }).attemptId ?? "")
      const time = Date.now()

      let state = streams.get(event.sessionId)
      if (!state || state.attemptID !== attemptID) {
        if (state) {
          removeProvisional(mapping.directory, mapping.octoSessionID, state.messageID)
          streams.delete(event.sessionId)
        }
        const messageID = `msg_stream_${attemptID || `${event.sessionId}_${time}`}`
        state = { messageID, attemptID, parts: new Map(), deltas: 0 }
        // Keyed by the DSH session id, like every read below: the product id
        // differs from it for forked and DSH-native sessions (ninth review P0-04).
        streams.set(event.sessionId, state)
        publish(mapping.directory, [
          [
            MessageV2.Event.Updated,
            {
              sessionID: mapping.octoSessionID,
              info: assistantInfo(
                runtime,
                mapping.octoSessionID,
                messageID,
                mapping.directory,
                time,
                lastUser.get(event.sessionId),
                // Strictly after the user row, like the committed projection.
                (lastUserTime.get(event.sessionId) ?? time) + 1,
              ),
            },
          ],
        ])
      }

      const key = `${type}:${index}`
      if (!state.parts.has(key)) {
        state.parts.set(key, { id: `prt_${state.messageID}_${index}` })
        publish(mapping.directory, [
          [
            MessageV2.Event.PartUpdated,
            {
              sessionID: mapping.octoSessionID,
              part: emptyPart(mapping.octoSessionID, state.messageID, index, type, time),
              time,
            },
          ],
        ])
      }
      const delta = String(chunk.text ?? "")
      if (delta.length === 0) return
      state.deltas += 1
      publish(mapping.directory, [
        [
          MessageV2.Event.PartDelta,
          {
            sessionID: mapping.octoSessionID,
            messageID: state.messageID,
            partID: state.parts.get(key)!.id,
            field: "text",
            delta,
          },
        ],
      ])
      return
    }

    if (event.type === "attempt.end") {
      const state = streams.get(event.sessionId)
      if (!state) return
      // A failed attempt may end without a committed message; do not leave a
      // ghost streaming row behind if the commit never arrives.
      const timer = setTimeout(() => {
        const current = streams.get(event.sessionId)
        if (current !== state) return
        const mapping = RuntimeSessionMap.get(event.sessionId)
        if (mapping) removeProvisional(mapping.directory, mapping.octoSessionID, state.messageID)
        streams.delete(event.sessionId)
      }, 5_000)
      timer.unref?.()
      return
    }

    if (event.type === "tool.called") {
      toolCalls.set(event.callId, { name: event.name, input: event.arguments })
      const list = turnToolEvents.get(event.sessionId) ?? []
      list.push({
        type: "tool/call",
        time: Date.now(),
        data: { callId: event.callId, name: event.name, arguments: event.arguments },
      })
      turnToolEvents.set(event.sessionId, list)
      return
    }
    if (event.type === "tool.result") {
      const list = turnToolEvents.get(event.sessionId) ?? []
      const resultMessage = (event as { message?: unknown }).message
      const record = (resultMessage ?? {}) as Record<string, unknown>
      list.push({
        type: "tool/result",
        time: Date.now(),
        // The memory projection keys tool results by `message.toolCallId`.
        data: { message: { toolCallId: event.callId, ...record } },
      })
      turnToolEvents.set(event.sessionId, list)
      const mapping = RuntimeSessionMap.get(event.sessionId)
      const claim = mapping ? TaskPlan.activeClaim(mapping.octoSessionID) : undefined
      const call = toolCalls.get(event.callId)
      // Release the cached arguments whether or not this session tracks evidence.
      toolCalls.delete(event.callId)
      if (!mapping || !claim) return
      const message = (event as {
        message?: { content?: unknown; isError?: boolean; metadata?: Record<string, unknown> }
      }).message ?? {}
      const parsed = (() => {
        try {
          return JSON.parse(call?.input ?? "{}") as Record<string, unknown>
        } catch {
          return {}
        }
      })()
      const command = typeof parsed.command === "string" ? parsed.command : typeof parsed.cmd === "string" ? parsed.cmd : undefined
      const exitCode =
        typeof message.metadata?.exitCode === "number" ? (message.metadata.exitCode as number) : message.isError === true ? 1 : 0
      const output = Array.isArray(message.content)
        ? message.content
            .map((part) => (typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
            .join("\n")
        : String(message.content ?? "")
      Evidence.record({
        planId: claim.planId,
        stepId: claim.stepId,
        sessionID: mapping.octoSessionID,
        fence: claim.fence,
        tool: call?.name ?? "tool",
        ...(command === undefined ? {} : { command }),
        exitCode,
        output,
      })
      return
    }

    if (event.type !== "message.committed" || event.event === undefined) return
    const mapping = RuntimeSessionMap.get(event.sessionId)
    if (!mapping) return
    // Only the assistant settlement suppresses late chunks. System/user message
    // commits happen before the assistant stream and must not mute it.
    if ((event.event as { type?: string }).type === "assistant/message") committed.add(event.sessionId)
    const state = streams.get(event.sessionId)
    const live = (state?.deltas ?? 0) > 0
    if (state) streams.delete(event.sessionId)

    const innerType = (event.event as { type?: string }).type
    if (innerType === "user/message") {
      const data = (event.event as { data?: { id?: string; message?: { id?: string } } }).data
      const id = data?.id ?? data?.message?.id
      if (typeof id === "string" && id.length > 0) lastUser.set(event.sessionId, id.startsWith("msg") ? id : `msg_${id}`)
      const time = (event.event as { time?: number }).time
      if (typeof time === "number") lastUserTime.set(event.sessionId, time)
    }
    const raw = event.event as { data?: { stream?: unknown[] }; time?: number }
    const stream = Array.isArray(raw?.data?.stream) ? raw.data.stream : []
    // A live commit carries only the assistant message; seed the projection with
    // the user message time so the turn duration is not "0 秒", the real user
    // parent id, and the tool events of this step so the live row matches the
    // history projection (ninth review P1-16).
    const toolEvents = innerType === "assistant/message" ? (turnToolEvents.get(event.sessionId) ?? []) : []
    const rows = toWithParts([...toolEvents, event.event], mapping.octoSessionID, {
      directory: mapping.directory,
      boundary: lastUserTime.get(event.sessionId),
      parentID: lastUser.get(event.sessionId),
    })
    // The step's tool events are now part of the committed row.
    if (toolEvents.length > 0) turnToolEvents.delete(event.sessionId)
    for (const row of rows) {
      const deltas = row.info.role === "assistant" && !live ? deltaEvents(row, stream) : []
      // Remove the provisional streaming row in the same publish batch, before
      // the authoritative message, so the UI never shows both at once.
      const events: Array<readonly [unknown, unknown]> = state
        ? [[MessageV2.Event.Removed, { sessionID: mapping.octoSessionID, messageID: state.messageID }]]
        : []
      events.push([MessageV2.Event.Updated, { sessionID: row.info.sessionID, info: row.info }])
      const withDeltas = new Set(deltas.map((delta) => delta.partID))
      // The app reducer appends deltas to the part text, so the empty snapshot
      // must come first, then the deltas, then the authoritative full snapshot.
      for (const part of row.parts) {
        if (!withDeltas.has(part.id)) continue
        events.push([
          MessageV2.Event.PartUpdated,
          { sessionID: row.info.sessionID, part: { ...part, text: "" }, time: row.info.time.created },
        ])
      }
      for (const delta of deltas) {
        events.push([
          MessageV2.Event.PartDelta,
          {
            sessionID: row.info.sessionID,
            messageID: row.info.id,
            partID: delta.partID,
            field: "text",
            delta: delta.delta,
          },
        ])
      }
      for (const part of row.parts) {
        events.push([MessageV2.Event.PartUpdated, { sessionID: row.info.sessionID, part, time: row.info.time.created }])
      }
      publish(mapping.directory, events)
    }
  })
}

/**
 * Map the durable stream records of one committed assistant message onto the
 * projected parts, so catch-up deltas carry the ids the history model returns.
 */
function deltaEvents(row: MessageV2.WithParts, stream: readonly unknown[]) {
  const parts = row.parts.filter((part) => part.type === "text" || part.type === "reasoning")
  const records = stream
    .map((record) => record as { type?: string; index?: number; texts?: readonly string[] })
    .filter((record) => record.type === "text-chunks" || record.type === "reasoning-chunks")
    .sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0))

  const deltas: Array<{ partID: string; delta: string }> = []
  records.forEach((record, position) => {
    const part = parts[position]
    if (!part) return
    for (const text of record.texts ?? []) deltas.push({ partID: part.id, delta: String(text) })
  })
  return deltas
}

export * as RuntimeEventBridge from "./event-bridge"
