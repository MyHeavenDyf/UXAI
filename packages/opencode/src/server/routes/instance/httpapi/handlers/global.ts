import { Config } from "@/config/config"
import { GlobalBus } from "@/bus/global"
import * as EventBuffer from "@/server/event-buffer"
import { emitPendingAsks } from "@/permission/pending-registry"
import { emitPendingAsks as emitPendingQuestionAsks } from "@/question/pending-registry"
import { EffectBridge } from "@/effect/bridge"
import { Bus } from "@/bus"
import { Installation } from "@/installation"
import { disposeAllInstancesAndEmitGlobalDisposed } from "@/server/global-lifecycle"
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

const log = Log.create({ service: "server" })

function eventData(frame: EventBuffer.Frame): Sse.Event {
  return {
    _tag: "Event",
    event: "message",
    id: frame.id,
    data: frame.data,
  }
}

function parseBody(body: string) {
  try {
    return JSON.parse(body || "{}") as unknown
  } catch {
    return undefined
  }
}

function eventResponse(lastEventId: string | undefined) {
  log.info("global event connected")
  // R2 同款修复:Stream.callback 晚 offer 不投递。订阅在 handler Effect 内
  // 同步获取(scope 经 scopeTransferToStream 随响应体转移到流,断开时退订),
  // fromQueue 即时送达。保留 M10-D-9「connected → 补发 → 实时」顺序。
  return Effect.gen(function* () {
    const queue = yield* Queue.make<EventBuffer.Frame>()
    // M10-D-9：订阅与游标判定是同步的，补发帧先落进 `pending`，等
    // `server.connected` 入队后再按序冲刷，保证「connected → 补发 → 实时」。
    const pending: EventBuffer.Frame[] = []
    let connected = false
    const subscription = EventBuffer.open(
      (frame) => (connected ? Queue.offerUnsafe(queue, frame) : pending.push(frame)),
      lastEventId,
    )
    Queue.offerUnsafe(queue, {
      data: JSON.stringify({
        payload: {
          id: Bus.createID(),
          type: "server.connected",
          // resumed=true 仅代表「游标之后的事件已全部补发」；降级必须为 false。
          properties: { resumed: subscription.status === "resumed" },
        },
      }),
    })
    connected = true
    for (const frame of pending) Queue.offerUnsafe(queue, frame)
    pending.length = 0
    // 重播 pending 权限询问(与 Hono 后端 global.ts 同语义):断连期间
    // 丢失 permission.asked 的客户端靠重连时的重播恢复,否则服务端无限等待
    emitPendingAsks()
    // question 同款重播(子代理 question 挂起的 task 子会话同样会永久卡死)
    emitPendingQuestionAsks()
    yield* Effect.addFinalizer(() => Effect.sync(() => subscription.unsubscribe()))
    const events = Stream.fromQueue(queue)
    // 心跳不带 `id`：客户端看到 `id:` 行就会推进 Last-Event-ID，而心跳不进回放缓冲。
    const heartbeat = Stream.tick("10 seconds").pipe(
      Stream.drop(1),
      Stream.map(() => ({
        data: JSON.stringify({ payload: { id: Bus.createID(), type: "server.heartbeat", properties: {} } }),
      })),
    )

    return HttpServerResponse.stream(
      events.pipe(
        Stream.merge(heartbeat, { haltStrategy: "left" }),
        Stream.map(eventData),
        Stream.pipeThroughChannel(Sse.encode()),
        Stream.encodeText,
        Stream.ensuring(Effect.sync(() => log.info("global event disconnected"))),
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
      return yield* eventResponse(request.headers["last-event-id"])
    })

    const configGet = Effect.fn("GlobalHttpApi.configGet")(function* () {
      return yield* config.getGlobal()
    })

    const configUpdate = Effect.fn("GlobalHttpApi.configUpdate")(function* (ctx) {
      const result = yield* config.updateGlobal(ctx.payload)
      if (result.changed) bridge.fork(disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true }))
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
