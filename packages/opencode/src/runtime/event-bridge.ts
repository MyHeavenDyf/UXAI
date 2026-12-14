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
export function attachRuntimeEventBridge(runtime: AgentRuntime) {
  return runtime.onAnyEvent((event) => {
    if (event.type !== "message.committed" || event.event === undefined) return
    const mapping = RuntimeSessionMap.get(event.sessionId)
    if (!mapping) return

    const rows = toWithParts([event.event], mapping.octoSessionID, { directory: mapping.directory })
    for (const row of rows) {
      void WithInstance.provide({
        directory: mapping.directory,
        fn: () =>
          AppRuntime.runPromise(
            Effect.gen(function* () {
              const bus = yield* Bus.Service
              yield* bus.publish(MessageV2.Event.Updated, { sessionID: row.info.sessionID, info: row.info })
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
