import { Bus } from "@/bus"
import * as Log from "@opencode-ai/core/util/log"
import { Effect, Schema } from "effect"
import * as Stream from "effect/Stream"
import { HttpServerResponse } from "effect/unstable/http"
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import * as InstanceState from "@/effect/instance-state"
import { elapsedMs, PerfPrefix, perfDebug, perfInfo } from "@/util/perf"
import * as EventReplay from "@/server/event-replay"

const log = Log.create({ service: "server" })

export const EventPaths = {
  event: "/event",
} as const

export const EventApi = HttpApi.make("event").add(
  HttpApiGroup.make("event")
    .add(
      HttpApiEndpoint.get("subscribe", EventPaths.event, {
        success: Schema.String.pipe(HttpApiSchema.asText({ contentType: "text/event-stream" })),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "event.subscribe",
          summary: "Subscribe to events",
          description: "Get events",
        }),
      ),
    )
    .annotateMerge(OpenApi.annotations({ title: "event", description: "Instance event stream route." })),
)

function eventData(data: unknown): Sse.Event {
  const encoded = JSON.stringify(data)
  return {
    _tag: "Event",
    event: "message",
    // 之前固定 undefined，客户端 Last-Event-ID 永远发不出去。
    id: EventReplay.record(encoded),
    data: encoded,
  }
}

function eventResponse(bus: Bus.Interface) {
  return Effect.gen(function* () {
    const connectionId = crypto.randomUUID()
    const startedAt = performance.now()
    const directory = yield* InstanceState.directory
    perfInfo(PerfPrefix.sseEvent, "connect.start", { connectionId, directory })
    // Subscribe eagerly: the bus subscription is acquired in the request scope
    // at this yield, so any publish from now on is queued for the body-pump
    // fiber to drain — closing the race where Stream.concat(server.connected,
    // lazy-subscribe) used to drop publishes in the prefix-consume window.
    const subscribed = yield* bus.subscribeAll()
    perfInfo(PerfPrefix.sseEvent, "subscribe.complete", {
      connectionId,
      directory,
      durationMs: elapsedMs(startedAt),
    })
    let eventSeq = 0
    const events = subscribed.pipe(
      Stream.tap((event) =>
        Effect.sync(() => {
          const seq = ++eventSeq
          if (seq === 1) {
            perfInfo(PerfPrefix.sseEvent, "connect.first_event", {
              connectionId,
              directory,
              firstEventMs: elapsedMs(startedAt),
              eventType: event.type,
            })
          }
          if (seq % 100 === 0) {
            perfDebug(PerfPrefix.sseDispatch, "dispatch.progress", {
              connectionId,
              eventSeq: seq,
              eventType: event.type,
              lifetimeMs: elapsedMs(startedAt),
            })
          }
        }),
      ),
      Stream.takeUntil((event) => event.type === Bus.InstanceDisposed.type),
    )
    const heartbeat = Stream.tick("10 seconds").pipe(
      Stream.drop(1),
      Stream.map(() => ({ id: Bus.createID(), type: "server.heartbeat", properties: {} })),
    )

    log.info("event connected")
    perfInfo(PerfPrefix.sseEvent, "connect.open", { connectionId, directory, durationMs: elapsedMs(startedAt) })
    return HttpServerResponse.stream(
      Stream.make({ id: Bus.createID(), type: "server.connected", properties: { connectionId } }).pipe(
        Stream.concat(events.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }))),
        Stream.map(eventData),
        Stream.pipeThroughChannel(Sse.encode()),
        Stream.encodeText,
        Stream.ensuring(
          Effect.sync(() => {
            log.info("event disconnected")
            perfInfo(PerfPrefix.sseEvent, "connect.close", {
              connectionId,
              directory,
              lifetimeMs: elapsedMs(startedAt),
              eventCount: eventSeq,
            })
          }),
        ),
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
  })
}

export const eventHandlers = HttpApiBuilder.group(EventApi, "event", (handlers) =>
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    return handlers.handleRaw(
      "subscribe",
      Effect.fn("EventHttpApi.subscribe")(function* () {
        return yield* eventResponse(bus)
      }),
    )
  }),
)
