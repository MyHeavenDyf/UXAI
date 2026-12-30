import { afterEach, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, type JSX } from "solid-js"
import { render } from "solid-js/web"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "plugin-config-panel-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const calls: Array<{ operation: string; args: Record<string, unknown> }> = []
let rejectNext = ""
const envelope = {
  uid: 34,
  refs: {
    "3": { type: "string", meta: { default: "x", volatile: true } },
    "9": { type: "number", meta: { min: 1, max: 9, default: 2, volatile: true } },
    "12": { type: "boolean", meta: { default: false, volatile: true } },
    "15": { type: "const", meta: { required: true }, value: "a" },
    "17": { type: "const", meta: { required: true }, value: "b" },
    "19": { type: "union", meta: { default: "a", volatile: true }, list: [15, 17] },
    "20": { type: "string", meta: {} },
    "23": { type: "array", meta: { default: [], volatile: true }, inner: 20 },
    "34": { type: "object", meta: { default: {} }, dict: { name: 3, n: 9, b: 12, e: 19, arr: 23 } },
  },
}
const formValue = { name: "x", n: 2, b: false, e: "a", arr: [] as string[] }

const fakeRuntime = {
  plugins: async (operation: string, args: Record<string, unknown> = {}) => {
    calls.push({ operation, args })
    if (rejectNext === operation) {
      rejectNext = ""
      throw new Error("refused by DSH")
    }
    if (operation === "config-forms") {
      return {
        writable: true,
        forms: [{ ns: "row-1", autoGenerate: true, schema: envelope, value: formValue, revision: 7, secrets: [] }],
      }
    }
    if (operation === "config-raw") return { override: { name: "x" }, inherited: {} }
    return {}
  },
}

if (process.env.OCTO_M15_UI_TEST) {
  mock.module("@/context/language", () => ({
    useLanguage: () => ({ locale: () => "en", t: (key: string) => key }),
  }))
  mock.module("@opencode-ai/ui/button", () => ({
    Button: (props: { children?: JSX.Element; disabled?: boolean; onClick?: () => void }) => (
      <button type="button" disabled={props.disabled} onClick={() => void props.onClick?.()}>
        {props.children}
      </button>
    ),
  }))
  mock.module("@opencode-ai/ui/switch", () => ({
    Switch: (props: { children?: JSX.Element; checked?: boolean; disabled?: boolean; onChange?: (checked: boolean) => void }) => (
      <label>
        <input
          type="checkbox"
          data-slot="switch-input"
          checked={props.checked}
          disabled={props.disabled}
          onChange={(event) => props.onChange?.(event.currentTarget.checked)}
        />
        {props.children}
      </label>
    ),
  }))
}

const { PluginConfigPanel } = await import("./plugin-config-panel")

async function mount() {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(PluginConfigPanel, { entryId: "row-1", directory: "/workspace", runtime: fakeRuntime as never }), root)
  for (let attempt = 0; attempt < 100 && !root.querySelector("[data-plugin-config] textarea"); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return {
    root,
    dispose: () => {
      dispose()
      root.remove()
    },
  }
}

const buttons = (root: HTMLElement) => [...root.querySelectorAll("button")] as HTMLButtonElement[]
const buttonNamed = (root: HTMLElement, key: string) => buttons(root).find((button) => button.textContent?.trim() === key)!

describe("plugin configuration panel", () => {
  const it = process.env.OCTO_M15_UI_TEST ? test : test.skip

  afterEach(() => {
    calls.length = 0
    rejectNext = ""
  })

  it("renders DSH's live fields as a form next to the raw config", async () => {
    const mounted = await mount()
    try {
      const panel = mounted.root.querySelector("[data-plugin-config]")!
      expect(panel.querySelector('input[type="text"]')).not.toBeNull()
      expect(panel.querySelector('input[type="number"]')).not.toBeNull()
      expect(panel.querySelector('input[type="checkbox"]')).not.toBeNull()
      expect(panel.querySelectorAll("select option")).toHaveLength(2)
      expect(panel.textContent).toContain("settings.plugins.config.raw.title")
      // Nothing is saved before the user edits.
      expect(buttonNamed(mounted.root, "settings.plugins.config.save").disabled).toBe(true)
    } finally {
      mounted.dispose()
    }
  })

  it("sends only the edited field with the revision it read", async () => {
    const mounted = await mount()
    try {
      const name = mounted.root.querySelector('input[type="text"]') as HTMLInputElement
      name.value = "y"
      name.dispatchEvent(new Event("input", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
      const save = buttonNamed(mounted.root, "settings.plugins.config.save")
      expect(save.disabled).toBe(false)
      save.click()
      await new Promise((resolve) => setTimeout(resolve, 40))
      const update = calls.find((call) => call.operation === "config-form-update")
      expect(update?.args).toEqual({ ns: "row-1", patch: { name: "y" }, revision: 7 })
      expect(mounted.root.querySelector("[data-plugin-config-saved]")?.textContent).toContain("settings.plugins.config.saved")
    } finally {
      mounted.dispose()
    }
  })

  it("refuses a value outside the field's rules before asking DSH", async () => {
    const mounted = await mount()
    try {
      const count = mounted.root.querySelector('input[type="number"]') as HTMLInputElement
      count.value = "99"
      count.dispatchEvent(new Event("input", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(mounted.root.textContent).toContain("settings.plugins.config.invalidValue")
      expect(buttonNamed(mounted.root, "settings.plugins.config.save").disabled).toBe(true)
      expect(calls.some((call) => call.operation === "config-form-update")).toBe(false)
    } finally {
      mounted.dispose()
    }
  })

  it("saves the raw config as JSON and shows DSH's reason when it is refused", async () => {
    const mounted = await mount()
    try {
      // The raw section follows the form, so its editor is the last textarea.
      const textarea = [...mounted.root.querySelectorAll("[data-plugin-config] textarea")].at(-1) as HTMLTextAreaElement
      textarea.value = "{not json"
      textarea.dispatchEvent(new Event("input", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
      buttonNamed(mounted.root, "settings.plugins.config.raw.save").click()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(mounted.root.textContent).toContain("settings.plugins.config.invalidJson")
      expect(calls.some((call) => call.operation === "config-raw-update")).toBe(false)

      textarea.value = '{"name":"z"}'
      textarea.dispatchEvent(new Event("input", { bubbles: true }))
      rejectNext = "config-raw-update"
      await new Promise((resolve) => setTimeout(resolve, 20))
      buttonNamed(mounted.root, "settings.plugins.config.raw.save").click()
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(calls.find((call) => call.operation === "config-raw-update")?.args).toEqual({
        entryId: "row-1",
        config: { name: "z" },
      })
      expect(mounted.root.querySelector("[data-plugin-config-error]")?.textContent).toContain("refused by DSH")
    } finally {
      mounted.dispose()
    }
  })

  it("finds the live form by the row's patch id while addressing the raw config by the loader entry", async () => {
    // A real runtime keys the form by the profile patch id (`<row>`) but the
    // plugin list reports the loader entry id (`include:<row>`); the panel takes both.
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(PluginConfigPanel, { entryId: "include:row-1", formNs: "row-1", directory: "/workspace", runtime: fakeRuntime as never }), root)
    try {
      for (let attempt = 0; attempt < 100 && !root.querySelector("[data-plugin-config] input[type=text]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(root.querySelector("[data-plugin-config] input[type=text]")).not.toBeNull()
      expect(calls.find((call) => call.operation === "config-raw")?.args).toEqual({ entryId: "include:row-1" })
    } finally {
      dispose()
      root.remove()
    }
  })
})
