import { afterEach, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { Suspense, createComponent, type JSX } from "solid-js"
import { render } from "solid-js/web"
import { clearPluginInstallIntent, requestPluginInstall } from "@/utils/plugin-install-intent"
import { clearPluginInstallState, setPluginInstallState } from "@/utils/plugin-install-state"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "settings-plugins-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const pluginCalls: Array<{ operation: string; args: Record<string, unknown> }> = []
const toastCalls: unknown[] = []
const eventSignals: AbortSignal[] = []
type PendingInspection = { spec: string; resolve: (value: unknown) => void }
let inspectMode: "immediate" | "manual" = "immediate"
const pendingInspections: PendingInspection[] = []

const bundles = {
  bundles: [
    {
      name: "@test/bundle",
      official: true,
      availability: "profile",
      version: "1.0.0",
      meta: { title: "Test Bundle", description: "A test bundle" },
      enabled: true,
      installed: true,
      optional: false,
      removable: true,
      rows: [
        {
          rowId: "test-row",
          moduleName: "@test/plugin",
          entryId: "include:test-row",
          meta: { title: "Test Plugin" },
        },
      ],
      overrides: [],
    },
  ],
}

const plugins = {
  plugins: [
    {
      entryId: "include:test-row",
      moduleName: "@test/plugin",
      enabled: true,
      fiberPhase: "failed",
      diagnostic: "test load failure",
      meta: { title: "Test Plugin" },
    },
    {
      entryId: "include:octo-runtime",
      moduleName: "@octo-agent-ai/dsh-runtime-plugin",
      enabled: true,
      fiberPhase: "active",
      meta: { title: "Octo Runtime" },
    },
  ],
}

const indexes = { indexes: [] }

/** Switchable answers for the tests added with the install-source and discover work. */
let installOutcome: unknown = { application: "applied" as const, target: "@test/plugin", bundle: "@test/plugin", version: "1.0.0" }
let marketIndexes: unknown = indexes
const marketSearchCalls: Array<Record<string, unknown>> = []
let marketSearchResponder: ((query: Record<string, unknown>) => unknown) | undefined
const marketEntry = (name: string, labels: string[], category: string, version = "1.0.0") => ({
  name,
  title: name,
  description: `${name} description`,
  metadata: { keywords: [], labels, category },
  defaultVersion: version,
  installation: { status: "not-installed" },
  versions: [
    {
      version,
      publishTimestamp: 1700000000,
      install: { spec: name },
      compatibility: { compatible: true },
      update: false,
    },
  ],
})
const marketPage = (entries: unknown[], total: number, nextOffset: number | null) => ({
  url: "https://market.test/index.json",
  title: "Test Market",
  metadata: {
    categories: { git: { title: "Git" }, docs: { title: "Docs" } },
    labels: { beta: { title: "Beta" } },
    sortKeys: { quality: { title: "Quality", order: "desc" } },
  },
  fetchedAt: 1700000000,
  entries,
  total,
  nextOffset,
})

/** Delay every fake answer, so a loading state (and any Suspense flash) becomes observable. */
let responseDelayMs = 0

const fakeRuntime = {
  plugins: async (operation: string, args: Record<string, unknown> = {}) => {
    pluginCalls.push({ operation, args })
    if (responseDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, responseDelayMs))
    if (operation === "list-bundles") return bundles
    if (operation === "list-plugins") return plugins
    if (operation === "market-list-indexes") return marketIndexes
    if (operation === "wait-install") return null
    if (operation === "inspect") {
      const spec = String(args.spec ?? "")
      if (inspectMode === "immediate") {
        return {
          status: "accepted",
          kind: "registry",
          name: spec.replace(/@[^@]*$/, ""),
          version: "1.0.0",
          bundle: true,
          registry: args.registry ?? null,
        }
      }
      return await new Promise((resolve) => pendingInspections.push({ spec, resolve }))
    }
    if (operation === "install") {
      if (installOutcome instanceof Error) throw installOutcome
      return installOutcome
    }
    if (operation === "set-bundle-enabled") {
      return { changed: true, application: "applied", stage: "enable", target: "@test/bundle", enabled: false }
    }
    if (operation === "market-search") {
      marketSearchCalls.push(args.query as Record<string, unknown>)
      return marketSearchResponder?.(args.query as Record<string, unknown>)
    }
    if (operation === "market-detail") return { status: "found", origin: "readme", markdown: "# Plugin detail" }
    if (operation === "registries") {
      return {
        registries: {
          registry: null,
          fallbackRegistries: ["https://registry.npmmirror.com/"],
          resolved: "https://registry.npmjs.org/",
        },
      }
    }
    if (operation === "registries-probe") {
      return { registry: "https://registry.npmmirror.com/", probed: ["https://registry.npmjs.org/", "https://registry.npmmirror.com/"] }
    }
    return {}
  },
  pluginEvents: (_onEvent: (event?: string, data?: unknown) => void, signal?: AbortSignal) => {
    if (signal) eventSignals.push(signal)
    return new Promise<void>((resolve) => {
      signal?.addEventListener("abort", () => resolve(), { once: true })
    })
  },
}

