import { afterEach, describe, expect, test } from "bun:test"
import { WithInstance } from "../../src/project/with-instance"
import { Server } from "../../src/server/server"
import * as Log from "@opencode-ai/core/util/log"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

void Log.init({ print: false })

afterEach(async () => {
  await disposeAllInstances()
})

describe("runtime switch routes", () => {
  for (const backend of ["effect-httpapi", "hono"] as const) {
    test(`${backend}: reports a disabled runtime without starting anything`, async () => {
      await using tmp = await tmpdir({ git: true })
      // The switch is explicit, not inherited: the DSH gate runs this suite
      // with `OPENCODE_RUNTIME=dsh`, and a test that only passes when the
      // variable happens to be unset is not a test of the disabled path.
      const previous = process.env.OPENCODE_RUNTIME
      process.env.OPENCODE_RUNTIME = "in-tree"
      try {
        await WithInstance.provide({
          directory: tmp.path,
          fn: async () => {
            const app = backend === "effect-httpapi" ? Server.Default().app : Server.Legacy().app
            const status = await app.request("/experimental/runtime/status")
            expect(status.status).toBe(200)
            expect(await status.json()).toMatchObject({ enabled: false, started: false })

            const sessions = await app.request("/experimental/runtime/sessions")
            expect(sessions.status).toBe(200)
            expect(await sessions.json()).toEqual({ items: [] })

            const warm = await app.request("/experimental/runtime/warm", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ provider: "ai-gateway", model: "test-model" }),
            })
            expect(warm.status).toBe(200)
            expect(await warm.json()).toEqual({ started: false })
          },
        })
      } finally {
        if (previous === undefined) delete process.env.OPENCODE_RUNTIME
        else process.env.OPENCODE_RUNTIME = previous
      }
    })
  }

  test("M13 legacy sessions refuse native Goal/Team writes on both stacks", async () => {
    const previous = process.env.OPENCODE_RUNTIME
    process.env.OPENCODE_RUNTIME = "dsh"
    await using tmp = await tmpdir({ git: true })
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m13_legacy",
      octoSessionID: "ses_m13_legacy",
      directory: tmp.path,
      engine: "legacy",
      migrated: false,
    })
    try {
      await WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          for (const app of [Server.Default().app, Server.Legacy().app]) {
            const engine = await app.request("/experimental/runtime/session/ses_m13_legacy/engine")
            expect(engine.status).toBe(200)
            expect(await engine.json()).toEqual({ engine: "legacy" })

            const create = await app.request("/experimental/runtime/session/ses_m13_legacy/team-tasks", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ subject: "x", description: "y" }),
            })
            expect(create.status).toBe(409)
            expect(await create.json()).toMatchObject({ error: { code: "engine/legacy" } })

            const goal = await app.request("/experimental/runtime/session/ses_m13_legacy/goal", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ action: "create", objective: "x" }),
            })
            expect(goal.status).toBe(409)
            expect(await goal.json()).toMatchObject({ error: { code: "engine/legacy" } })
          }
        },
      })
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_RUNTIME
      else process.env.OPENCODE_RUNTIME = previous
    }
  })

  test("session-scoped runtime routes accept a product session id on both stacks", async () => {
    const previousRuntime = process.env.OPENCODE_RUNTIME
    const previousBin = process.env.OPENCODE_RUNTIME_DSH_BIN
    process.env.OPENCODE_RUNTIME = "dsh"
    // No binary: the mapping gate is what this test reads, and the request
    // fails afterwards on the missing runtime instead of on `not-mapped`.
    delete process.env.OPENCODE_RUNTIME_DSH_BIN
    await using tmp = await tmpdir({ git: true })
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m13_dsh_side",
      octoSessionID: "ses_m13_product_side",
      directory: tmp.path,
      migrated: false,
    })
    try {
      await WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          for (const app of [Server.Default().app, Server.Legacy().app]) {
            // Both sides of the mapping pass the gate of every route that
            // resolves a runtime itself.
            for (const id of ["ses_m13_product_side", "ses_m13_dsh_side"]) {
              for (const route of ["messages", "usage", "events"]) {
                const read = await app.request(`/experimental/runtime/session/${id}/${route}`)
                expect(read.status).not.toBe(404)
              }
              const cancel = await app.request(`/experimental/runtime/session/${id}/cancel`, { method: "POST" })
              expect(cancel.status).not.toBe(404)
              const prompt = await app.request(`/experimental/runtime/session/${id}/prompt`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ parts: [] }),
              })
              expect(prompt.status).not.toBe(404)
            }
            // An id neither side maps is still refused.
            const unmapped = await app.request("/experimental/runtime/session/ses_m13_unmapped/events")
            expect(unmapped.status).toBe(404)
            expect(await unmapped.json()).toMatchObject({ error: { code: "session/not-mapped" } })
          }
        },
      })
    } finally {
      if (previousRuntime === undefined) delete process.env.OPENCODE_RUNTIME
      else process.env.OPENCODE_RUNTIME = previousRuntime
      if (previousBin === undefined) delete process.env.OPENCODE_RUNTIME_DSH_BIN
      else process.env.OPENCODE_RUNTIME_DSH_BIN = previousBin
    }
  })

  test("plugin operations are refused when the runtime is disabled", async () => {
    const previous = process.env.OPENCODE_RUNTIME
    process.env.OPENCODE_RUNTIME = "in-tree"
    try {
      await using tmp = await tmpdir({ git: true })
      await WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          const response = await Server.Default().app.request("/experimental/runtime/plugins", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ operation: "list-bundles" }),
          })
          expect(response.status).toBe(503)
          expect(await response.json()).toMatchObject({ error: { code: "runtime/disabled" } })
        },
      })
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_RUNTIME
      else process.env.OPENCODE_RUNTIME = previous
    }
  })

  test("surfaces a clear error when the switch is on but unconfigured", async () => {
    const previous = process.env.OPENCODE_RUNTIME
    process.env.OPENCODE_RUNTIME = "dsh"
    try {
      const { getRuntime, runtimeEnabled } = await import("../../src/runtime/service")
      expect(runtimeEnabled()).toBe(true)
      await expect(getRuntime()).rejects.toThrow("OPENCODE_RUNTIME_DSH_BIN must be set")
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_RUNTIME
      else process.env.OPENCODE_RUNTIME = previous
    }
  })

  test("warm reports a missing DSH runtime without failing the request", async () => {
    const previousRuntime = process.env.OPENCODE_RUNTIME
    const previousBin = process.env.OPENCODE_RUNTIME_DSH_BIN
    process.env.OPENCODE_RUNTIME = "dsh"
    delete process.env.OPENCODE_RUNTIME_DSH_BIN
    try {
      await using tmp = await tmpdir({ git: true })
      await WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          for (const app of [Server.Default().app, Server.Legacy().app]) {
            const warm = await app.request("/experimental/runtime/warm", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ provider: "ai-gateway", model: "test-model" }),
            })
            expect(warm.status).toBe(200)
            expect(await warm.json()).toMatchObject({ started: false })
          }
        },
      })
    } finally {
      if (previousRuntime === undefined) delete process.env.OPENCODE_RUNTIME
      else process.env.OPENCODE_RUNTIME = previousRuntime
      if (previousBin === undefined) delete process.env.OPENCODE_RUNTIME_DSH_BIN
      else process.env.OPENCODE_RUNTIME_DSH_BIN = previousBin
    }
  })
})
