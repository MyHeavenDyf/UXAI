import { Effect } from "effect"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Bus } from "@/bus"
import { MessageV2 } from "@/session/message-v2"
import * as Log from "@opencode-ai/core/util/log"
import type { AgentRuntime } from "./adapter"
import { toWithParts } from "./memory"
import { RuntimeSessionMap } from "./session-map"

const log = Log.create({ service: "runtime-event-bridge" })

/**
 * Bridge DSH runtime events onto the product event bus (review §3.4).
 *
 * Every committed DSH message is projected with **the same code path the
 * history read model uses**, so the `message.updated` / `message.part.updated`
 * events carry exactly the ids a later `GET /session/:id/message` returns.
 * Only bus events are published — no sync rows are written for sessions that do
 * not exist in the in-tree database.
 */
/**
 * Map the durable stream records of one committed assistant message onto the
 * projected parts, so `message.part.delta` events carry the **same** ids the
 * history read model returns. DSH's wire surface does not expose the message
 * identity before the commit, so deltas are replayed right after the commit
 * (catch-up streaming) instead of being invented with synthetic ids.
 */
function deltaEvents(row: MessageV2.WithParts, stream: readonly unknown[]) {
  const parts = row.parts.filter((part) => part.type === "text" || part.type === "reasoning")
  // The durable stream stores aggregated records: `{ type: 'text-chunks' |
  // 'reasoning-chunks', index, texts: string[] }`, ordered by block index.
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

export function attachRuntimeEventBridge(runtime: AgentRuntime) {
  return runtime.onAnyEvent((event) => {
    if (event.type !== "message.committed" || event.event === undefined) return
    const mapping = RuntimeSessionMap.get(event.sessionId)
    if (!mapping) return

    const raw = event.event as { data?: { stream?: unknown[] } }
    const stream = Array.isArray(raw?.data?.stream) ? raw.data.stream : []
    const rows = toWithParts([event.event], mapping.octoSessionID, { directory: mapping.directory })
    for (const row of rows) {
      const deltas = row.info.role === "assistant" ? deltaEvents(row, stream) : []
      void WithInstance.provide({
        directory: mapping.directory,
        fn: () =>
          AppRuntime.runPromise(
            Effect.gen(function* () {
              const bus = yield* Bus.Service
              const withDeltas = new Set(deltas.map((delta) => delta.partID))
              yield* bus.publish(MessageV2.Event.Updated, { sessionID: row.info.sessionID, info: row.info })
              // P1-01: the app reducer appends deltas to the part text, so the
              // full snapshot must come **after** the deltas. Publish the part
              // shape first (empty text), then the deltas, then the
              // authoritative snapshot.
              for (const part of row.parts) {
                if (!withDeltas.has(part.id)) continue
                yield* bus.publish(MessageV2.Event.PartUpdated, {
                  sessionID: row.info.sessionID,
                  part: { ...part, text: "" } as unknown as MessageV2.Part,
                  time: row.info.time.created,
                })
              }
              for (const delta of deltas) {
                yield* bus.publish(MessageV2.Event.PartDelta, {
                  sessionID: row.info.sessionID,
                  messageID: row.info.id,
                  partID: delta.partID as never,
                  field: "text",
                  delta: delta.delta,
                })
              }
              for (const part of row.parts) {
                yield* bus.publish(MessageV2.Event.PartUpdated, {
                  sessionID: row.info.sessionID,
                  part,
                  time: row.info.time.created,
                })
              }
            }),
          ),
      }).catch((error) => log.warn("runtime event bridge publish failed", { error: String(error) }))
    }
  })
}

export * as RuntimeEventBridge from "./event-bridge"
