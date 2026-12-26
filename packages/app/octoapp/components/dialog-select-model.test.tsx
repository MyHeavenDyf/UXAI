import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"

// Run separately with --conditions=browser --preload ./happydom.ts.
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "model-selector-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({
      contents: `export default ${JSON.stringify(args.path)}`,
      loader: "js",
    }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { ModelSelectorPopover, ModelTriggerLabel } = await import("./dialog-select-model")
const language = await import("@/context/language")
const i18n = await import("@opencode-ai/ui/context/i18n")

async function selector(input: { available?: boolean; enabled?: boolean; provider?: string; label?: string } = {}) {
  const [state, setState] = createStore({ providerID: "provider", modelID: "manual" })
  const selections: unknown[] = []
  const model = {
    autoEnabled: () => input.enabled !== false,
    autoLabel: () => input.label ?? "自动 (Manual)",
    autoAvailable: () => input.available !== false,
    current: () => ({
      id: state.modelID,
      name: state.modelID === "auto" ? (input.label ?? "自动 (Manual)") : "Manual",
      provider: { id: state.providerID, name: "Provider" },
    }),
    list: () => [
      {
        id: "manual",
        name: "Manual",
        provider: { id: "provider", name: "Provider" },
        limit: {},
        capabilities: { reasoning: false, input: {} },
      },
    ],
    visible: () => true,
    set: (item: { providerID: string; modelID: string }) => setState(item),
    variant: { list: () => [], current: () => undefined },
  } as unknown as NonNullable<Parameters<typeof ModelSelectorPopover>[0]["model"]>
  const spies = [
    spyOn(language, "useLanguage").mockReturnValue({ t: (key: string) => key } as ReturnType<
      typeof language.useLanguage
    >),
    spyOn(i18n, "useI18n").mockReturnValue({ t: (key: string) => key } as ReturnType<typeof i18n.useI18n>),
  ]
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(ModelSelectorPopover, {
        model,
        provider: input.provider,
        triggerAs: "button",
        triggerProps: { "aria-label": "select model" },
        onModelSelect: (item) => selections.push(item),
        get children() {
          return createComponent(ModelTriggerLabel, { model })
        },
      }),
    container,
  )
  container.querySelector<HTMLButtonElement>("button")!.click()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const menu = document.querySelector('[data-component="model-selector-menu"]')!
  expect(menu.textContent).not.toContain("自动")
  const openModels = async () => {
    menu.querySelector<HTMLButtonElement>('[data-slot="model-selector-row"]')!.click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    return document.querySelector('[data-component="model-selector-submenu"][data-kind="model"]')!
  }
  return {
    state,
    selections,
    container,
    openModels,
    dispose() {
      dispose()
      container.remove()
      spies.forEach((spy) => spy.mockRestore())
    },
  }
}

