import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { AgentRuntime } from "../../src/runtime"

/**
 * M15/M17: the plugin control-plane routes against a real DSH runtime.
 *
 * The product plugin page drives DSH only through `ControlPlane.plugin(...)`, so
 * this test exercises the same host → loopback → `pluginManager` path with a
 * throwaway local bundle: list → inspect → install → toggle → remove.
 */

// The test needs a real DSH installation; it is opt-in.
const DSH_BIN = process.env.OCTO_DSH_BIN
const PROFILE = "octo-plugin-test"
const BUNDLE_NAME = "octo-test-bundle"
const ROW_ID = "octo-test-hello"

/**
 * A bundle whose row declares a Config: `greeting` is a live (volatile) field DSH
 * exposes as a form, `label` and `count` are ordinary fields that need the raw
 * config editor.
 */
async function createTestBundle(root: string) {
  const dir = path.join(root, "bundle")
  await mkdir(dir, { recursive: true })
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify(
      {
        name: BUNDLE_NAME,
        version: "1.0.0",
        private: true,
        type: "module",
        description: "Octo runtime contract test bundle",
        exports: { ".": "./index.js" },
        dsh: { bundle: { patch: "./cordis.patch.yml" } },
      },
      null,
      2,
    ),
  )
  await writeFile(
    path.join(dir, "cordis.patch.yml"),
    ["- insert:", `    - id: ${ROW_ID}`, `      name: '${BUNDLE_NAME}'`, "      config: {}", ""].join("\n"),
  )
  await writeFile(
    path.join(dir, "index.js"),
    [
      "import Schema from '@deepseek-ai/schemastery'",
      `export const name = '${BUNDLE_NAME}'`,
      "export const Config = Schema.object({",
      "  greeting: Schema.string().default('hello').volatile(),",
      "  label: Schema.string().default('plain'),",
      "  count: Schema.number().min(1).max(9).default(3).volatile(),",
      "})",
      "export function apply() {}",
      "",
    ].join("\n"),
  )
  // A linked directory resolves its imports from itself, so point the bundle at
  // the schemastery copy of the DSH installation under test (a pnpm-installed
  // bundle would declare it as a dependency instead).
  // `<dsh>/lib/bin.js` → the pnpm store of the installation that owns the DSH package.
  const store = path.resolve(path.dirname(DSH_BIN!), "..", "..", "..", ".pnpm")
  const schemastery = (await readdir(store)).find((entry) => entry.startsWith("@deepseek-ai+schemastery@"))
  if (schemastery === undefined) throw new Error(`no @deepseek-ai/schemastery under ${store}`)
  await mkdir(path.join(dir, "node_modules", "@deepseek-ai"), { recursive: true })
  await symlink(
    path.join(store, schemastery, "node_modules", "@deepseek-ai", "schemastery"),
    path.join(dir, "node_modules", "@deepseek-ai", "schemastery"),
  )
  return dir
}

