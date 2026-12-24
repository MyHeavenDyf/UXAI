import { Config } from "@/config/config"
import { MemoryConfigReload } from "@/memory/config-reload"
import { GlobalBus, GLOBAL_REPLAY_SCOPE, type GlobalEvent as GlobalBusEvent } from "@/bus/global"
import { emitPendingAsks } from "@/permission/pending-registry"
import { emitPendingAsks as emitPendingQuestionAsks } from "@/question/pending-registry"
import { EffectBridge } from "@/effect/bridge"
import { Bus } from "@/bus"
import { Installation } from "@/installation"
import { disposeAllInstancesAndEmitGlobalDisposed } from "@/server/global-lifecycle"
import { SidebarBootstrap } from "@/sidebar/bootstrap"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import * as Log from "@opencode-ai/core/util/log"
import { Effect, Queue, Schema } from "effect"
import * as Stream from "effect/Stream"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import { RootHttpApi } from "../api"
import { GlobalUpgradeInput } from "../groups/global"
import { getUpdateReadiness } from "@/update/readiness"
import * as EventReplay from "@/server/event-replay"

const log = Log.create({ service: "server" })

function liveData(data: unknown): Sse.Event {
  const encoded = JSON.stringify(data)
  return {
    _tag: "Event",
    event: "message",
    // 只读事件自带 id，不再在这里 record()：记录发生在事件产生路径，
    // 否则离线期间的事件进不了缓冲，resumed 判定不成立。
    id: EventReplay.idOf(encoded),
    data: encoded,
  }
}

/** 回放事件已在缓冲中，绝不能再次 record()，否则缓冲出现重复 ID，下次重连会从更早位置回放。 */
function replayData(entry: EventReplay.ReplayEntry): Sse.Event {
  return { _tag: "Event", event: "message", id: entry.id, data: entry.data }
}

/** server.connected 每次连接都新生成，不写缓冲也不下发 id。 */
function connectedData(data: unknown): Sse.Event {
  return { _tag: "Event", event: "message", id: undefined, data: JSON.stringify(data) }
}

function eventIdOf(event: GlobalBusEvent) {
  const id = (event as { payload?: { id?: unknown } }).payload?.id
  return typeof id === "string" ? id : undefined
}

function parseBody(body: string) {
  try {
    return JSON.parse(body || "{}") as unknown
  } catch {
    return undefined
  }
}

function eventResponse(lastEventId?: string) {
  const heartbeat = Stream.tick("10 seconds").pipe(
    Stream.drop(1),
    Stream.map(() => ({ payload: { id: Bus.createID(), type: "server.heartbeat", properties: {} } })),
  )

  return HttpServerResponse.stream(
    Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<GlobalBusEvent>()
        const handler = (event: GlobalBusEvent) => Queue.offerUnsafe(queue, event)
        // 先建立实时订阅，再确定回放边界：快照与订阅之间的事件否则两边都收不到。
        GlobalBus.on("event", handler)
        // 重播 pending 权限询问(与 Hono 后端 global.ts 同语义):断连期间
        // 丢失 permission.asked 的客户端靠重连时的重播恢复,否则服务端无限等待
        emitPendingAsks()
        // question 同款重播(子代理 question 挂起的 task 子会话同样会永久卡死)
        emitPendingQuestionAsks()
        const replay = EventReplay.since(GLOBAL_REPLAY_SCOPE, lastEventId)
        const resumed = EventReplay.has(GLOBAL_REPLAY_SCOPE, lastEventId)
        const replayed = new Set(replay.map((entry) => entry.id))
        log.info("global event connected", { resumed, replayed: replay.length })

        return Stream.make({
          payload: {
            id: Bus.createID(),
            type: "server.connected",
            // resumed=true 表示服务端可增量续传，客户端无需全量 bootstrap。
            properties: { resumed, replayed: replay.length },
          },
        }).pipe(
          // server.connected 不带 id 也不写缓冲：它每次连接都新生成，
          // 写入缓冲只会让客户端游标指向一个无人续传的 id，下次重连 has() 恒为 false。
          Stream.map(connectedData),
          Stream.concat(Stream.fromIterable(replay).pipe(Stream.map(replayData))),
          Stream.concat(
            Stream.fromQueue(queue).pipe(
              // 订阅之后、快照之前产生的事件可能同时落在回放快照里，按 id 去重。
              Stream.filter((event) => {
                const id = eventIdOf(event)
                return id === undefined || !replayed.has(id)
              }),
              Stream.merge(heartbeat, { haltStrategy: "left" }),
              Stream.map(liveData),
            ),
          ),
          Stream.pipeThroughChannel(Sse.encode()),
          Stream.encodeText,
          Stream.ensuring(
            Effect.sync(() => {
              GlobalBus.off("event", handler)
              log.info("global event disconnected")
            }),
          ),
        )
      }),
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
}