test("shared Insight/Design selector selects Auto in the model submenu and returns to manual", async () => {
  const view = await selector()
  try {
    const submenu = await view.openModels()
    const auto = submenu.querySelector<HTMLButtonElement>('button[data-slot="model-selector-option"]')!
    expect(auto.hidden).toBe(true)
    expect(submenu.querySelector('[role="separator"]')?.hasAttribute("hidden")).toBe(true)
    expect(auto.querySelector("span")!.textContent).toBe("自动 (Manual)")
    const subtitle = auto.querySelector<HTMLSpanElement>('[data-slot="model-selector-option-subtitle"]')!
    expect(subtitle.textContent).toBe("根据状态自动匹配模型")
    expect(subtitle.style.fontSize).toBe("12px")
    expect(subtitle.style.color.replaceAll(" ", "")).toBe("rgba(0,0,0,0.6)")
    expect(auto.hasAttribute("title")).toBe(false)
    expect(
      submenu.querySelector('[data-slot="model-status-toolbar"]')!.compareDocumentPosition(auto) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(auto.nextElementSibling?.getAttribute("role")).toBe("separator")
    expect(
      auto.compareDocumentPosition(submenu.querySelector('[data-component="list"]')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    auto.click()
    expect(view.state).toEqual({ providerID: "auto", modelID: "auto" })
    expect(view.selections).toEqual([{ providerId: "auto", modelId: "auto", isExternal: false }])
    expect(view.container.textContent).toBe("自动 (Manual)")
    const reopened = await view.openModels()
    expect(reopened.querySelector('[aria-pressed="true"] [data-slot="model-selector-check"]')).not.toBeNull()
    reopened.querySelector<HTMLButtonElement>('[data-slot="list-item"]')!.click()
    expect(view.state).toEqual({ providerID: "provider", modelID: "manual" })
    expect(view.container.textContent).toBe("Manual")
  } finally {
    view.dispose()
  }
})

test("Auto stays plain until a real model is confirmed", async () => {
  const view = await selector({ label: "自动" })
  try {
    const submenu = await view.openModels()
    const auto = submenu.querySelector<HTMLButtonElement>('button[data-slot="model-selector-option"]')!
    expect(auto.querySelector("span")!.textContent).toBe("自动")
    expect(auto.textContent).toContain("根据状态自动匹配模型")
    auto.click()
    expect(view.container.textContent).toBe("自动")
  } finally {
    view.dispose()
  }
})

test("Auto is visible but disabled without selectable models", async () => {
  const view = await selector({ available: false })
  try {
    const auto = (await view.openModels()).querySelector<HTMLButtonElement>(
      'button[data-slot="model-selector-option"]',
    )!
    expect(auto.disabled).toBe(true)
    expect(auto.hasAttribute("title")).toBe(false)
    expect(auto.textContent).toContain("根据状态自动匹配模型")
    auto.click()
    expect(view.state.modelID).toBe("manual")
    expect(view.selections).toEqual([])
  } finally {
    view.dispose()
  }
})

test.each([{ enabled: false }, { provider: "provider" }])(
  "Auto respects feature flag and provider-only selectors: %j",
  async (input) => {
    const view = await selector(input)
    try {
      expect((await view.openModels()).textContent).not.toContain("自动")
    } finally {
      view.dispose()
    }
  },
)

const modelStatusContext = await import("@/context/model-status")
const globalSDKContext = await import("@/context/global-sdk")
const projectDirHook = await import("@/hooks/use-project-dir")
const router = await import("@solidjs/router")

test.each(["insight", "make"])(
  "%s health indicators use the same selected project directory as messages",
  async (page) => {
    const [state, setState] = createStore({ directory: "/project-a", pathname: `/${page}` })
    const scopes: Array<string | undefined> = []
    const spies = [
      spyOn(globalSDKContext, "useGlobalSDK").mockReturnValue({
        connected: true,
        event: { listen: () => () => {} },
        createClient(options: { directory?: string }) {
          scopes.push(options.directory)
          return { modelStatus: { list: async () => ({ data: { models: [], sequence: 0, enabled: true } }) } }
        },
      } as unknown as ReturnType<typeof globalSDKContext.useGlobalSDK>),
      spyOn(projectDirHook, "useProjectDir").mockReturnValue(() => state.directory),
      spyOn(router, "useLocation").mockReturnValue({
        get pathname() {
          return state.pathname
        },
      } as ReturnType<typeof router.useLocation>),
      spyOn(router, "useParams").mockReturnValue({ dir: btoa("/legacy-project") }),
    ]
    const container = document.createElement("div")
    document.body.append(container)
    const dispose = render(() => createComponent(modelStatusContext.ModelStatusProvider, { children: "" }), container)
    try {
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(scopes).toContain("/project-a")
      expect(scopes).not.toContain("/legacy-project")
      setState("directory", "/project-b")
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(scopes.at(-1)).toBe("/project-b")
      setState("pathname", "/session")
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(scopes.at(-1)).toBe("/legacy-project")
    } finally {
      dispose()
      container.remove()
      spies.forEach((spy) => spy.mockRestore())
    }
  },
)
