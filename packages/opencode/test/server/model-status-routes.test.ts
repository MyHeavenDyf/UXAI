import { afterEach, describe, expect } from "bun:test"
import { Effect, FileSystem, Layer, Path } from "effect"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Server } from "../../src/server/server"
import * as Log from "@opencode-ai/core/util/log"
import { ModelKey } from "../../src/model-status/key"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, provideInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

void Log.init({ print: false })

const original = Flag.OPENCODE_EXPERIMENTAL_HTTPAPI
const it = testEffect(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))

function app(experimental: boolean) {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = experimental
  return experimental ? Server.Default().app : Server.Legacy().app
}

function withMockProject<A, E, R>(self: (input: { dir: string; baseURL: string }) => Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "opencode-test-" })
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/v1/models") return new Response(JSON.stringify({ data: [{ id: "m1" }] }), { status: 200 })
        return new Response("not found", { status: 404 })
      },
    })
    const baseURL = `http://localhost:${server.port}/v1`
    yield* Effect.addFinalizer(() => Effect.sync(() => server.stop(true)))
    yield* fs.writeFileString(
      path.join(dir, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        formatter: false,
        lsp: false,
        provider: {
          mock: {
            npm: "@ai-sdk/openai-compatible",
            name: "Mock",
            options: { baseURL, apiKey: "test-key" },
            models: { m1: { name: "M1" } },
          },
        },
      }),
    )
    return yield* self({ dir, baseURL }).pipe(provideInstance(dir))
  })
}

function request(input: { app: ReturnType<typeof app>; path: string; dir: string; method?: string; body?: unknown }) {
  return Effect.promise(async () => {
    const response = await input.app.request(input.path, {
      method: input.method ?? "GET",
      headers: { "x-opencode-directory": input.dir, "content-type": "application/json" },
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : undefined }
  })
}

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original
  await disposeAllInstances()
  await resetDatabase()
})

describe("model status routes", () => {
  it.live(
    "lists every configured model as unknown before any probe",
    withMockProject(({ dir }) =>
      Effect.gen(function* () {
        const legacy = yield* request({ app: app(false), path: "/model-status", dir })
        const httpapi = yield* request({ app: app(true), path: "/model-status", dir })
        expect(legacy.status).toBe(200)
        expect(httpapi.status).toBe(200)
        const model = legacy.body.models.find((item: { modelKey: string }) => item.modelKey === ModelKey.make("mock", "m1"))
        expect(model).toBeDefined()
        expect(model.availability).toBe("unknown")
        expect(httpapi.body.models.map((item: { modelKey: string }) => item.modelKey)).toContain(
          ModelKey.make("mock", "m1"),
        )
      }),
    ),
  )

  it.live(
    "manual refresh probes the provider and the model becomes available",
    withMockProject(({ dir }) =>
      Effect.gen(function* () {
        const instance = app(false)
        const refreshed = yield* request({
          app: instance,
          path: "/model-status/refresh",
          dir,
          method: "POST",
          body: { all: true },
        })
        expect(refreshed.status).toBe(200)
        const task = refreshed.body.tasks.find((item: { providerInstanceId: string }) => item.providerInstanceId === "mock")
        expect(task).toBeDefined()
        expect(task.reused).toBe(false)

        yield* Effect.promise(() => Bun.sleep(300))
        const single = yield* request({
          app: instance,
          path: `/model-status/${encodeURIComponent(ModelKey.make("mock", "m1"))}`,
          dir,
        })
        expect(single.status).toBe(200)
        expect(single.body.availability).toBe("available")
        expect(single.body.reasonCode).toBe("IDLE")
      }),
    ),
  )

  it.live(
    "returns 404 for an unknown model key and 400 for an empty refresh",
    withMockProject(({ dir }) =>
      Effect.gen(function* () {
        const instance = app(false)
        const missing = yield* request({ app: instance, path: "/model-status/unknown%3A%3Amodel", dir })
        expect(missing.status).toBe(404)
        // 错误体必须与 HttpApi 后端 / SDK 声明的 NotFoundError 一致。
        expect(missing.body).toEqual({ name: "NotFoundError", data: { message: "Unknown model: unknown::model" } })
        const empty = yield* request({ app: instance, path: "/model-status/refresh", dir, method: "POST", body: {} })
        expect(empty.status).toBe(400)
        expect(empty.body.success).toBe(false)
      }),
    ),
  )

  it.live(
    "both backends agree on the 404 body and the enabled flag",
    withMockProject(({ dir }) =>
      Effect.gen(function* () {
        const legacy = yield* request({ app: app(false), path: "/model-status/unknown%3A%3Amodel", dir })
        const httpapi = yield* request({ app: app(true), path: "/model-status/unknown%3A%3Amodel", dir })
        expect(legacy.status).toBe(404)
        expect(httpapi.status).toBe(404)
        expect(httpapi.body).toEqual(legacy.body)

        const legacyList = yield* request({ app: app(false), path: "/model-status", dir })
        const httpapiList = yield* request({ app: app(true), path: "/model-status", dir })
        expect(legacyList.body.enabled).toBe(true)
        expect(httpapiList.body.enabled).toBe(true)
      }),
    ),
  )
})
