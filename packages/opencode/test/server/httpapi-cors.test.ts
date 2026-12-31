import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { Flag } from "@opencode-ai/core/flag/flag"
import { describe, expect, test } from "bun:test"
import { Config, Effect, Layer } from "effect"
import { HttpClient, HttpClientRequest, HttpRouter, HttpServer } from "effect/unstable/http"
import * as Socket from "effect/unstable/socket/Socket"
import { Server } from "../../src/server/server"
import { InstanceRoutes } from "../../src/server/routes/instance"
import { GlobalPaths } from "../../src/server/routes/instance/httpapi/groups/global"
import { InstancePaths } from "../../src/server/routes/instance/httpapi/groups/instance"
import { ExperimentalHttpApiServer } from "../../src/server/routes/instance/httpapi/server"
import { resetDatabase } from "../fixture/db"
import { testEffect } from "../lib/effect"

// 两栈的静态 allowHeaders 必须保持一致：
// `src/server/routes/instance/httpapi/server.ts` 与 `src/server/routes/instance/index.ts`。
// 顺序即响应里的顺序（effect `HttpMiddleware.cors` / hono `cors` 都用 `join(",")`）。
const STATIC_ALLOWED_HEADERS = [
  "Content-Type",
  "Authorization",
  "x-opencode-directory",
  "x-octo-trace-id",
  "Accept",
  "Origin",
  "Last-Event-ID",
  "x-opencode-workspace",
  "x-opencode-idempotency-key",
  "x-opencode-ticket",
  "uiplustoken",
  "X-Auth-Token",
  "x-opencode-w3-account",
  "x-opencode-w3-user-id",
  "x-opencode-w3-user-name",
  "x-opencode-auth-generation",
  "x-opencode-models-api-source",
  "x-opencode-models-api-url",
]

// R-131 / R-142：SDK 实际会发送、跨源浏览器预检必须放行的请求头。
// `x-octo-trace-id` 由 app 的 perf logger（`utils/perf-log.ts`）附加在
// session list / message 请求上；漏掉它会让整页会话数据加载失败（空白对话）。
const SDK_REQUEST_HEADERS = [
  "authorization",
  "last-event-id",
  "x-opencode-workspace",
  "x-opencode-idempotency-key",
  "x-octo-trace-id",
  "x-opencode-ticket",
  "uiplustoken",
  "x-auth-token",
  "x-opencode-w3-account",
  "x-opencode-w3-user-id",
  "x-opencode-w3-user-name",
  "x-opencode-auth-generation",
  "x-opencode-models-api-source",
  "x-opencode-models-api-url",
]

// 未列入白名单的头：预检响应里绝不能出现（deny-by-default 不能被回显破坏）。
const DENIED_HEADER = "x-opencode-not-allowlisted"

const REQUEST_HEADERS = [...SDK_REQUEST_HEADERS, DENIED_HEADER].join(",")

function parseAllowHeaders(value: string | null | undefined) {
  return (value ?? "").split(",").map((header) => header.trim().toLowerCase())
}

// 断言强度：静态列表必须**精确**等于两栈配置（多一个/少一个/顺序变化都红），
// 且必须包含全部 SDK 请求头、不含 `*`、不含未白名单头。
function assertStaticAllowList(value: string | null | undefined) {
  expect(value).toBe(STATIC_ALLOWED_HEADERS.join(","))
  const allowed = parseAllowHeaders(value)
  for (const header of SDK_REQUEST_HEADERS) expect(allowed).toContain(header)
  expect(allowed).not.toContain("*")
  expect(allowed).not.toContain(DENIED_HEADER)
}

const testStateLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const original = {
      OPENCODE_EXPERIMENTAL_HTTPAPI: Flag.OPENCODE_EXPERIMENTAL_HTTPAPI,
      OPENCODE_SERVER_PASSWORD: Flag.OPENCODE_SERVER_PASSWORD,
    }
    Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = true
    Flag.OPENCODE_SERVER_PASSWORD = "secret"
    yield* Effect.promise(() => resetDatabase())
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original.OPENCODE_EXPERIMENTAL_HTTPAPI
        Flag.OPENCODE_SERVER_PASSWORD = original.OPENCODE_SERVER_PASSWORD
        await resetDatabase()
      }),
    )
  }),
)

const servedRoutes: Layer.Layer<never, Config.ConfigError, HttpServer.HttpServer> = HttpRouter.serve(
  ExperimentalHttpApiServer.routes,
  { disableListenLog: true, disableLogger: true },
)

