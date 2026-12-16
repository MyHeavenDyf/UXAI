import { Effect } from "effect"
import * as Stream from "effect/Stream"
import * as Queue from "effect/Queue"
import { HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import * as InstanceState from "@/effect/instance-state"
import { buildMessageViews, readTokenUsage } from "@/runtime/read-model"
import { getRuntime, runtimeEnabled, runtimeStatus } from "@/runtime/service"
import { InstanceHttpApi } from "../api"

const sseEvent = (event: string, data: unknown): Sse.Event => ({
  _tag: "Event",
  event,
  id: undefined,
  data: typeof data === "string" ? data : JSON.stringify(data),
})

export const runtimeHandlers = HttpApiBuilder.group(InstanceHttpApi, "runtime", (handlers) =>
  Effect.gen(function* () {
    // The runtime belongs to the routed workspace, not to the server's cwd
    // (ninth review P0-02).
    const runtimeFor = (route?: { provider: string; model: string }) =>
      Effect.flatMap(InstanceState.context, (context) => Effect.promise(() => getRuntime(context.directory, route)))
    return handlers
      .handle("status", () => Effect.succeed(runtimeStatus()))
      .handle("sessions", () =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return { items: [] }
          const runtime = yield* runtimeFor()
          const list = yield* Effect.promise(() => runtime.list())
          return { items: [...list.items] as Array<Record<string, unknown>> }
        }),
      )
      .handle("messages", (ctx) =>
        Effect.gen(function* () {
          const runtime = yield* runtimeFor()
          const page = yield* Effect.promise(() => runtime.control.events(ctx.params.sessionID, 0, 1000))
          return { messages: [...buildMessageViews(page.events)] as unknown as Array<Record<string, unknown>> }
        }),
      )
      .handle("usage", (ctx) =>
        Effect.gen(function* () {
          const runtime = yield* runtimeFor()
          const usage = yield* Effect.promise(() => readTokenUsage(runtime.control, ctx.params.sessionID))
          return { usage: usage ?? null }
        }),
      )
      .handle("prompt", (ctx) =>
        Effect.gen(function* () {
          const runtime = yield* runtimeFor()
          return yield* Effect.promise(() => runtime.submit(ctx.params.sessionID, [...ctx.payload.parts]))
        }),
      )
      .handle("cancel", (ctx) =>
        Effect.gen(function* () {
          const runtime = yield* runtimeFor()
          return yield* Effect.promise(() => runtime.cancel(ctx.params.sessionID))
        }),
      )
      .handleRaw(
        "events",
        Effect.fn("RuntimeHttpApi.events")(function* (ctx: { params: { sessionID: string } }) {
          const runtime = yield* runtimeFor()
          const sessionID = ctx.params.sessionID
          const events = Stream.callback<{ type: string }>((queue) => {
            const unsubscribe = runtime.subscribe(sessionID, (event) => {
              Queue.offerUnsafe(queue, event)
            })
            return Effect.sync(() => unsubscribe())
          })
          const heartbeat = Stream.tick("15 seconds").pipe(
            Stream.drop(1),
            Stream.map(() => ({ type: "ping" })),
          )
          return HttpServerResponse.stream(
            Stream.make({ type: "runtime.connected" }).pipe(
              Stream.concat(events.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }))),
              Stream.map((event) => sseEvent(event.type, event)),
              Stream.pipeThroughChannel(Sse.encode()),
              Stream.encodeText,
            ),
            {
              contentType: "text/event-stream",
              headers: {
                "Cache-Control": "no-cache, no-transform",
                "X-Accel-Buffering": "no",
                "X-Content-Type-Options": "nosniff",
              },
            },
          )
        }),
      )
  }),
)
