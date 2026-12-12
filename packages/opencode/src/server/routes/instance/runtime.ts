import { Hono } from "hono"
import { streamSSE } from "hono/streaming"
import z from "zod"
import { describeRoute, resolver, validator } from "hono-openapi"
import { SessionID } from "@/session/schema"
import { getRuntime, runtimeEnabled, runtimeStatus } from "@/runtime/service"
import { buildMessageViews, readTokenUsage } from "@/runtime/read-model"

/**
 * Experimental product-layer surface for the DeepSeek Harness runtime (phase 8).
 *
 * These routes are additive: the existing session/message contract is
 * untouched, so enabling `OPENCODE_RUNTIME=dsh` cannot regress the in-tree
 * runtime. They expose the Runtime Adapter through HTTP + SSE so the product
 * can drive DSH sessions while the switch is experimental.
 */
export const RuntimeRoutes = () =>
  new Hono()
    .get(
      "/status",
      describeRoute({
        summary: "Runtime switch status",
        operationId: "runtime.status",
        responses: { 200: { description: "Runtime status", content: { "application/json": { schema: resolver(z.object({ enabled: z.boolean(), started: z.boolean() }).passthrough()) } } } },
      }),
      (c) => c.json(runtimeStatus()),
    )
    .get(
      "/sessions",
      describeRoute({
        summary: "DSH sessions",
        operationId: "runtime.sessions",
        responses: { 200: { description: "Sessions", content: { "application/json": { schema: resolver(z.object({ items: z.array(z.record(z.string(), z.unknown())) })) } } } },
      }),
      async (c) => {
      if (!runtimeEnabled()) return c.json({ items: [] })
      const runtime = await getRuntime()
      const list = await runtime.list()
      return c.json(list)
    },
    )
    .get(
      "/session/:sessionID/messages",
      describeRoute({
        summary: "DSH message views",
        operationId: "runtime.messages",
        responses: { 200: { description: "Messages", content: { "application/json": { schema: resolver(z.object({ messages: z.array(z.record(z.string(), z.unknown())) })) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const runtime = await getRuntime()
        const page = await runtime.control.events(sessionID, Number(c.req.query("fromSeq") ?? "0"), 1000)
        return c.json({ messages: buildMessageViews(page.events) })
      },
    )
    .get(
      "/session/:sessionID/usage",
      describeRoute({
        summary: "DSH token usage projection",
        operationId: "runtime.usage",
        responses: { 200: { description: "Token usage", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const runtime = await getRuntime()
        return c.json({ usage: (await readTokenUsage(runtime.control, sessionID)) ?? null })
      },
    )
    .post(
      "/session/:sessionID/prompt",
      describeRoute({
        summary: "Submit a DSH prompt",
        operationId: "runtime.prompt",
        responses: { 200: { description: "Receipt", content: { "application/json": { schema: resolver(z.object({ messageId: z.string() })) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("json", z.object({ parts: z.array(z.record(z.string(), z.unknown())).default([]) })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const body = c.req.valid("json")
        const runtime = await getRuntime()
        const receipt = await runtime.submit(sessionID, body.parts)
        return c.json(receipt)
      },
    )
    .post(
      "/session/:sessionID/cancel",
      describeRoute({
        summary: "Cancel a DSH session turn",
        operationId: "runtime.cancel",
        responses: { 200: { description: "Acknowledgement", content: { "application/json": { schema: resolver(z.object({ accepted: z.boolean() })) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const runtime = await getRuntime()
        return c.json(await runtime.cancel(sessionID))
      },
    )
    .get(
      "/session/:sessionID/events",
      describeRoute({
        summary: "DSH runtime event stream",
        operationId: "runtime.events",
        responses: { 200: { description: "SSE", content: { "text/event-stream": { schema: resolver(z.string()) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
      const { sessionID } = c.req.valid("param")
      const runtime = await getRuntime()
      return streamSSE(c, async (stream) => {
        const unsubscribe = runtime.subscribe(sessionID, (event) => {
          void stream.writeSSE({ data: JSON.stringify(event), event: event.type })
        })
        const heartbeat = setInterval(() => {
          void stream.writeSSE({ data: "", event: "ping" })
        }, 15_000)
        try {
          await stream.sleep(Number.MAX_SAFE_INTEGER)
        } finally {
          clearInterval(heartbeat)
          unsubscribe()
        }
      })
    },
    )