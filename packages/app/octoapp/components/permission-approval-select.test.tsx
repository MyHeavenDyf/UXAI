import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"

// Run separately with --conditions=browser --preload ./happydom.ts.
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "permission-approval-select-dom-test",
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

const { PermissionApprovalSelect, createPermissionApprovalDraft, approvalSelectorDisabled } = await import(
  "./permission-approval-select"
)
const language = await import("@/context/language")
const permissionContext = await import("@/context/permission")
const sdk = await import("@/context/sdk")

test("compact permission mode label stays reactive and distinct", async () => {
  const [decision, setDecision] = createSignal<boolean | "pending">("pending")
  const [creating, setCreating] = createSignal(false)
  const enabled: string[] = []
  const disabled: string[] = []
  const spies = [
    spyOn(language, "useLanguage").mockReturnValue({ t: (key: string) => key } as ReturnType<typeof language.useLanguage>),
    spyOn(sdk, "useSDK").mockReturnValue({ directory: "/repo" } as ReturnType<typeof sdk.useSDK>),
    spyOn(permissionContext, "usePermission").mockReturnValue({
      ready: () => true,
      directoryDefault: () => "pending",
      decision: () => decision(),
      resolve: async () => undefined,
      enableAutoAccept: (_sessionID: string, _directory: string) => enabled.push(_sessionID),
      disableAutoAccept: (_sessionID: string, _directory: string) => disabled.push(_sessionID),
    } as unknown as ReturnType<typeof permissionContext.usePermission>),
  ]
  const draft = createPermissionApprovalDraft()
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(PermissionApprovalSelect, {
        sessionID: "child",
        draft,
        get creatingSession() {
          return creating()
        },
      }),
    container,
  )

  const trigger = () => container.querySelector<HTMLButtonElement>('[data-action="prompt-permission-approval"]')!
  expect(trigger().getAttribute("data-compact-label")).toBe("prompt.approval.compact")
  expect(trigger().textContent).toContain("prompt.approval.label")
  expect(trigger().disabled).toBe(false)

  setDecision(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(trigger().getAttribute("data-compact-label")).toBe("prompt.approval.compact.auto")
  expect(trigger().textContent).toContain("prompt.approval.auto")

  setDecision(false)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(trigger().getAttribute("data-compact-label")).toBe("prompt.approval.compact.ask")
  expect(trigger().textContent).toContain("prompt.approval.ask")

  setCreating(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(trigger().disabled).toBe(true)
  setCreating(false)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(trigger().disabled).toBe(false)

  trigger().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }))
  trigger().click()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const auto = Array.from(document.body.querySelectorAll<HTMLElement>('[data-slot="select-select-item"]')).find(
    (item) => item.textContent?.includes("prompt.approval.auto"),
  )
  expect(auto).toBeDefined()
  auto!.click()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(enabled).toEqual(["child"])
  expect(disabled).toEqual([])

  dispose()
  container.remove()
  spies.forEach((spy) => spy.mockRestore())
})

test("selector only disables for directory availability or new session creation", () => {
  expect(approvalSelectorDisabled(false, "/repo")).toBe(false)
  expect(approvalSelectorDisabled(true, "/repo")).toBe(true)
  expect(approvalSelectorDisabled(false, undefined)).toBe(true)
})