async function createProfileHome() {
  const root = await mkdtemp(path.join(os.tmpdir(), "octo-plugin-runtime-"))
  const dshHome = path.join(root, "dsh-home")
  const profile = path.join(dshHome, "profiles", PROFILE)
  const workspace = path.join(root, "ws")
  await mkdir(path.join(profile, "node_modules", "@octo-agent-ai"), { recursive: true })
  await mkdir(workspace, { recursive: true })

  await writeFile(
    path.join(profile, "package.json"),
    JSON.stringify(
      {
        name: `dsh-profile-${PROFILE}`,
        private: true,
        dependencies: {},
        dsh: {
          profile: {
            bundles: [
              "@deepseek-ai/dsh-base",
              "@deepseek-ai/dsh-sdk-app",
              "@deepseek-ai/dsh-experimental-plugin-market-bundle",
            ],
          },
        },
      },
      null,
      2,
    ),
  )
  await writeFile(path.join(profile, "cordis.yml"), "[]\n")
  await writeFile(
    path.join(profile, "cordis.patch.yml"),
    [
      "- insert:",
      "    - id: session-controller",
      "      name: '@deepseek-ai/dsh-api-session-controller'",
      "",
      "    - id: workspace-controller",
      "      name: '@deepseek-ai/dsh-api-workspace-controller'",
      "",
      "    - id: octo-runtime",
      "      name: '@octo-agent-ai/dsh-runtime-plugin'",
      "",
      "    - id: octo-fake-llm",
      "      name: 'octo-fake-llm-test'",
      "",
      // `dsh-sdk-app` disables the base HMR row, so every plugin change would
      // only be saved (`restart-required` / `no-hmr`). Re-enable it with the
      // base's config-only watching, as the product profile does.
      "- id: hmr",
      "  disabled: false",
      "  config:",
      "    root: []",
      "",
    ].join("\n"),
  )

  const repoRoot = path.resolve(import.meta.dirname, "../../../..")
  await symlink(
    path.join(repoRoot, "packages", "octo-runtime"),
    path.join(profile, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin"),
  )
  // `initialize` needs a resolvable provider; the fake LLM answers without network.
  await symlink(
    path.join(repoRoot, "packages", "opencode", "test", "runtime", "fixtures", "fake-llm-plugin"),
    path.join(profile, "node_modules", "octo-fake-llm-test"),
  )

  return { root, dshHome, workspace }
}

type BundleList = { bundles: Array<Record<string, unknown>> }

function bundleRecord(result: unknown): Record<string, unknown> | undefined {
  const bundles = (result as BundleList).bundles
  if (!Array.isArray(bundles)) return undefined
  return bundles.find((bundle) => bundle.name === BUNDLE_NAME)
}

const describeRuntime = DSH_BIN ? describe : describe.skip

describeRuntime("plugin control plane against a real DSH runtime", () => {
  let runtime: AgentRuntime
  let paths: Awaited<ReturnType<typeof createProfileHome>>
  let bundleDir: string

  beforeAll(async () => {
    paths = await createProfileHome()
    bundleDir = await createTestBundle(paths.root)
    runtime = await AgentRuntime.start({
      dshBin: DSH_BIN!,
      // `bunx --bun` puts a Bun node shim first on PATH; DSH needs a real Node.
      nodeBin: process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node",
      profile: PROFILE,
      dshHome: paths.dshHome,
      cwd: paths.workspace,
      provider: "octo-fake",
      model: "fake-1",
      env: {
        // The system dirs keep `bunx --bun`'s Bun node shim away from DSH. A host
        // whose system pnpm needs a newer Node than the system one can point the
        // child at a working pnpm without changing this default.
        PATH: process.env.OCTO_TEST_DSH_PATH ?? "/usr/local/bin:/usr/bin:/bin",
        OCTO_FAKE_SCRIPT: JSON.stringify({ mode: "text", text: "plugin contract OK", chunkSize: 4, delayMs: 20 }),
      },
    })
  }, 120_000)

  afterAll(async () => {
    await runtime?.dispose()
  })

  test("lists the profile's bundles and plugin rows", async () => {
    const bundles = (await runtime.control.plugin("list-bundles")) as BundleList
    expect(Array.isArray(bundles.bundles)).toBe(true)
    expect(bundles.bundles.length).toBeGreaterThan(0)

    const plugins = (await runtime.control.plugin("list-plugins")) as { plugins: Array<Record<string, unknown>> }
    expect(plugins.plugins.some((plugin) => plugin.moduleName === "@octo-agent-ai/dsh-runtime-plugin")).toBe(true)
  })

  test("inspects a local bundle before anything is installed", async () => {
    const result = (await runtime.control.plugin("inspect", { spec: bundleDir })) as Record<string, unknown>
    expect(result.name).toBe(BUNDLE_NAME)
    expect(result.version).toBe("1.0.0")
    expect(result.problem).toBeUndefined()
  })

  /**
   * With HMR on, every plugin change recomposes the profile. The host must keep
   * both of its channels to this runtime afterwards: the `octo-runtime` loopback
   * control plane (`health`, `plugin`) and the SDK JSON-RPC transport, proven by
   * a full turn (`submit` + `wait`) on a fresh session. The recomposition must
   * also keep every other service the profile mounted before the change.
   */
  let turnCount = 0
  async function expectHostStillConnected(step: string) {
    const health = await runtime.health()
    const plugins = (await runtime.control.plugin("list-plugins")) as { plugins: Array<Record<string, unknown>> }
    const bundles = (await runtime.control.plugin("list-bundles")) as BundleList
    const market = await runtime.control
      .plugin("market-list-indexes")
      .then(
        () => "mounted",
        (error: unknown) => `NOT mounted (${error instanceof Error ? error.message : String(error)})`,
      )
    console.log(
      `[hmr] after ${step}: health=${health.ok} plugins=${plugins.plugins.length} octo-runtime=${plugins.plugins.some((plugin) => plugin.moduleName === "@octo-agent-ai/dsh-runtime-plugin")} bundles=${bundles.bundles.length} market=${market}`,
    )
    expect(health.ok).toBe(true)
    expect(plugins.plugins.some((plugin) => plugin.moduleName === "@octo-agent-ai/dsh-runtime-plugin")).toBe(true)
    expect(market).toBe("mounted")

    turnCount += 1
    const sessionId = `ses_plugin_${Date.now().toString(36)}_${turnCount}`
    const receipt = await runtime.submit(sessionId, [{ type: "text", text: `still connected ${turnCount}` }])
    expect(typeof receipt.messageId).toBe("string")
    await runtime.wait(sessionId)
  }

  test("installs the local bundle without a restart", async () => {
    await expectHostStillConnected("boot")

    const installed = (await runtime.control.plugin("install", {
      spec: bundleDir,
      requestId: "octo-plugin-test-install",
    })) as Record<string, unknown>
    console.log("[plugin-manager] install result", JSON.stringify(installed))
    expect(installed.application).toBe("applied")
    expect(bundleRecord(await runtime.control.plugin("list-bundles"))).toBeDefined()
    await expectHostStillConnected("install")
  }, 120_000)

  type ConfigForms = { writable: boolean; forms: Array<{ ns: string; value: Record<string, unknown>; revision: number }> }
  const readForm = async () => {
    const forms = (await runtime.control.plugin("config-forms")) as ConfigForms
    return forms.forms.find((form) => form.ns === ROW_ID)
  }

  test("edits the row's live fields through its DSH form", async () => {
    const form = await readForm()
    expect(form?.value).toMatchObject({ greeting: "hello", count: 3 })

    await runtime.control.plugin("config-form-update", { ns: ROW_ID, patch: { greeting: "changed" }, revision: form!.revision })
    expect((await readForm())?.value).toMatchObject({ greeting: "changed", count: 3 })
    await expectHostStillConnected("form update")

    // A value outside the declared range is refused with DSH's reason.
    const rejected = runtime.control.plugin("config-form-update", {
      ns: ROW_ID,
      patch: { count: 99 },
      revision: (await readForm())!.revision,
    })
    await expect(rejected).rejects.toMatchObject({ status: 400 })
    expect((await readForm())?.value.count).toBe(3)

    // A form edited since it was read is a conflict, never a silent overwrite.
    const stale = runtime.control.plugin("config-form-update", {
      ns: ROW_ID,
      patch: { greeting: "stale" },
      revision: form!.revision,
    })
    await expect(stale).rejects.toMatchObject({ status: 409 })
    expect((await readForm())?.value.greeting).toBe("changed")
  }, 60_000)

  test("edits the row's complete raw config", async () => {
    const before = (await runtime.control.plugin("config-raw", { entryId: ROW_ID })) as Record<string, unknown>
    expect(before.override).toEqual({ greeting: "changed" })

    await runtime.control.plugin("config-raw-update", {
      entryId: ROW_ID,
      config: { greeting: "changed", label: "custom" },
    })
    const after = (await runtime.control.plugin("config-raw", { entryId: ROW_ID })) as Record<string, unknown>
    expect(after.override).toEqual({ greeting: "changed", label: "custom" })
    // The form keeps describing the live fields only; `label` is an ordinary field.
    expect((await readForm())?.value).toEqual({ greeting: "changed", count: 3 })
    await expectHostStillConnected("raw update")

    // A config the plugin refuses is rejected with DSH's reason and nothing changes.
    const rejected = runtime.control.plugin("config-raw-update", {
      entryId: ROW_ID,
      config: { greeting: "changed", label: 42, count: 99 },
    })
    await expect(rejected).rejects.toMatchObject({ status: 400 })
    expect(
      ((await runtime.control.plugin("config-raw", { entryId: ROW_ID })) as Record<string, unknown>).override,
    ).toEqual({ greeting: "changed", label: "custom" })

    // A row the editor cannot address answers 404, not a server fault.
    await expect(runtime.control.plugin("config-raw", { entryId: "no-such-row" })).rejects.toMatchObject({ status: 404 })
  }, 60_000)

  test("toggles and removes the local bundle without a restart", async () => {
    const disabled = (await runtime.control.plugin("set-bundle-enabled", { name: BUNDLE_NAME, enabled: false })) as Record<
      string,
      unknown
    >
    console.log("[plugin-manager] disable result", JSON.stringify(disabled))
    expect(disabled.application).toBe("applied")
    expect(bundleRecord(await runtime.control.plugin("list-bundles"))?.enabled).toBe(false)
    // A switched-off row has no live form.
    expect(await readForm()).toBeUndefined()
    await expectHostStillConnected("disable")

    const enabled = (await runtime.control.plugin("set-bundle-enabled", { name: BUNDLE_NAME, enabled: true })) as Record<
      string,
      unknown
    >
    expect(enabled.application).toBe("applied")
    expect(bundleRecord(await runtime.control.plugin("list-bundles"))?.enabled).toBe(true)
    await expectHostStillConnected("enable")

    const removed = (await runtime.control.plugin("remove", { name: BUNDLE_NAME })) as Record<string, unknown>
    console.log("[plugin-manager] remove result", JSON.stringify(removed))
    expect(removed.application).toBe("applied")
    expect(bundleRecord(await runtime.control.plugin("list-bundles"))).toBeUndefined()
    await expectHostStillConnected("remove")
  }, 120_000)

  test("reads the plugin market index list", async () => {
    const result = (await runtime.control.plugin("market-list-indexes")) as { indexes: unknown[] }
    expect(Array.isArray(result.indexes)).toBe(true)
  })

  test("filters, sorts and pages a market index through DSH's search", async () => {
    const plugin = (name: string, category: string, labels: string[], quality: number, published: number) => ({
      name,
      title: name,
      description: `${name} description`,
      metadata: { keywords: [], labels, category, sortKeys: { quality } },
      versions: [{ version: "1.0.0", publishTimestamp: published, source: { type: "npm" }, engines: {} }],
    })
    const indexServer = Bun.serve({
      port: 0,
      fetch: () =>
        Response.json({
          format: 1,
          title: "Octo Search Test Market",
          metadata: {
            categories: { git: { title: "Git" }, docs: { title: "Docs" } },
            labels: { beta: { title: "Beta" } },
            sortKeys: { quality: { title: "Quality", order: "desc" } },
          },
          plugins: [
            plugin("octo-git-tools", "git", ["beta"], 1, 1700000001),
            plugin("octo-docs-tools", "docs", [], 3, 1700000003),
            plugin("octo-git-beta", "git", ["beta"], 2, 1700000002),
          ],
        }),
    })
    try {
      const url = `http://127.0.0.1:${indexServer.port ?? 0}/index.json`
      await runtime.control.plugin("market-set-indexes", { urls: [url] })
      type Page = { entries: Array<{ name: string }>; total: number; nextOffset: number | null; fetchedAt: number }
      const search = (query: Record<string, unknown>) =>
        runtime.control.plugin("market-search", {
          url,
          query: { sort: { kind: "index" }, offset: 0, limit: 2, ...query },
        }) as Promise<Page>
      const names = (page: Page) => page.entries.map((entry) => entry.name)

      const first = await search({})
      expect(first.total).toBe(3)
      expect(names(first)).toEqual(["octo-git-tools", "octo-docs-tools"])
      expect(first.nextOffset).toBe(2)
      const second = await search({ offset: 2, fetchedAt: first.fetchedAt })
      expect(names(second)).toEqual(["octo-git-beta"])
      expect(second.nextOffset).toBeNull()

      expect(names(await search({ category: "git" }))).toEqual(["octo-git-tools", "octo-git-beta"])
      expect(names(await search({ labels: ["beta"] }))).toEqual(["octo-git-tools", "octo-git-beta"])
      expect(names(await search({ category: "git", labels: ["beta"], limit: 50 }))).toEqual(["octo-git-tools", "octo-git-beta"])
      expect(names(await search({ sort: { kind: "published", direction: "desc" }, limit: 50 }))).toEqual([
        "octo-docs-tools",
        "octo-git-beta",
        "octo-git-tools",
      ])
      expect(names(await search({ sort: { kind: "key", id: "quality", direction: "desc" }, limit: 50 }))).toEqual([
        "octo-docs-tools",
        "octo-git-beta",
        "octo-git-tools",
      ])
      expect(names(await search({ text: "git", limit: 50 }))).toEqual(["octo-git-tools", "octo-git-beta"])
    } finally {
      await indexServer.stop(true)
    }
  }, 60_000)

  test("lists the install registries and probes the public ones", async () => {
    const registries = (await runtime.control.plugin("registries")) as {
      registries: { registry: string | null; fallbackRegistries: string[]; resolved: string | null }
    }
    // DSH's default plan: pnpm's own registry first, the China mirror as fallback.
    expect(Array.isArray(registries.registries.fallbackRegistries)).toBe(true)
    expect(registries.registries.fallbackRegistries.some((url) => url.includes("npmmirror"))).toBe(true)

    const probe = (await runtime.control.plugin("registries-probe")) as { registry: string | null; probed: string[] }
    expect(probe.probed).toHaveLength(2)
    // The winner is whichever public registry answered first, or none without network.
    expect(probe.registry === null || probe.probed.includes(probe.registry)).toBe(true)
  }, 30_000)
})
