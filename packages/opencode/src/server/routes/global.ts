import { Hono, type Context } from "hono"
import { describeRoute, resolver, validator } from "hono-openapi"
import { streamSSE } from "hono/streaming"
import { Effect } from "effect"
import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { SyncEvent } from "@/sync"
import { GlobalBus } from "@/bus/global"
import { emitPendingAsks } from "@/permission/pending-registry"
import { emitPendingAsks as emitPendingQuestionAsks } from "@/question/pending-registry"
import { Bus } from "@/bus"
import { AppRuntime } from "@/effect/app-runtime"
import { AsyncQueue } from "@/util/queue"
import { Installation } from "@/installation"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import * as Log from "@opencode-ai/core/util/log"
import { lazy } from "../../util/lazy"
import { Config } from "@/config/config"
import { ConfigProvider } from "@/config/provider"
import { errors } from "../error"
import * as EventBuffer from "@/server/event-buffer"
import { disposeAllInstancesAndEmitGlobalDisposed } from "../global-lifecycle"
import { getUpdateReadiness } from "@/update/readiness"

const log = Log.create({ service: "server" })

async function streamEvents(c: Context) {
  return streamSSE(c, async (stream) => {
    const q = new AsyncQueue<EventBuffer.Frame | null>()
    let done = false
    let unsubscribe = () => {}

    // Send heartbeat every 10s to prevent stalled proxy streams.
    // 心跳不带 `id`：客户端只要看到 `id:` 行就会推进 Last-Event-ID，而心跳不进
    // 回放缓冲，给它发 id 会让下次重连必然降级。
    const heartbeat = setInterval(() => {
      q.push({
        data: JSON.stringify({
          payload: {
            id: Bus.createID(),
            type: "server.heartbeat",
            properties: {},
          },
        }),
      })
    }, 10_000)

    // M10-D-9：订阅与游标判定是同步的，补发帧先落进 `pending`，等
    // `server.connected` 入队后再按序冲刷，保证「connected → 补发 → 实时」，
    // 补发与实时流之间既不重复也不乱序。
    const pending: EventBuffer.Frame[] = []
    let connected = false
    const subscription = EventBuffer.open(
      (frame) => (connected ? q.push(frame) : pending.push(frame)),
      c.req.header("Last-Event-ID"),
    )
    q.push({
      data: JSON.stringify({
        payload: {
          id: Bus.createID(),
          type: "server.connected",
          // resumed=true 仅代表「游标之后的事件已全部补发」；降级时必须为 false，
          // 客户端据此走全量重同步，绝不能静默丢事件。
          properties: { resumed: subscription.status === "resumed" },
        },
      }),
    })
    connected = true
    for (const frame of pending) q.push(frame)
    pending.length = 0
    unsubscribe = subscription.unsubscribe

    // 重播 pending 权限询问:订阅注册后同步 emit 必达本连接。
    // 冻结/断连期间发布到死连接的 permission.asked 事件客户端永远收不到,
    // 服务端又在无限等待应答(Deferred 无超时),不重播就永久卡死。
    emitPendingAsks()
    // question 同款重播:子代理 question(挂起的 task 子会话)断连丢失同样永久卡死
    emitPendingQuestionAsks()

    const stop = () => {
      if (done) return
      done = true
      clearInterval(heartbeat)
      unsubscribe()
      q.push(null)
      log.info("global event disconnected")
    }

    stream.onAbort(stop)

    try {
      for await (const frame of q) {
        if (frame === null) return
        await stream.writeSSE(frame.id ? { data: frame.data, id: frame.id } : { data: frame.data })
      }
    } finally {
      stop()
    }
  })
}

