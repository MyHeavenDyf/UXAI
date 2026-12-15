import { Bus } from "@/bus"
import * as Log from "@opencode-ai/core/util/log"
import { Effect, Schema } from "effect"
import * as Stream from "effect/Stream"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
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

function liveData(scope: string, data: unknown): Sse.Event {
  const encoded = JSON.stringify(data)
  return {
    _tag: "Event",
    event: "message",
    // 之前固定 undefined，客户端 Last-Event-ID 永远发不出去。
    id: EventReplay.record(scope, encoded),
    data: encoded,
  }
}

/** 回放事件已在缓冲中，绝不能再次 record()，否则缓冲出现重复 ID。 */
function replayData(entry: EventReplay.ReplayEntry): Sse.Event {
  return { _tag: "Event", event: "message", id: entry.id, data: entry.data }
}

/** server.connected 每次连接都新生成，不写缓冲也不下发 id。 */
function connectedData(data: unknown): Sse.Event {
  return { _tag: "Event", event: "message", id: undefined, data: JSON.stringify(data) }
}

function eventResponse(bus: Bus.Interface, lastEventId?: string) {
  return Effect.gen(function* () {
    const connectionId = crypto.randomUUID()
    const startedAt = performance.now()
    const directory = yield* InstanceState.directory
    // Instance 事件必须与 Global 事件分缓冲，否则全局重连会回放出其他 Instance 的事件。
    const scope = `instance:${directory}`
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
    // 订阅已建立，此时确定回放边界。
    const replay = EventReplay.since(scope, lastEventId)
    const replayed = new Set(replay.map((entry) => entry.id))
    const resumed = EventReplay.has(scope, lastEventId)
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
      // 订阅之后、快照之前产生的事件可能同时落在回放快照里，按 id 去重。
      Stream.filter((event) => !replayed.has(event.id)),
      Stream.takeUntil((event) => event.type === Bus.InstanceDisposed.type),
    )
    const heartbeat = Stream.tick("10 seconds").pipe(
      Stream.drop(1),
      Stream.map(() => ({ id: Bus.createID(), type: "server.heartbeat", properties: {} })),
    )

    log.info("event connected")
    perfInfo(PerfPrefix.sseEvent, "connect.open", { connectionId, directory, durationMs: elapsedMs(startedAt) })
    return HttpServerResponse.stream(
      Stream.make({
        id: Bus.createID(),
        type: "server.connected",
        // server.connected 不带 id：它每次连接都新生成，写入缓冲只会让游标指向
        // 一个无人续传的 id，下次重连 has() 恒为 false。
        properties: { connectionId, resumed, replayed: replay.length },
      }).pipe(
        // 顺序必须是 connected → replay → live，客户端依赖 connected 上的 resumed。
        Stream.map(connectedData),
        Stream.concat(Stream.fromIterable(replay).pipe(Stream.map(replayData))),
        Stream.concat(
          events.pipe(
            Stream.merge(heartbeat, { haltStrategy: "left" }),
            Stream.map((data) => liveData(scope, data)),
          ),
        ),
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
        const request = yield* HttpServerRequest.HttpServerRequest
        const lastEventId = request.headers["last-event-id"]
        return yield* eventResponse(bus, typeof lastEventId === "string" ? lastEventId : undefined)
      }),
    )
  }),
)
