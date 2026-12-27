import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const NODE_BIN = process.env.OCTO_NODE_BIN
const describeM15 = DSH_BIN && NODE_BIN ? describe : describe.skip

describeM15("M15 T2: a local DSH bundle installs, reports progress and removes", () => {
  let root: string
  let workspace: string
  let bundle: string
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "octo-m15-t2-"))
    const isolated = path.join(root, "isolated")
    for (const dir of ["data", "config", "state", "cache", "home"]) {
      await mkdir(path.join(isolated, dir), { recursive: true })
    }
    process.env.XDG_DATA_HOME = path.join(isolated, "data")
    process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
    process.env.XDG_STATE_HOME = path.join(isolated, "state")
    process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
    process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
    process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

    workspace = path.join(root, "ws")
    await mkdir(workspace, { recursive: true })
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "octo-test": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo Test",
            options: { baseURL: "http://127.0.0.1:9/v1", apiKey: "test-key" },
            models: {
              "test-model": {
                name: "Test Model",
                attachment: true,
                modalities: { input: ["text", "image"], output: ["text"] },
              },
            },
          },
        },
      }),
    )

    bundle = path.join(root, "m15-test-bundle")
    await mkdir(bundle, { recursive: true })
    await writeFile(
      path.join(bundle, "package.json"),
      JSON.stringify({
        name: "m15-test-bundle",
        version: "1.0.0",
        description: "M15 test bundle",
        dsh: { bundle: { patch: "./cordis.patch.yml" } },
      }),
    )
    await writeFile(path.join(bundle, "cordis.patch.yml"), "[]\n")

    process.chdir(workspace)
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = NODE_BIN!
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-test"
    process.env.OPENCODE_RUNTIME_MODEL = "test-model"
    // DSH's plugin manager runs pnpm, and pnpm resolves its Node from PATH.
    // The test host's default Node can be older than DSH's pnpm requires, so
    // the bundled Node must lead PATH, exactly as it does in the desktop app.
    process.env.PATH = `${path.dirname(NODE_BIN!)}:/usr/local/bin:/usr/bin:/bin`
  }, 240_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
  })

  test("inspects, installs, streams native progress, lists and removes the bundle", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()

    const inspection = (await runtime.control.plugin("inspect", { spec: bundle, registry: null })) as {
      status: string
      kind?: string
      bundle?: boolean
      name?: string
      version?: string
    }
    expect(inspection.status).toBe("accepted")
    expect(inspection.kind).toBe("path")
    expect(inspection.bundle).toBe(true)
    expect(inspection.name).toBe("m15-test-bundle")
    expect(inspection.version).toBe("1.0.0")

    const controller = new AbortController()
    const events: Array<{ event: string; data: unknown }> = []
    const stream = (async () => {
      try {
        for await (const frame of runtime.control.stream(controller.signal)) {
          if (frame.event.startsWith("plugin-manager/")) events.push(frame)
        }
      } catch {}
    })()
    await new Promise((resolve) => setTimeout(resolve, 300))

    const install = (await runtime.control.plugin("install", {
      spec: bundle,
      requestId: "m15-t2-install",
      enabled: true,
      expected: { name: "m15-test-bundle", version: "1.0.0" },
    })) as {
      changed: boolean
      application: string
      bundle?: string
      version?: string
      packageResult?: { exitCode: number }
    }
    expect(install.changed).toBe(true)
    expect(["applied", "restart-required"]).toContain(install.application)
    expect(install.bundle).toBe("m15-test-bundle")
    expect(install.version).toBe("1.0.0")
    expect(install.packageResult?.exitCode).toBe(0)

    await new Promise((resolve) => setTimeout(resolve, 300))
    controller.abort()
    await stream.catch(() => {})
    expect(events.some((event) => event.event === "plugin-manager/install-state")).toBe(true)
    expect(events.some((event) => event.event === "plugin-manager/install-log")).toBe(true)
    expect(events.some((event) => event.event === "plugin-manager/changed")).toBe(true)

    const bundles = (await runtime.control.plugin("list-bundles")) as {
      bundles: Array<{
        name: string
        enabled: boolean
        installed: boolean
        removable: boolean
        availability: string
        version?: string
      }>
    }
    const installed = bundles.bundles.find((entry) => entry.name === "m15-test-bundle")
    expect(installed).toMatchObject({
      enabled: true,
      installed: true,
      removable: true,
      availability: "profile",
      version: "1.0.0",
    })

    const removed = (await runtime.control.plugin("remove", { name: "m15-test-bundle" })) as {
      changed: boolean
      packageResult?: { exitCode: number }
    }
    expect(removed.changed).toBe(true)
    expect(removed.packageResult?.exitCode).toBe(0)

    const after = (await runtime.control.plugin("list-bundles")) as { bundles: Array<{ name: string }> }
    expect(after.bundles.map((entry) => entry.name)).not.toContain("m15-test-bundle")
  }, 60_000)
})
