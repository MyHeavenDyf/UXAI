import { Hono, type Context } from "hono"
import { describeRoute, resolver, validator } from "hono-openapi"
import { streamSSE } from "hono/streaming"
import { Effect } from "effect"
import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { SyncEvent } from "@/sync"
import { GlobalBus, GLOBAL_REPLAY_SCOPE } from "@/bus/global"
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
import { MemoryConfigReload } from "@/memory/config-reload"
import { errors } from "../error"
import { disposeAllInstancesAndEmitGlobalDisposed } from "../global-lifecycle"
import { getUpdateReadiness } from "@/update/readiness"
import * as EventReplay from "@/server/event-replay"

const log = Log.create({ service: "server" })

async function streamEvents(c: Context, subscribe: (q: AsyncQueue<string | null>) => () => void) {
  const lastEventId = c.req.header("Last-Event-ID")
  return streamSSE(c, async (stream) => {
    const q = new AsyncQueue<string | null>()
    let done = false

    // Send heartbeat every 10s to prevent stalled proxy streams.
    // 心跳不带 `id`：客户端只要看到 `id:` 行就会推进 Last-Event-ID，而心跳不进
    // 回放缓冲，给它发 id 会让下次重连必然降级。
    const heartbeat = setInterval(() => {
      q.push(
        JSON.stringify({
          payload: {
            id: Bus.createID(),
            type: "server.heartbeat",
            properties: {},
          },
        }),
      )
    }, 10_000)

    const stop = () => {
      if (done) return
      done = true
      clearInterval(heartbeat)
      unsub()
      q.push(null)
      log.info("global event disconnected")
    }

    // 先建立实时订阅，再确定回放边界：快照与订阅之间的事件否则两边都收不到。
    const unsub = subscribe(q)

    stream.onAbort(stop)

    try {
      const replay = EventReplay.since(GLOBAL_REPLAY_SCOPE, lastEventId)
      const replayed = new Set(replay.map((entry) => entry.id))
      // server.connected 不带 id：它每次连接都新生成，写入缓冲只会让游标指向
      // 一个无人续传的 id，下次重连 has() 恒为 false。
      // 顺序必须是 connected → replay → live，否则客户端拿不到 resumed 标记。
      await stream.writeSSE({
        data: JSON.stringify({
          payload: {
            id: Bus.createID(),
            type: "server.connected",
            properties: { resumed: EventReplay.has(GLOBAL_REPLAY_SCOPE, lastEventId), replayed: replay.length },
          },
        }),
      })
      // 回放事件已在缓冲中，绝不能再次 record()，否则缓冲出现重复 ID。
      for (const entry of replay) {
        await stream.writeSSE({ data: entry.data, id: entry.id })
      }
      for await (const data of q) {
        if (data === null) return
        const existing = EventReplay.idOf(data)
        // 订阅之后、快照之前产生的事件可能同时落在回放快照里，按 id 去重。
        if (existing && replayed.has(existing)) continue
        const id = EventReplay.idOf(data)
        await stream.writeSSE(id ? { data, id } : { data })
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

        return streamEvents(c, (q) => {
          async function handler(event: any) {
            q.push(JSON.stringify(event))
          }
          GlobalBus.on("event", handler)
          // 重播 pending 权限询问:handler 注册后同步 emit 必达本连接。
          // 冻结/断连期间发布到死连接的 permission.asked 事件客户端永远收不到,
          // 服务端又在无限等待应答(Deferred 无超时),不重播就永久卡死。
          emitPendingAsks()
          // question 同款重播:子代理 question(挂起的 task 子会话)断连丢失同样永久卡死
          emitPendingQuestionAsks()
          return () => GlobalBus.off("event", handler)
        })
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
        const config = MemoryConfigReload.pickSafeRoutingPatch(
          c.req.valid("json"),
          c.req.header(MemoryConfigReload.SAFE_MODEL_ROUTING_PATCH_HEADER),
        )
        const result = await AppRuntime.runPromise(Config.Service.use((cfg) => cfg.updateGlobal(config)))
        // 只改 memory 时运行时读取即可生效,不销毁实例(销毁会中断所有项目进行中的会话)
        if (result.changed && result.requiresInstanceDisposal) {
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
