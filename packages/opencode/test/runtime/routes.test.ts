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