export const globalHandlers = HttpApiBuilder.group(RootHttpApi, "global", (handlers) =>
  Effect.gen(function* () {
    const config = yield* Config.Service
    const installation = yield* Installation.Service
    const bridge = yield* EffectBridge.make()

    const health = Effect.fn("GlobalHttpApi.health")(function* () {
      return { healthy: true as const, version: InstallationVersion }
    })

    const event = Effect.fn("GlobalHttpApi.event")(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const lastEventId = request.headers["last-event-id"]
      return eventResponse(typeof lastEventId === "string" ? lastEventId : undefined)
    })

    const configGet = Effect.fn("GlobalHttpApi.configGet")(function* () {
      return yield* config.getGlobal()
    })

    const configUpdate = Effect.fn("GlobalHttpApi.configUpdate")(function* (ctx) {
      const request = yield* HttpServerRequest.HttpServerRequest
      const payload = MemoryConfigReload.pickSafeRoutingPatch(
        ctx.payload as Record<string, unknown>,
        request.headers[MemoryConfigReload.SAFE_MODEL_ROUTING_PATCH_HEADER],
      )
      const result = yield* config.updateGlobal(payload as typeof ctx.payload)
      // 只改 memory 时运行时读取即可生效,不销毁实例(销毁会中断所有项目进行中的会话)
      if (result.changed && result.requiresInstanceDisposal) {
        bridge.fork(disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true }))
      }
      return result.info
    })

    const configProviderReplace = Effect.fn("GlobalHttpApi.configProviderReplace")(function* (ctx) {
      const result = yield* config.replaceGlobalProvider(ctx.params.providerID, ctx.payload)
      if (result.changed) bridge.fork(disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true }))
      return result.info
    })

    const dispose = Effect.fn("GlobalHttpApi.dispose")(function* () {
      yield* disposeAllInstancesAndEmitGlobalDisposed()
      return true
    })

    const upgrade = Effect.fn("GlobalHttpApi.upgrade")(function* (ctx: { payload: typeof GlobalUpgradeInput.Type }) {
      const method = yield* installation.method()
      if (method === "unknown") {
        return {
          status: 400,
          body: { success: false as const, error: "Unknown installation method" },
        }
      }
      const target = ctx.payload.target || (yield* installation.latest(method))
      const result = yield* installation.upgrade(method, target).pipe(
        Effect.as({ status: 200, body: { success: true as const, version: target } }),
        Effect.catch((err) =>
          Effect.succeed({
            status: 500,
            body: {
              success: false as const,
              error: err instanceof Error ? err.message : String(err),
            },
          }),
        ),
      )
      if (!result.body.success) return result
      GlobalBus.emit("event", {
        directory: "global",
        payload: {
          type: Installation.Event.Updated.type,
          properties: { version: target },
        },
      })
      return result
    })

    const upgradeRaw = Effect.fn("GlobalHttpApi.upgradeRaw")(function* (ctx: {
      request: HttpServerRequest.HttpServerRequest
    }) {
      const body = yield* Effect.orDie(ctx.request.text)
      const json = parseBody(body)
      if (json === undefined) {
        return HttpServerResponse.jsonUnsafe({ success: false, error: "Invalid request body" }, { status: 400 })
      }
      const payload = yield* Schema.decodeUnknownEffect(GlobalUpgradeInput)(json).pipe(
        Effect.map((payload) => ({ valid: true as const, payload })),
        Effect.catch(() => Effect.succeed({ valid: false as const })),
      )
      if (!payload.valid) {
        return HttpServerResponse.jsonUnsafe({ success: false, error: "Invalid request body" }, { status: 400 })
      }
      const result = yield* upgrade({ payload: payload.payload })
      return HttpServerResponse.jsonUnsafe(result.body, { status: result.status })
    })

    return handlers
      .handle("sidebarBootstrap", (ctx: { query: { scope?: string } }) => Effect.succeed(SidebarBootstrap.read({ scope: ctx.query.scope })))
      .handle("updateReadiness", () => getUpdateReadiness)
      .handle("health", health)
      .handleRaw("event", event)
      .handle("configGet", configGet)
      .handle("configUpdate", configUpdate)
      .handle("configProviderReplace", configProviderReplace)
      .handle("dispose", dispose)
      .handleRaw("upgrade", upgradeRaw)
  }),
)