export const GlobalRoutes = lazy(() =>
  new Hono()
    .get(
      "/update-readiness",
      describeRoute({
        summary: "Get update readiness",
        description: "Report whether the installation can update right now.",
        operationId: "global.updateReadiness",
        responses: {
          200: {
            description: "Update readiness",
            content: {
              "application/json": {
                schema: resolver(z.object({ ready: z.boolean(), reason: z.string().optional() })),
              },
            },
          },
        },
      }),
      async (c) => c.json(await AppRuntime.runPromise(getUpdateReadiness)),
    )
    .get(
      "/health",
      describeRoute({
        summary: "Get health",
        description: "Get health information about the OpenCode server.",
        operationId: "global.health",
        responses: {
          200: {
            description: "Health information",
            content: {
              "application/json": {
                schema: resolver(z.object({ healthy: z.literal(true), version: z.string() })),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json({ healthy: true, version: InstallationVersion })
      },
    )
    .get(
      "/event",
      describeRoute({
        summary: "Get global events",
        description: "Subscribe to global events from the OpenCode system using server-sent events.",
        operationId: "global.event",
        responses: {
          200: {
            description: "Event stream",
            content: {
              "text/event-stream": {
                schema: resolver(
                  z
                    .object({
                      directory: z.string(),
                      project: z.string().optional(),
                      workspace: z.string().optional(),
                      payload: z.union([...BusEvent.payloads(), ...SyncEvent.payloads()]),
                    })
                    .meta({
                      ref: "GlobalEvent",
                    }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        log.info("global event connected")
        c.header("Cache-Control", "no-cache, no-transform")
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")

        return streamEvents(c)
      },
    )
    .get(
      "/config",
      describeRoute({
        summary: "Get global configuration",
        description: "Retrieve the current global OpenCode configuration settings and preferences.",
        operationId: "global.config.get",
        responses: {
          200: {
            description: "Get global config info",
            content: {
              "application/json": {
                schema: resolver(Config.Info.zod),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(await AppRuntime.runPromise(Config.Service.use((cfg) => cfg.getGlobal())))
      },
    )
    .patch(
      "/config",
      describeRoute({
        summary: "Update global configuration",
        description: "Update global OpenCode configuration settings and preferences.",
        operationId: "global.config.update",
        responses: {
          200: {
            description: "Successfully updated global config",
            content: {
              "application/json": {
                schema: resolver(Config.Info.zod),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", Config.Info.zod),
      async (c) => {
        const config = c.req.valid("json")
        const result = await AppRuntime.runPromise(Config.Service.use((cfg) => cfg.updateGlobal(config)))
        if (result.changed) {
          void AppRuntime.runPromise(disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true })).catch(
            () => undefined,
          )
        }
        return c.json(result.info)
      },
    )
    .put(
      "/config/provider/:providerID",
      describeRoute({
        summary: "Replace global provider configuration",
        description: "Replace one provider configuration without changing other global settings or providers.",
        operationId: "global.config.replaceProvider",
        responses: {
          200: {
            description: "Successfully replaced global provider config",
            content: {
              "application/json": {
                schema: resolver(Config.Info.zod),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("param", z.object({ providerID: z.string() })),
      validator("json", ConfigProvider.Info.zod),
      async (c) => {
        const result = await AppRuntime.runPromise(
          Config.Service.use((cfg) => cfg.replaceGlobalProvider(c.req.valid("param").providerID, c.req.valid("json"))),
        )
        if (result.changed) {
          void AppRuntime.runPromise(disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true })).catch(
            () => undefined,
          )
        }
        return c.json(result.info)
      },
    )
    .post(
      "/dispose",
      describeRoute({
        summary: "Dispose instance",
        description: "Clean up and dispose all OpenCode instances, releasing all resources.",
        operationId: "global.dispose",
        responses: {
          200: {
            description: "Global disposed",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
        },
      }),
      async (c) => {
        await AppRuntime.runPromise(disposeAllInstancesAndEmitGlobalDisposed())
        return c.json(true)
      },
    )
    .post(
      "/upgrade",
      describeRoute({
        summary: "Upgrade opencode",
        description: "Upgrade opencode to the specified version or latest if not specified.",
        operationId: "global.upgrade",
        responses: {
          200: {
            description: "Upgrade result",
            content: {
              "application/json": {
                schema: resolver(
                  z.union([
                    z.object({
                      success: z.literal(true),
                      version: z.string(),
                    }),
                    z.object({
                      success: z.literal(false),
                      error: z.string(),
                    }),
                  ]),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          target: z.string().optional(),
        }),
      ),
      async (c) => {
        const result = await AppRuntime.runPromise(
          Installation.Service.use((svc) =>
            Effect.gen(function* () {
              const method = yield* svc.method()
              if (method === "unknown") {
                return { success: false as const, status: 400 as const, error: "Unknown installation method" }
              }

              const target = c.req.valid("json").target || (yield* svc.latest(method))
              const result = yield* Effect.catch(
                svc.upgrade(method, target).pipe(Effect.as({ success: true as const, version: target })),
                (err) =>
                  Effect.succeed({
                    success: false as const,
                    status: 500 as const,
                    error: err instanceof Error ? err.message : String(err),
                  }),
              )
              if (!result.success) return result
              return { ...result, status: 200 as const }
            }),
          ),
        )
        if (!result.success) {
          return c.json({ success: false, error: result.error }, result.status)
        }
        const target = result.version
        GlobalBus.emit("event", {
          directory: "global",
          payload: {
            type: Installation.Event.Updated.type,
            properties: { version: target },
          },
        })
        return c.json({ success: true, version: target })
      },
    ),
)
