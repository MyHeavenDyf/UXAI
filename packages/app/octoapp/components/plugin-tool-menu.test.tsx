import { beforeEach, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import type { PluginToolSelection } from "@/utils/plugin-tool-intent"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "plugin-tool-menu-test",
  setup(build) {
    build.onLoad({ filter: /plugin-tool-menu\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string") {
        throw new Error("Solid component could not be compiled")
      }
      return { contents: result.code, loader: "ts" }
    })
  },
})

let sessionToolsResult:
  | { live: boolean; tools?: string[]; sources?: Record<string, { kind: "mcp"; server: string } | { kind: "builtin" }> }
  | Error = {
  live: true,
  tools: ["plugin_tool_a", "plugin_tool_b"],
}
let sessionToolsCalls = 0
let pluginStatus: {
  plugins: Array<{ moduleName: string; enabled: boolean; fiberPhase: string; diagnostic?: string }>
  bundles: Array<{ name: string; error?: { code: string; diagnostic?: string } }>
} = { plugins: [], bundles: [] }

if (process.env.OCTO_M15_PLUGIN_TOOLS_UI_TEST) {
  mock.module("@opencode-ai/ui/icon", () => ({ Icon: () => null }))
  mock.module("@/context/language", () => ({
    useLanguage: () => ({
      t: (key: string, params?: Record<string, unknown>) =>
        params === undefined ? key : `${key}:${Object.values(params).join(",")}`,
    }),
  }))
  mock.module("@/utils/runtime-composition", () => ({
    useRuntimeComposition: () => ({
      sessionTools: async () => {
        sessionToolsCalls += 1
        if (sessionToolsResult instanceof Error) throw sessionToolsResult
        return sessionToolsResult
      },
      plugins: async (operation: string) =>
        operation === "list-plugins" ? { plugins: pluginStatus.plugins } : { bundles: pluginStatus.bundles },
      pluginEvents: async (_onEvent: unknown, signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          signal?.addEventListener("abort", () => resolve(), { once: true })
        }),
    }),
  }))
}

const { PluginToolMenu, PluginToolChip } = await import("./plugin-tool-menu")
const describeM15 = process.env.OCTO_M15_PLUGIN_TOOLS_UI_TEST ? describe : describe.skip

const waitFor = async (check: () => boolean, timeout = 3000) => {
  const deadline = Date.now() + timeout
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  return check()
}

const mountMenu = () => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const [active, setActive] = createSignal(false)
  const [selection, setSelection] = createSignal<PluginToolSelection | null>(null)
  let manageCalls = 0
  const pluginTabs: Array<string | undefined> = []
  const dispose = render(
    () =>
      createComponent(PluginToolMenu, {
        sessionId: "ses-1",
        get selection() {
          return selection()
        },
        get active() {
          return active()
        },
        onToggle: () => setActive((value) => !value),
        onSelect: (next) => setSelection(next),
        onClear: () => setSelection(null),
        onOpenPlugins: (tab) => {
          manageCalls += 1
          pluginTabs.push(tab)
        },
      }),
    root,
  )
  return { root, dispose, selection, manageCalls: () => manageCalls, pluginTabs: () => pluginTabs }
}

beforeEach(() => {
  sessionToolsCalls = 0
  sessionToolsResult = { live: true, tools: ["plugin_tool_a", "plugin_tool_b"] }
  pluginStatus = { plugins: [], bundles: [] }
})

