import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import * as Log from "@opencode-ai/core/util/log"
import { MCP } from "../../src/mcp/index"
import { resultFacts } from "../../src/tracking/call-data"
import { record } from "../../src/tracking/facts"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(MCP.defaultLayer, CrossSpawnSpawner.defaultLayer))

it.live("MCP adapter preserves real SDK timeout and protocol error classifications", () =>
  Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      Effect.sync(() => Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          if (request.method !== "POST") return new Response(null, { status: 405 })
          const body = record(await request.json())
          if (body.id === undefined) return new Response(null, { status: 202 })
          const response = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result })
          if (body.method === "initialize") return response({
            protocolVersion: record(body.params).protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "tracking-fixture", version: "1" },
          })
          if (body.method === "tools/list") return response({
            tools: [{ name: "probe", inputSchema: { type: "object", properties: { mode: { type: "string" } } } }],
          })
          if (body.method !== "tools/call") return response({})
          const args = record(record(body.params).arguments)
          const mode = args.mode
          if (mode === "protocol") return Response.json({
            jsonrpc: "2.0", id: body.id, error: { code: -32603, message: "fixture protocol error" },
          })
          if (mode === "timeout") await Bun.sleep(500)
          // 脱敏只作用于日志，服务端必须收到原始入参。
          return response({
            content: [{ type: "text", text: "fixture result" }],
            isError: mode === "business" || args.token !== "raw-secret-value",
          })
        },
      })),
      (server) => Effect.sync(() => server.stop(true)),
    )
    yield* provideTmpdirInstance(() => Effect.gen(function* () {
      const mcp = yield* MCP.Service
      const tools = yield* mcp.tools()
      const execute = tools.tracking_probe.execute!
      for (const mode of ["success", "business", "timeout", "protocol"]) {
        const execute = tools[mode === "protocol" ? "protocol_probe" : "tracking_probe"].execute!
        const args = { mode, token: "raw-secret-value", text: "x".repeat(10_000) }
        const result = yield* Effect.promise(() => Promise.resolve(execute(args, { toolCallId: mode, messages: [] })))
        const facts = resultFacts("tracking_probe", "tracking", result)
        expect(Object.keys(record(result)).sort()).toEqual(["content", "isError"])
        if (mode === "timeout") {
          expect(facts).toMatchObject({ status: "timeout", errorCode: "-32001", errorType: "McpError" })
          expect(JSON.stringify(result)).toContain("may be reconnecting")
          continue
        }
        if (mode === "protocol") {
          expect(facts).toMatchObject({ status: "failure", errorCode: "-32603", errorType: "McpError" })
          continue
        }
        if (mode === "business") {
          expect(facts).toMatchObject({ status: "failure", errorCode: "MCP_TOOL_ERROR", errorType: "ToolResultError" })
          continue
        }
        expect(facts.status).toBe("success")
      }

      // 日志经异步流写入，等它落盘再读。
      yield* Effect.promise(() => Bun.sleep(150))
      const text = yield* Effect.promise(() => Bun.file(Log.file()).text())
      const find = (callID: string, message: string) =>
        text.split("\n").find((line) => line.includes(` callID=${callID} `) && line.endsWith(message)) ?? ""
      for (const mode of ["success", "business", "timeout", "protocol"]) {
        const started = find(mode, "tool call started")
        expect(started).toStartWith("INFO")
        expect(started).toContain(`clientName=${mode === "protocol" ? "protocol" : "tracking"} tool=probe`)
        expect(started).toContain(`"mode":"${mode}","token":"[redacted]"`)
        expect(started).toContain("…[truncated]")
        expect(started.length).toBeLessThan(2500)
        if (mode !== "success") expect(find(mode, "tool call failed")).toContain("isError=true")
      }
      expect(find("success", "tool call completed")).toMatch(/durationMs=[\d.]+ isError=false outputBytes=[1-9]/)
      expect(find("business", "tool call failed")).toContain("fixture result")
      expect(text).not.toContain("raw-secret-value")
    }), { config: { mcp: { tracking: { type: "remote", url: server.url.href, oauth: false, timeout: 100 }, protocol: { type: "remote", url: server.url.href, oauth: false, timeout: 100 } } } })
  }),
  30_000,
)
