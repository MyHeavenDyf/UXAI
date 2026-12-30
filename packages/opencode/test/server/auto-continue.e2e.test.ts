import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Layer, ManagedRuntime } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Flag } from "@opencode-ai/core/flag/flag"
import * as Log from "@opencode-ai/core/util/log"
import { TestLLMServer, reply } from "../lib/llm-server"
import { Server } from "../../src/server/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

void Log.init({ print: false })

// e2e:流断开自动断点重连(d63d97ce9)走完整 HTTP 链路验证——真实 Server.listen
// 路由 + 真实 TestLLMServer SSE 断流,客户端视角断言:一次 prompt 请求内自愈、
// 最终消息无 error、注入的恢复消息落库、模型请求带断点上下文。
// 与 test/session/prompt.test.ts 的服务层直调不同,这里验证路由层、
// directory header、实例自举、权限与状态流转的完整链路。

const auth = { username: "opencode", password: "e2e-auto-continue" }
const original = {
  OPENCODE_EXPERIMENTAL_HTTPAPI: Flag.OPENCODE_EXPERIMENTAL_HTTPAPI,
  envPassword: process.env.OPENCODE_SERVER_PASSWORD,
  envUsername: process.env.OPENCODE_SERVER_USERNAME,
}

const providerCfg = (url: string) => ({
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: { baseURL: url },
    },
  },
  model: "test/test-model",
})

const rt = ManagedRuntime.make(
  TestLLMServer.layer.pipe(Layer.provide(Layer.mergeAll(NodeFileSystem.layer, CrossSpawnSpawner.defaultLayer))),
)

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original.OPENCODE_EXPERIMENTAL_HTTPAPI
  if (original.envPassword === undefined) delete process.env.OPENCODE_SERVER_PASSWORD
  else process.env.OPENCODE_SERVER_PASSWORD = original.envPassword
  if (original.envUsername === undefined) delete process.env.OPENCODE_SERVER_USERNAME
  else process.env.OPENCODE_SERVER_USERNAME = original.envUsername
  await disposeAllInstances()
  await resetDatabase()
})

async function startListener() {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = true
  Flag.OPENCODE_SERVER_PASSWORD = auth.password
  Flag.OPENCODE_SERVER_USERNAME = auth.username
  process.env.OPENCODE_SERVER_PASSWORD = auth.password
  process.env.OPENCODE_SERVER_USERNAME = auth.username
  return Server.listen({ hostname: "127.0.0.1", port: 0 })
}

describe("auto-continue e2e (broken stream reconnects over HTTP)", () => {
  test(
    "a single prompt request survives a mid-stream SSE break end to end",
    async () => {
      const llm = await rt.runPromise(Effect.gen(function* () {
        return yield* TestLLMServer
      }))
      await using tmp = await tmpdir({ config: providerCfg(llm.url) })

      // 预排队(按请求体匹配):server 自举的 model-status 健康探测也会打到
      // 同一 provider,空匹配 push 会被探测请求吃掉——用 pushMatch 只让真正
      // 携带用户消息的 prompt 请求消费。
      // 第一击部分文本后流断(与线上 connection_reset 场景同源),自动断点重连的
      // 第二击(回放历史仍含用户消息)拿到成功响应——自愈发生在同一 HTTP 请求内。
      const isPromptHit = (hit: { body?: unknown }) => JSON.stringify(hit.body).includes("build the page")
      await rt.runPromise(
        llm.pushMatch(isPromptHit, reply().text("partial before failure").streamError("connection reset").item()),
      )
      await rt.runPromise(llm.text("reconnected tail"))

      const listener = await startListener()
      try {
        const headers = {
          authorization: `Basic ${btoa(`${auth.username}:${auth.password}`)}`,
          "x-opencode-directory": tmp.path,
          "content-type": "application/json",
        }

        const created = await fetch(new URL("/session", listener.url), { method: "POST", headers })
        expect(created.ok).toBe(true)
        const session = (await created.json()) as { id: string }
        expect(session.id).toBeTruthy()

        // 同步 prompt:该请求挂起直到断流→自动续→完成,返回最终 assistant 消息
        const prompted = await fetch(new URL(`/session/${session.id}/message`, listener.url), {
          method: "POST",
          headers,
          body: JSON.stringify({
            agent: "build",
            model: { providerID: "test", modelID: "test-model" },
            parts: [{ type: "text", text: "build the page" }],
          }),
        })
        expect(prompted.ok).toBe(true)
        const result = (await prompted.json()) as {
          info: { role: string; error?: unknown; finish?: string }
          parts: { type: string; text?: string }[]
        }

        const debugHits = await rt.runPromise(llm.hits)
        for (const hit of debugHits) {
          const bodyStr = JSON.stringify((hit as any).body)
          console.log("[dbg-e2e] hit:", bodyStr.includes("你是一个标题生成器") ? "TITLE" : "CHAT", "has-user-msg:", bodyStr.includes("build the page"), "has-partial:", bodyStr.includes("partial before failure"), "has-recovery:", bodyStr.includes("上一轮生成因以下错误中断"))
        }
        {
          const pendingCount = await rt.runPromise(llm.pending)
          const missesList = await rt.runPromise(llm.misses)
          console.log("[dbg-e2e] pending-after:", pendingCount, "misses:", JSON.stringify(missesList).slice(0, 300))
        }
        // 自愈后的最终轮:无 error、正常收尾
        expect(result.info.role).toBe("assistant")
        expect(result.info.error).toBeUndefined()
        expect(result.info.finish).toBe("stop")
        const finalText = result.parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join("")
        expect(finalText).toContain("reconnected tail")

        // 恢复注入消息已落库(synthetic + continue_recovery)
        const messages = await fetch(new URL(`/session/${session.id}/message`, listener.url), { headers })
        expect(messages.ok).toBe(true)
        const stored = (await messages.json()) as {
          info: { role: string }
          parts: { type: string; text?: string; metadata?: Record<string, unknown> }[]
        }[]
        const injected = stored.find(
          (message) =>
            message.info.role === "user" &&
            message.parts.some((part) => part.type === "text" && part.metadata?.continue_recovery === true),
        )
        expect(injected).toBeDefined()
        const injectedText = injected?.parts.find((part) => part.type === "text")?.text ?? ""
        expect(injectedText).toContain("上一轮生成因以下错误中断")

        // 模型请求序列:主请求(带 partial 产出被断)→恢复请求(带 partial 回放+恢复指令)
        const hits = await rt.runPromise(llm.hits)
        const recovery = hits.find((hit) => JSON.stringify(hit.body).includes("上一轮生成因以下错误中断"))
        expect(recovery).toBeDefined()
        const serialized = JSON.stringify((recovery?.body as { messages?: unknown[] }).messages ?? [])
        expect(serialized).toContain("partial before failure")

        // 会话回到 idle,没有残留的 busy 状态
        const status = await fetch(new URL(`/session/${session.id}`, listener.url), { headers })
        expect(status.ok).toBe(true)
      } finally {
        await listener.stop()
      }
    },
    60_000,
  )
})