describeM15("M15 T2.2 plugin tool menu", () => {
  test("shows the source the runtime reports for each tool", async () => {
    sessionToolsResult = {
      live: true,
      tools: ["mcp__uxr-tool__echo", "read"],
      sources: {
        "mcp__uxr-tool__echo": { kind: "mcp", server: "uxr-tool" },
        read: { kind: "builtin" },
      },
    }
    const mounted = mountMenu()
    try {
      ;(mounted.root.querySelector("[data-plugin-tool-menu]") as HTMLButtonElement).click()
      expect(await waitFor(() => mounted.root.querySelectorAll("[data-plugin-tool-option]").length === 2)).toBe(true)
      const text = mounted.root.textContent ?? ""
      expect(text).toContain("prompt.plugins.tools.sourceMcp:uxr-tool")
      expect(text).toContain("prompt.plugins.tools.sourceBuiltin")
      expect(text).not.toContain("prompt.plugins.tools.sourceUnknown")
    } finally {
      mounted.dispose()
    }
  })

  test("lists the current session tools, labels unknown sources and selects one", async () => {
    const mounted = mountMenu()
    try {
      expect(mounted.root.querySelector("[data-plugin-tool-menu]")).not.toBeNull()
      ;(mounted.root.querySelector("[data-plugin-tool-menu]") as HTMLButtonElement).click()
      expect(await waitFor(() => mounted.root.querySelectorAll("[data-plugin-tool-option]").length === 2)).toBe(true)
      expect(sessionToolsCalls).toBe(1)
      expect(mounted.root.querySelector('[data-plugin-tool-option="plugin_tool_a"]')?.textContent).toContain(
        "prompt.plugins.tools.sourceUnknown",
      )
      ;(mounted.root.querySelector('[data-plugin-tool-option="plugin_tool_a"]') as HTMLButtonElement).click()
      expect(mounted.selection()?.name).toBe("plugin_tool_a")
      expect(mounted.root.querySelector("[data-plugin-tool-option]")).toBeNull()
    } finally {
      mounted.dispose()
      mounted.root.remove()
    }
  })

  test("shows the native error and still offers plugin management", async () => {
    sessionToolsResult = new Error("runtime offline")
    const mounted = mountMenu()
    try {
      ;(mounted.root.querySelector("[data-plugin-tool-menu]") as HTMLButtonElement).click()
      expect(await waitFor(() => mounted.root.querySelector("[data-plugin-tools-error]") !== null)).toBe(true)
      expect(mounted.root.querySelector("[data-plugin-tools-error]")?.textContent).toContain("runtime offline")
      ;(mounted.root.querySelector("[data-plugin-tools-manage]") as HTMLButtonElement).click()
      expect(mounted.manageCalls()).toBe(1)
    } finally {
      mounted.dispose()
      mounted.root.remove()
    }
  })

  test("shows an explicit empty state instead of an empty menu", async () => {
    sessionToolsResult = { live: true, tools: [] }
    const mounted = mountMenu()
    try {
      ;(mounted.root.querySelector("[data-plugin-tool-menu]") as HTMLButtonElement).click()
      expect(await waitFor(() => mounted.root.querySelector("[data-plugin-tools-empty]") !== null)).toBe(true)
    } finally {
      mounted.dispose()
      mounted.root.remove()
    }
  })

  test("guides to plugin settings discovery when the session lacks plugin_market", async () => {
    const mounted = mountMenu()
    try {
      ;(mounted.root.querySelector("[data-plugin-tool-menu]") as HTMLButtonElement).click()
      expect(await waitFor(() => mounted.root.querySelector("[data-plugin-market-discover]") !== null)).toBe(true)
      expect(mounted.root.querySelector("[data-plugin-market-missing]")).not.toBeNull()
      ;(mounted.root.querySelector("[data-plugin-market-discover]") as HTMLButtonElement).click()
      expect(mounted.pluginTabs()).toEqual(["discover"])
    } finally {
      mounted.dispose()
      mounted.root.remove()
    }
  })

  test("explains missing tools using the native plugin load and enable state", async () => {
    sessionToolsResult = { live: true, tools: [] }
    pluginStatus = {
      plugins: [
        {
          moduleName: "@test/failed",
          enabled: false,
          fiberPhase: "failed",
          diagnostic: "provider authentication failed",
        },
        { moduleName: "@test/disabled", enabled: false, fiberPhase: "active" },
      ],
      bundles: [
        {
          name: "@test/broken-bundle",
          error: { code: "load-failed", diagnostic: "connection refused" },
        },
      ],
    }
    const mounted = mountMenu()
    try {
      ;(mounted.root.querySelector("[data-plugin-tool-menu]") as HTMLButtonElement).click()
      expect(await waitFor(() => mounted.root.querySelector("[data-plugin-tools-reasons]") !== null)).toBe(true)
      const reasons = mounted.root.querySelector("[data-plugin-tools-reasons]")?.textContent ?? ""
      expect(reasons).toContain("prompt.plugins.tools.failed")
      expect(reasons).toContain("@test/failed")
      expect(reasons).toContain("provider authentication failed")
      expect(reasons).toContain("prompt.plugins.tools.disabled")
      expect(reasons).toContain("prompt.plugins.tools.bundleErrors")
      expect(reasons).toContain("@test/broken-bundle")
      expect(reasons).toContain("connection refused")
    } finally {
      mounted.dispose()
      mounted.root.remove()
    }
  })

  test("the selected intent chip can be removed", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    let cleared = false
    const dispose = render(
      () =>
        createComponent(PluginToolChip, {
          selection: { name: "plugin_tool_a" },
          onClear: () => {
            cleared = true
          },
        }),
      root,
    )
    try {
      expect(root.querySelector("[data-plugin-tool-chip]")?.textContent).toContain("plugin_tool_a")
      ;(root.querySelector("[data-plugin-tool-clear]") as HTMLButtonElement).click()
      expect(cleared).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })
})
