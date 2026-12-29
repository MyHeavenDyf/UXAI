import { afterEach, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, type JSX } from "solid-js"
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

const fakeRuntime = {
  plugins: async (operation: string, args: Record<string, unknown> = {}) => {
    pluginCalls.push({ operation, args })
    if (operation === "list-bundles") return bundles
    if (operation === "list-plugins") return plugins
    if (operation === "market-list-indexes") return indexes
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
      return { application: "applied", target: String(args.spec ?? ""), bundle: null }
    }
    if (operation === "set-bundle-enabled") {
      return { changed: true, application: "applied", stage: "enable", target: "@test/bundle", enabled: false }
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
})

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
})
