import z from "zod"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { streamSSE } from "hono/streaming"
import * as Log from "@opencode-ai/core/util/log"
import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import { AsyncQueue } from "@/util/queue"
import * as EventReplay from "@/server/event-replay"

const log = Log.create({ service: "server" })

export const EventRoutes = () =>
  new Hono().get(
    "/event",
    describeRoute({
      summary: "Subscribe to events",
      description: "Get events",
      operationId: "event.subscribe",
      responses: {
        200: {
          description: "Event stream",
          content: {
            "text/event-stream": {
              schema: resolver(
                z.union(BusEvent.payloads()).meta({
                  ref: "Event",
                }),
              ),
            },
          },
        },
      },
    }),
    async (c) => {
      log.info("event connected")
      c.header("Cache-Control", "no-cache, no-transform")
      c.header("X-Accel-Buffering", "no")
      c.header("X-Content-Type-Options", "nosniff")
      // Instance 事件必须与 Global 事件分缓冲，否则全局重连会回放出其他 Instance 的事件。
      const directory = c.req.query("directory") ?? c.req.header("x-opencode-directory") ?? "default"
      const scope = `instance:${directory}`
      const lastEventId = c.req.header("Last-Event-ID")
      return streamSSE(c, async (stream) => {
        const q = new AsyncQueue<string | null>()
        let done = false

        // Send heartbeat every 10s to prevent stalled proxy streams.
        const heartbeat = setInterval(() => {
          q.push(
            JSON.stringify({
              id: Bus.createID(),
              type: "server.heartbeat",
              properties: {},
            }),
          )
        }, 10_000)

        const stop = () => {
          if (done) return
          done = true
          clearInterval(heartbeat)
          unsub()
          q.push(null)
          log.info("event disconnected")
        }

        const unsub = Bus.subscribeAll((event) => {
          q.push(JSON.stringify(event))
          if (event.type === Bus.InstanceDisposed.type) {
            stop()
          }
        })

        stream.onAbort(stop)

        try {
          // 先建立实时订阅，再确定回放边界：快照与订阅之间的事件否则两边都收不到。
          const replay = EventReplay.since(scope, lastEventId)
          const replayed = new Set(replay.map((entry) => entry.id))
          // server.connected 不带 id：它每次连接都新生成，写入缓冲只会让游标指向
          // 一个无人续传的 id，下次重连 has() 恒为 false。
          await stream.writeSSE({
            data: JSON.stringify({
              id: Bus.createID(),
              type: "server.connected",
              properties: { connectionId: crypto.randomUUID(), resumed: EventReplay.has(scope, lastEventId) },
            }),
          })
          // 回放事件已在缓冲中，绝不能再次 record()。
          for (const entry of replay) {
            await stream.writeSSE({ data: entry.data, id: entry.id })
          }
          for await (const data of q) {
            if (data === null) return
            const existing = EventReplay.idOf(data)
            // 订阅之后、快照之前产生的事件可能同时落在回放快照里，按 id 去重。
            if (existing && replayed.has(existing)) continue
            const id = EventReplay.record(scope, data)
            await stream.writeSSE(id ? { data, id } : { data })
          }
        } finally {
          stop()
        }
      })
    },
  )