const localizedText = (value: unknown, locale: string) => {
  if (typeof value === "string") return value
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>
    if (typeof record[locale] === "string") return record[locale]
    if (typeof record.en === "string") return record.en
  }
  return undefined
}

if (process.env.OCTO_M15_UI_TEST) {
  mock.module("@/utils/runtime-composition", () => ({
    localizedText,
    useRuntimeComposition: () => fakeRuntime,
  }))
  mock.module("@/context/language", () => ({
    useLanguage: () => ({
      locale: () => "en",
      t: (key: string, params?: Record<string, string | number>) =>
        params ? `${key}:${Object.values(params).join(",")}` : key,
    }),
  }))
  mock.module("@/context/platform", () => ({
    usePlatform: () => ({ openDirectoryPickerDialog: async () => undefined }),
  }))
  mock.module("@/hooks/use-project-dir", () => ({
    useProjectDir: () => () => "/workspace",
  }))
  mock.module("@opencode-ai/ui/toast", () => ({
    showToast: (options: unknown) => toastCalls.push(options),
  }))
  mock.module("@opencode-ai/ui/markdown", () => ({
    Markdown: (props: { text: string }) => <div data-markdown>{props.text}</div>,
  }))
  mock.module("@opencode-ai/ui/button", () => ({
    Button: (props: {
      children?: JSX.Element
      disabled?: boolean
      onClick?: () => void
    }) => (
      <button type="button" disabled={props.disabled} onClick={() => props.onClick?.()}>
        {props.children}
      </button>
    ),
  }))
  mock.module("@opencode-ai/ui/switch", () => ({
    Switch: (props: {
      children?: JSX.Element
      checked?: boolean
      disabled?: boolean
      onChange?: () => void
    }) => (
      <label>
        <input
          type="checkbox"
          data-slot="switch-input"
          checked={props.checked}
          disabled={props.disabled}
          onChange={() => props.onChange?.()}
        />
        {props.children}
      </label>
    ),
  }))
}

const { SettingsPlugins } = await import("./settings-plugins")

afterEach(() => {
  pluginCalls.length = 0
  toastCalls.length = 0
  eventSignals.length = 0
  inspectMode = "immediate"
  pendingInspections.length = 0
  clearPluginInstallState("/workspace")
  installOutcome = { application: "applied" as const, target: "@test/plugin", bundle: "@test/plugin", version: "1.0.0" }
  marketIndexes = indexes
  marketSearchCalls.length = 0
  marketSearchResponder = undefined
  responseDelayMs = 0
  localStorage.clear()
})

