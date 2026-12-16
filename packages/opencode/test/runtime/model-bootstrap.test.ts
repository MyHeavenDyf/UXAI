import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

// A clean installation has providers configured but no top-level `model`. DSH
// cannot start before a model is chosen, so listing must degrade instead of
// failing the sidebar, and the first prompt's model must bootstrap the runtime.
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeBootstrap = DSH_BIN ? describe : describe.skip

describeBootstrap("runtime model bootstrap", () => {
  const saved: Record<string, string | undefined> = {}
  let root = ""
  let workspace = ""
  const keys = [
    "OPENCODE_RUNTIME",
    "OPENCODE_RUNTIME_DSH_BIN",
    "OPENCODE_RUNTIME_DSH_HOME",
    "OPENCODE_RUNTIME_NODE_BIN",
    "OPENCODE_RUNTIME_PLUGIN_ROOT",
    "OPENCODE_RUNTIME_PROVIDER",
    "OPENCODE_RUNTIME_MODEL",
    "OPENCODE_DB",
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "OPENCODE_TEST_HOME",
  ]

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "octo-model-bootstrap-"))
    const isolated = path.join(root, "isolated")
    for (const dir of ["data", "config", "state", "cache", "home"]) {
      await mkdir(path.join(isolated, dir), { recursive: true })
    }
    workspace = path.join(root, "ws")
    await mkdir(workspace, { recursive: true })
    // Providers are configured; no `model` on purpose (the user's report).
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "octo-bench": {
            npm: "@ai-sdk/openai-compatible",
            name: "Bootstrap Stub",
            options: { baseURL: "http://127.0.0.1:9/v1", apiKey: "not-used" },
            models: { "stub-model": { name: "Stub" } },
          },
        },
      }),
    )

    for (const key of keys) saved[key] = process.env[key]
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    delete process.env.OPENCODE_RUNTIME_PROVIDER
    delete process.env.OPENCODE_RUNTIME_MODEL
    process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")
    process.env.XDG_DATA_HOME = path.join(isolated, "data")
    process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
    process.env.XDG_STATE_HOME = path.join(isolated, "state")
    process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
    process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
  }, 60_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime(workspace).catch(() => {})
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    await rm(root, { recursive: true, force: true })
  })

  test("session list returns product sessions instead of 500 when no model is configured", async () => {
    const { listRuntimeSessionInfos } = await import("../../src/runtime/session-view")
    const infos = await listRuntimeSessionInfos({ directory: workspace })
    expect(infos).toEqual([])
  }, 60_000)

  test("an explicit model can start the runtime without a config default", async () => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace, { provider: "octo-bench", model: "stub-model" })
    expect(runtime.pid).toBeGreaterThan(0)
    await stopRuntime(workspace)
  }, 180_000)
})