const it = testEffect(
  Layer.mergeAll(
    testStateLayer,
    servedRoutes.pipe(
      Layer.provide(Socket.layerWebSocketConstructorGlobal),
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provideMerge(NodeServices.layer),
    ),
  ),
)

describe("HttpApi CORS", () => {
  it.live("allows browser preflight requests without credentials", () =>
    Effect.gen(function* () {
      const response = yield* HttpClientRequest.options(InstancePaths.path).pipe(
        HttpClientRequest.setHeaders({
          origin: "http://localhost:3000",
          "access-control-request-method": "GET",
          "access-control-request-headers": REQUEST_HEADERS,
        }),
        HttpClient.execute,
      )

      expect(response.status).toBe(204)
      expect(response.headers["access-control-allow-origin"]).toBe("http://localhost:3000")
      assertStaticAllowList(response.headers["access-control-allow-headers"])
    }),
  )

  // R-142 / M10-D-9 D-1：SSE 断线续传重连会带 `Last-Event-ID`，
  // 跨源浏览器客户端必须能在 `/global/event` 上通过预检。
  it.live("allows the SSE resume preflight on the global event stream", () =>
    Effect.gen(function* () {
      const response = yield* HttpClientRequest.options(GlobalPaths.event).pipe(
        HttpClientRequest.setHeaders({
          origin: "http://localhost:3000",
          "access-control-request-method": "GET",
          "access-control-request-headers": "last-event-id",
        }),
        HttpClient.execute,
      )

      expect(response.status).toBe(204)
      expect(response.headers["access-control-allow-origin"]).toBe("http://localhost:3000")
      assertStaticAllowList(response.headers["access-control-allow-headers"])
      expect(parseAllowHeaders(response.headers["access-control-allow-headers"])).toContain("last-event-id")
    }),
  )

  it.live("adds CORS headers to legacy unauthorized responses", () =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(async () =>
        Server.Legacy().app.request("/global/config", {
          headers: { origin: "https://app.opencode.ai" },
        }),
      )

      expect(response.status).toBe(401)
      expect(response.headers.get("access-control-allow-origin")).toBe("https://app.opencode.ai")
    }),
  )

  it.live("uses custom CORS origins passed to the server", () =>
    Effect.gen(function* () {
      const listener = yield* Effect.acquireRelease(
        Effect.promise(() => Server.listen({ hostname: "127.0.0.1", port: 0, cors: ["https://custom.example"] })),
        (listener) => Effect.promise(() => listener.stop(true)),
      )

      const response = yield* Effect.promise(() =>
        fetch(new URL(InstancePaths.path, listener.url), {
          method: "OPTIONS",
          headers: {
            origin: "https://custom.example",
            "access-control-request-method": "GET",
            "access-control-request-headers": REQUEST_HEADERS,
          },
        }),
      )

      expect(response.status).toBe(204)
      expect(response.headers.get("access-control-allow-origin")).toBe("https://custom.example")
      assertStaticAllowList(response.headers.get("access-control-allow-headers"))
    }),
  )

  // legacy Hono 栈：根应用先挂 `CorsMiddleware`（`src/server/middleware.ts`，未设
  // allowHeaders → 回显 `Access-Control-Request-Headers`），OPTIONS 在到达
  // `InstanceRoutes` 的静态白名单之前就被短路。这里断言行为（SDK 头全部放行、
  // 无 `*`），不假设它是静态列表。
  test("legacy Hono backend allows the SDK headers on a cross-origin preflight", async () => {
    const response = await Server.Legacy().app.request(InstancePaths.path, {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-method": "GET",
        "access-control-request-headers": REQUEST_HEADERS,
      },
    })

    expect(response.status).toBe(204)
    expect(response.headers.get("access-control-allow-origin")).toBe("http://localhost:3000")
    const allowed = parseAllowHeaders(response.headers.get("access-control-allow-headers"))
    for (const header of SDK_REQUEST_HEADERS) expect(allowed).toContain(header)
    expect(allowed).not.toContain("*")
  })

  test("legacy instance CORS list allows the app's models-api headers", async () => {
    const response = await InstanceRoutes((() => {}) as never).request(InstancePaths.path, {
      method: "OPTIONS",
      headers: {
        origin: "oc://renderer",
        "access-control-request-method": "GET",
        "access-control-request-headers": REQUEST_HEADERS,
      },
    })

    expect(response.status).toBe(204)
    expect(response.headers.get("access-control-allow-origin")).toBe("oc://renderer")
    assertStaticAllowList(response.headers.get("access-control-allow-headers"))
  })
})