async function mountSettings(props: Record<string, unknown> = {}) {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(SettingsPlugins, props), root)
  const until = async (ready: () => boolean) => {
    for (let attempt = 0; attempt < 150 && !ready(); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  await until(() => root.querySelector("[data-settings-plugins]") !== null)
  return { root, dispose: () => (dispose(), root.remove()), until }
}

const buttonNamed = (root: HTMLElement, key: string) =>
  [...root.querySelectorAll("button")].find((button) => button.textContent?.trim() === key) as HTMLButtonElement | undefined

/** Drive the manual install form through pre-check and confirmation. */
async function installThroughForm(root: HTMLElement, until: (ready: () => boolean) => Promise<void>, spec: string) {
  buttonNamed(root, "settings.plugins.add")!.click()
  await until(() => root.querySelector('input[placeholder="settings.plugins.manual.placeholder"]') !== null)
  const input = root.querySelector('input[placeholder="settings.plugins.manual.placeholder"]') as HTMLInputElement
  input.value = spec
  input.dispatchEvent(new Event("input", { bubbles: true }))
  await until(() => buttonNamed(root, "settings.plugins.manual.inspect")?.disabled === false)
  buttonNamed(root, "settings.plugins.manual.inspect")!.click()
  await until(() => buttonNamed(root, "settings.plugins.inspect.confirm") !== null)
  buttonNamed(root, "settings.plugins.inspect.confirm")!.click()
}

describe("M15 plugin settings", () => {
  const skip = process.env.OCTO_M15_UI_TEST ? test : test.skip

  skip("renders installed bundles, rows and the protected Octo extension", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(SettingsPlugins, {}), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-settings-plugins]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      for (let attempt = 0; attempt < 80 && !root.textContent?.includes("Test Bundle"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.textContent).toContain("Test Bundle")
      expect(root.textContent).toContain("A test bundle")
      expect(root.textContent).toContain("Octo Runtime")
      expect(root.querySelectorAll('input[data-slot="switch-input"]:disabled').length).toBe(1)
      expect(eventSignals.length).toBe(1)
      expect(eventSignals[0].aborted).toBe(false)
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("toggles an installed bundle through the runtime operation", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(SettingsPlugins, {}), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.textContent?.includes("Test Bundle"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const switches = root.querySelectorAll('input[data-slot="switch-input"]')
      expect(switches.length).toBeGreaterThan(0)
      ;(switches[0] as HTMLInputElement).click()
      for (let attempt = 0; attempt < 80 && !pluginCalls.some((call) => call.operation === "set-bundle-enabled"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const toggle = pluginCalls.find((call) => call.operation === "set-bundle-enabled")
      expect(toggle?.args).toMatchObject({ name: "@test/bundle", enabled: false })
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("shows plugin usage guidance and the row load diagnostic after expanding", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(SettingsPlugins, {}), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.textContent?.includes("Test Bundle"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const rows = [...root.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("settings.plugins.rows"),
      ) as HTMLButtonElement | undefined
      expect(rows).toBeDefined()
      rows!.click()
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-plugin-usage]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-plugin-usage]")?.textContent).toContain("settings.plugins.usage.command")
      expect(root.querySelector("[data-plugin-usage]")?.textContent).toContain("settings.plugins.usage.tool")
      expect(root.querySelector("[data-plugin-usage]")?.textContent).toContain("settings.plugins.usage.none")
      expect(root.querySelector("[data-plugin-row-diagnostic]")?.textContent).toContain("test load failure")
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("opens the manual install form prefilled from a plugin market result", async () => {
    requestPluginInstall({ spec: "@example/plugin@1.0.0", registry: "https://registry.example" })
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(SettingsPlugins, {}), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector('[data-settings-plugins]'); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const spec = root.querySelector(
        'input[placeholder="settings.plugins.manual.placeholder"]',
      ) as HTMLInputElement | null
      const registry = root.querySelector(
        'input[placeholder="settings.plugins.manual.registry"]',
      ) as HTMLInputElement | null
      expect(spec?.value).toBe("@example/plugin@1.0.0")
      expect(registry?.value).toBe("https://registry.example")
    } finally {
      clearPluginInstallIntent()
      dispose()
      root.remove()
    }
  })

  skip("resumes a pending install after the settings dialog reopens", async () => {
    setPluginInstallState("/workspace", {
      directory: "/workspace",
      requestId: "req-1",
      spec: "@test/plugin@1.0.0",
      phase: "installing",
      pending: true,
      logs: "",
    })
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(SettingsPlugins, {}), root)
    try {
      for (let attempt = 0; attempt < 80 && !pluginCalls.some((call) => call.operation === "wait-install"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const wait = pluginCalls.find((call) => call.operation === "wait-install")
      expect(wait?.args.requestId).toBe("req-1")
      for (let attempt = 0; attempt < 80 && !root.textContent?.includes("settings.plugins.install.unknown"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.textContent).toContain("settings.plugins.install.unknown")
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("opens on the discover tab when requested by the caller", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(SettingsPlugins, { initialTab: "discover" }), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.textContent?.includes("settings.plugins.discover.sources"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      for (let attempt = 0; attempt < 80 && !root.textContent?.includes("settings.plugins.discover.empty"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.textContent).toContain("settings.plugins.discover.sources")
      expect(root.textContent).toContain("settings.plugins.discover.empty")
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("does not let an inspection from A install after the source changes to B", async () => {
    inspectMode = "manual"
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(SettingsPlugins, {}), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-settings-plugins]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const add = [...root.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("settings.plugins.add"),
      )
      expect(add).toBeDefined()
      add!.click()
      for (let attempt = 0; attempt < 80 && !root.querySelector('input[placeholder="settings.plugins.manual.placeholder"]'); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const specInput = root.querySelector(
        'input[placeholder="settings.plugins.manual.placeholder"]',
      ) as HTMLInputElement
      const setInput = (value: string) => {
        specInput.value = value
        specInput.dispatchEvent(new Event("input", { bubbles: true }))
      }
      const inspectButton = () =>
        [...root.querySelectorAll("button")].find((button) =>
          button.textContent?.includes("settings.plugins.manual.inspect"),
        )

      setInput("@test/a@1.0.0")
      inspectButton()!.click()
      for (let attempt = 0; attempt < 80 && pendingInspections.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(pendingInspections).toHaveLength(1)

      setInput("@test/b@1.0.0")
      pendingInspections.shift()!.resolve({
        status: "accepted",
        kind: "registry",
        name: "@test/a",
        version: "1.0.0",
        bundle: true,
        registry: null,
      })
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(
        [...root.querySelectorAll("button")].some((button) =>
          button.textContent?.includes("settings.plugins.inspect.confirm"),
        ),
      ).toBe(false)
      expect(pluginCalls.some((call) => call.operation === "install")).toBe(false)

      inspectButton()!.click()
      for (let attempt = 0; attempt < 80 && pendingInspections.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(pendingInspections[0]?.spec).toBe("@test/b@1.0.0")
      pendingInspections.shift()!.resolve({
        status: "accepted",
        kind: "registry",
        name: "@test/b",
        version: "1.0.0",
        bundle: true,
        registry: null,
      })
      for (let attempt = 0; attempt < 80 && !root.textContent?.includes("settings.plugins.inspect.confirm"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const confirm = [...root.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("settings.plugins.inspect.confirm"),
      )
      expect(confirm).toBeDefined()
      confirm!.click()
      confirm!.click()
      for (let attempt = 0; attempt < 80 && !pluginCalls.some((call) => call.operation === "install"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const installs = pluginCalls.filter((call) => call.operation === "install")
      expect(installs).toHaveLength(1)
      expect(installs[0].args.spec).toBe("@test/b@1.0.0")
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("starts installs from the fastest public registry unless the user picks a source", async () => {
    const mounted = await mountSettings()
    try {
      buttonNamed(mounted.root, "settings.plugins.add")!.click()
      await mounted.until(() => mounted.root.querySelector("[data-plugin-registry]") !== null)
      const select = mounted.root.querySelector("[data-plugin-registry]") as HTMLSelectElement
      // Automatic by default, labelled with the probe's winner; pnpm's own and the mirror are offered.
      expect(select.value).toBe("auto")
      expect(select.textContent).toContain("settings.plugins.registry.mirror")
      expect(select.textContent).toContain("settings.plugins.registry.pnpm")
      expect([...select.options].map((option) => option.value)).toEqual([
        "auto",
        "pnpm",
        "https://registry.npmmirror.com/",
        "custom",
      ])
      expect(mounted.root.querySelector("[data-plugin-registry-custom]")).toBeNull()

      select.value = "custom"
      select.dispatchEvent(new Event("change", { bubbles: true }))
      await mounted.until(() => mounted.root.querySelector("[data-plugin-registry-custom]") !== null)
      expect(localStorage.getItem("octo.plugins.registry")).toBe("custom")
    } finally {
      mounted.dispose()
    }
  })

  skip("explains a failed install and retries with the held-back scripts approved", async () => {
    installOutcome = {
      changed: false,
      application: "failed",
      stage: "install",
      target: "@test/plugin",
      pendingBuilds: ["acme-native"],
      packageResult: { exitCode: 1, output: "ignored build scripts: acme-native", truncated: false, logPath: "/x", kind: "build-blocked" },
    }
    const mounted = await mountSettings()
    try {
      await installThroughForm(mounted.root, mounted.until, "@test/plugin")
      await mounted.until(() => mounted.root.querySelector("[data-plugin-install-failure]") !== null)
      expect(mounted.root.querySelector("[data-plugin-install-failure]")?.textContent).toContain(
        "settings.plugins.install.failure.build-blocked",
      )
      expect(buttonNamed(mounted.root, "settings.plugins.install.failure.useMirror")).toBeUndefined()

      installOutcome = { changed: true, application: "applied", stage: "install", target: "@test/plugin", bundle: "@test/plugin" }
      // The actions stay disabled until the failed run has settled and the lists refreshed.
      const approve = () => buttonNamed(mounted.root, "settings.plugins.install.failure.approveBuilds")
      await mounted.until(() => approve()?.disabled === false)
      approve()!.click()
      await mounted.until(() => pluginCalls.filter((call) => call.operation === "install").length === 2)
      expect(pluginCalls.filter((call) => call.operation === "install")[1].args).toMatchObject({
        spec: "@test/plugin",
        approvedBuilds: ["acme-native"],
      })
    } finally {
      mounted.dispose()
    }
  })

  skip("offers the China mirror when the registry could not be reached", async () => {
    installOutcome = {
      changed: false,
      application: "failed",
      stage: "install",
      target: "@test/plugin",
      failedAt: "registry",
      registries: ["https://registry.npmjs.org/"],
      packageResult: { exitCode: 1, output: "ETIMEDOUT", truncated: false, logPath: "/x", kind: "network" },
    }
    const mounted = await mountSettings()
    try {
      await installThroughForm(mounted.root, mounted.until, "@test/plugin")
      await mounted.until(() => mounted.root.querySelector("[data-plugin-install-failure]") !== null)
      expect(mounted.root.querySelector("[data-plugin-install-failure]")?.textContent).toContain(
        "settings.plugins.install.failure.network",
      )
      expect(buttonNamed(mounted.root, "settings.plugins.install.failure.changeRegistry")).toBeDefined()

      installOutcome = { changed: true, application: "applied", stage: "install", target: "@test/plugin", bundle: "@test/plugin" }
      const mirror = () => buttonNamed(mounted.root, "settings.plugins.install.failure.useMirror")
      await mounted.until(() => mirror()?.disabled === false)
      mirror()!.click()
      await mounted.until(() => pluginCalls.filter((call) => call.operation === "install").length === 2)
      expect(pluginCalls.filter((call) => call.operation === "install")[1].args.registry).toBe("https://registry.npmmirror.com/")
    } finally {
      mounted.dispose()
    }
  })

  skip("filters, sorts and pages the market with DSH's query", async () => {
    marketIndexes = { indexes: [{ url: "https://market.test/index.json", title: "Test Market" }] }
    marketSearchResponder = (query) =>
      query.offset === 0
        ? marketPage([marketEntry("octo-git-tools", ["beta"], "git"), marketEntry("octo-docs-tools", [], "docs")], 3, 2)
        : marketPage([marketEntry("octo-git-beta", ["beta"], "git", "2.0.0-rc.1")], 3, null)
    const mounted = await mountSettings({ initialTab: "discover" })
    try {
      // The first index is selected on its own and searched at once.
      await mounted.until(() => marketSearchCalls.length === 1 && mounted.root.querySelector("[data-market-categories]") !== null)
      expect(marketSearchCalls[0]).toMatchObject({ sort: { kind: "relevance" }, offset: 0, limit: 50 })

      // A category chip and a label chip narrow the query; the pages continue the first document.
      ;([...mounted.root.querySelectorAll("[data-market-categories] button")].find((button) => button.textContent === "Git") as HTMLElement).click()
      await mounted.until(() => marketSearchCalls.length === 2)
      expect(marketSearchCalls[1]).toMatchObject({ category: "git", offset: 0 })
      ;([...mounted.root.querySelectorAll("[data-market-labels] button")].find((button) => button.textContent === "Beta") as HTMLElement).click()
      await mounted.until(() => marketSearchCalls.length === 3)
      expect(marketSearchCalls[2]).toMatchObject({ category: "git", labels: ["beta"] })
      buttonNamed(mounted.root, "settings.plugins.discover.showMore")!.click()
      await mounted.until(() => marketSearchCalls.length === 4)
      expect(marketSearchCalls[3]).toMatchObject({ offset: 2, fetchedAt: 1700000000 })
      await mounted.until(() => mounted.root.querySelectorAll("[data-market-version]").length > 0)

      // Sorting by publish date asks DSH for it, and a later page's entry stays in the list.
      const sort = mounted.root.querySelector("[data-market-sort]") as HTMLSelectElement
      sort.value = "published-desc"
      sort.dispatchEvent(new Event("change", { bubbles: true }))
      await mounted.until(() => marketSearchCalls.length === 5)
      expect(marketSearchCalls[4]).toMatchObject({ sort: { kind: "published", direction: "desc" }, offset: 0 })
      // A new sort starts over from the first page.
      await mounted.until(() => marketSearchCalls.length === 5)
      expect(mounted.root.textContent).not.toContain("octo-git-beta")
    } finally {
      mounted.dispose()
    }
  })

  skip("shows a market entry's detail document and version marks", async () => {
    marketIndexes = { indexes: [{ url: "https://market.test/index.json", title: "Test Market" }] }
    marketSearchResponder = () =>
      marketPage([{ ...marketEntry("octo-git-tools", ["beta"], "git"), versions: [
        { version: "1.0.0", publishTimestamp: 1700000000, install: { spec: "octo-git-tools" }, compatibility: { compatible: true }, update: false },
        { version: "2.0.0-rc.1", publishTimestamp: 1700000100, install: { spec: "octo-git-tools@2.0.0-rc.1" }, compatibility: { compatible: true }, update: false },
      ] }], 1, null)
    const mounted = await mountSettings({ initialTab: "discover" })
    try {
      await mounted.until(() => mounted.root.querySelector("[data-market-entry]") !== null)
      ;(mounted.root.querySelector("[data-market-entry]") as HTMLElement).click()
      await mounted.until(() => mounted.root.querySelector("[data-markdown]") !== null)
      expect(mounted.root.querySelector("[data-markdown]")?.textContent).toBe("# Plugin detail")
      // Newest first, the prerelease marked, and installable on its own row.
      const versions = [...mounted.root.querySelectorAll("[data-market-version]")]
      expect(versions.map((node) => node.getAttribute("data-market-version"))).toEqual(["2.0.0-rc.1", "1.0.0"])
      expect(versions[0].querySelector("[data-market-prerelease]")?.textContent).toContain("settings.plugins.discover.prerelease")
      expect([...versions[0].querySelectorAll("button")].some((button) => button.textContent?.trim() === "settings.plugins.install")).toBe(true)
    } finally {
      mounted.dispose()
    }
  })

  skip("never re-suspends the boundary above it while its own data loads", async () => {
    // The app root wraps everything in one <Suspense> whose fallback is the
    // full-window Splash. Reading a resource accessor in this panel's JSX used
    // to re-suspend it, so the session behind the settings dialog went white
    // whenever the panel mounted, switched tabs or opened a sub-panel.
    responseDelayMs = 30
    marketIndexes = { indexes: [{ url: "https://market.test/index.json", title: "Test Market" }] }
    marketSearchResponder = () => marketPage([marketEntry("octo-git-tools", ["beta"], "git")], 1, null)
    const root = document.createElement("div")
    document.body.appendChild(root)
    let flashes = 0
    const watch = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (root.querySelector("[data-suspense-fallback]")) flashes += 1
        }, 5)
        setTimeout(() => {
          clearInterval(timer)
          resolve()
        }, ms)
      })
    const dispose = render(
      () =>
        createComponent(Suspense, {
          fallback: <div data-suspense-fallback>app splash</div>,
          get children() {
            return createComponent(SettingsPlugins, {})
          },
        }),
      root,
    )
    try {
      const tabButton = (key: string) =>
        [...root.querySelectorAll("button")].find((button) => button.textContent?.trim() === key) as HTMLButtonElement
      await watch(200)
      tabButton("settings.plugins.tab.discover").click()
      await watch(200)
      tabButton("settings.plugins.tab.installed").click()
      tabButton("settings.plugins.rows").click()
      await watch(150)
      const configure = [...root.querySelectorAll("button")].find((button) => button.textContent?.trim() === "settings.plugins.config.action")
      configure!.click()
      await watch(200)
      tabButton("settings.plugins.add").click()
      await watch(200)
      expect(flashes).toBe(0)
    } finally {
      dispose()
      root.remove()
    }
  })
})
