import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM15 = DSH_BIN ? describe : describe.skip

describeM15("M15 T1: the DSH market bundle and its model-facing tool are composed", () => {
  let root: string
  let workspace: string
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "octo-m15-t1-"))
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
    process.chdir(workspace)
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-test"
    process.env.OPENCODE_RUNTIME_MODEL = "test-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 240_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
  })

  test("the market tool is visible at profile scope and in the passthrough preset", async () => {
    const { readDshVersion, isDsh04 } = await import("../../src/runtime/profile")
    // 升级演练矩阵(0.3 与 0.4 双版本)共用本套件:版本断言只钉"受支持集",
    // 0.4 专属差异(workflow 工具随 dsh-workflow 家族整体移除)按版本分支。
    const version = await readDshVersion(DSH_BIN!)
    expect(version).toBeDefined()
    expect(["0.3.0-rc.2", "0.4.0-rc.2"]).toContain(version!)
    const workflowRemoved = isDsh04(version)

    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    const tools = (await runtime.control.tools()).tools.map((tool) => tool.name)
    expect(tools).toContain("plugin_manager")
    expect(tools).toContain("plugin_market")
    if (!workflowRemoved) expect(tools).toContain("workflow")

    const presetTools = (await runtime.control.tools("octo-passthrough")).tools.map((tool) => tool.name)
    expect(presetTools).toContain("plugin_market")

    const bundles = (await runtime.control.plugin("list-bundles")) as { bundles: Array<{ name: string }> }
    expect(bundles.bundles.map((bundle) => bundle.name)).toContain("@deepseek-ai/dsh-base")
    let indexes: { indexes: unknown[] } | undefined
    let marketError: unknown
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        indexes = (await runtime.control.plugin("market-list-indexes")) as { indexes: unknown[] }
        break
      } catch (error) {
        marketError = error
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
    if (!indexes) throw marketError
    expect(indexes.indexes).toEqual([])

    const profileDir = path.join(root, "dsh-home", "profiles", "octo")
    const pkg = JSON.parse(await readFile(path.join(profileDir, "package.json"), "utf8"))
    expect(pkg.dsh.profile.bundles).toContain("@deepseek-ai/dsh-experimental-plugin-market-bundle")
    const patch = await readFile(path.join(profileDir, "cordis.patch.yml"), "utf8")
    expect(patch).toContain("id: tool-plugin-market")
    expect(patch).toContain("name: '@deepseek-ai/dsh-plugin-market/tools'")
    // 0.4 mounts ~150 plugins and the isolated home composes cold; the default
    // 5s bun timeout cuts the first boot in half on slower machines.
  }, 240_000)

  test("an unreachable market index is reported as an error, not silently dropped", async () => {
    type MarketIndexes = { indexes: Array<{ url: string; error?: string }> }
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    const url = "http://127.0.0.1:9/m15-offline-index.json"
    try {
      await runtime.control.plugin("market-set-indexes", { urls: [url] })
      let searchError: unknown
      try {
        await runtime.control.plugin("market-search", {
          url,
          query: { sort: { kind: "relevance" }, offset: 0, limit: 50 },
        })
      } catch (error) {
        searchError = error
      }
      expect(searchError).toBeDefined()
      let indexes: MarketIndexes | undefined
      let lastError: unknown
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          indexes = (await runtime.control.plugin("market-list-indexes")) as MarketIndexes
          if (indexes.indexes.find((index) => index.url === url)?.error) break
        } catch (error) {
          lastError = error
        }
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      if (!indexes) throw lastError
      const entry = indexes.indexes.find((index) => index.url === url)
      expect(entry).toBeDefined()
      expect(entry?.error).toBeTruthy()
    } finally {
      await runtime.control.plugin("market-set-indexes", { urls: [] }).catch(() => {})
    }
  }, 60_000)
})
