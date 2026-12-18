import { afterEach, describe, expect, test } from "bun:test"
import { Flag } from "@opencode-ai/core/flag/flag"
import * as Log from "@opencode-ai/core/util/log"
import { Server } from "../../src/server/server"
import { runtimeStatus } from "../../src/runtime/service"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

/**
 * M10-C-3 / R-147: the preset drift observation gets a read-only host endpoint.
 *
 * `control.agentPresetDrift()` existed with no production caller, so the only
 * trace of "a newly added agent is not in the delegation allowlist until the
 * runtime restarts" (R-44) was a plugin stderr line. This file pins the host
 * side of the wiring:
 *
 * - the switch off answers 503 `runtime/disabled`, exactly like the M10-0-4
 *   runtime surface;
 * - with the switch on and no live runtime the endpoint answers "not started"
 *   and **starts nothing** — a diagnostic must not spawn a DSH process;
 * - the body carries no field beyond `started` / `drift`, so no credential,
 *   bridge URL or handshake token can leak through it.
 *
 * The live-runtime half (a real DSH process answering with its drift) is in
 * `test/runtime/m10-c3-preset-drift.integration.test.ts`.
 */
void Log.init({ print: false })

const PATH = "/experimental/runtime/preset-drift"
const BACKENDS = ["hono", "effect-httpapi"] as const
const original = {
  httpapi: Flag.OPENCODE_EXPERIMENTAL_HTTPAPI,
  runtime: process.env.OPENCODE_RUNTIME,
}

function appFor(backend: (typeof BACKENDS)[number]) {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = backend === "effect-httpapi"
  return backend === "hono" ? Server.Legacy().app : Server.Default().app
}

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original.httpapi
  if (original.runtime === undefined) delete process.env.OPENCODE_RUNTIME
  else process.env.OPENCODE_RUNTIME = original.runtime
  await disposeAllInstances()
  await resetDatabase()
})

describe("M10-C-3 preset drift diagnostic", () => {
  for (const backend of BACKENDS) {
    test(`${backend}: the switch off refuses with 503 and starts nothing`, async () => {
      await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
      process.env.OPENCODE_RUNTIME = "in-tree"

      const response = await appFor(backend).request(PATH, {
        headers: { "x-opencode-directory": tmp.path },
      })

      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({
        error: {
          name: "RuntimeDisabled",
          code: "runtime/disabled",
          message: "the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)",
        },
      })
      expect(runtimeStatus().started).toBe(false)
      expect(runtimeStatus().workspaces).toEqual([])
    })

    test(`${backend}: with the switch on and no live runtime it reports "not started" and starts nothing`, async () => {
      await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
      process.env.OPENCODE_RUNTIME = "dsh"

      const response = await appFor(backend).request(PATH, {
        headers: { "x-opencode-directory": tmp.path },
      })

      expect(response.status).toBe(200)
      // Exactly two fields: nothing beyond the observation itself can leave.
      expect(await response.json()).toEqual({ started: false, drift: null })
      // A read-only diagnostic must never resolve a runtime: `getRuntime()`
      // would spawn a DSH process for this workspace.
      expect(runtimeStatus().started).toBe(false)
      expect(runtimeStatus().workspaces).toEqual([])
    })
  }
})
