import { afterEach, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal, type JSX } from "solid-js"
import { render } from "solid-js/web"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "native-permission-control-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const [currentValue, setCurrentValue] = createSignal("workspace-write")
const commandCalls: Array<{ sessionID: string; command: string; arguments: string; agent?: string }> = []
const toastCalls: unknown[] = []
let dialogElement: JSX.Element | undefined

const fakeCommand = async (input: { sessionID: string; command: string; arguments: string; agent?: string }) => {
  commandCalls.push(input)
  if (input.arguments) setCurrentValue(input.arguments)
  return { data: { kind: "success", text: `preset ${input.arguments}` } }
}

const fakeRuntime = {
  projection: async () => ({
    live: true,
    units: ["permissions"],
    values: { permissions: { currentValue: currentValue() } },
    asOfSeq: 1,
  }),
  events: (_sessionID: string, _onEvent: (event?: string, data?: unknown) => void, signal?: AbortSignal) =>
    new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true })),
}

if (process.env.OCTO_M15_PERMISSION_UI_TEST) {
  mock.module("@/utils/runtime-composition", () => ({
    projectionUnit: (projection: { values?: Record<string, unknown> } | undefined, unit: string) =>
      projection?.values?.[unit],
    useRuntimeComposition: () => fakeRuntime,
  }))
  mock.module("@/context/language", () => ({
    useLanguage: () => ({
      t: (key: string, params?: Record<string, string | number>) =>
        params ? `${key}:${Object.values(params).join(",")}` : key,
    }),
  }))
  mock.module("@/context/sdk", () => ({
    useSDK: () => ({ client: { session: { command: fakeCommand } } }),
  }))
  mock.module("@/context/sync", () => ({
    useSync: () => ({ session: { get: () => ({ agent: "octo_make" }) } }),
  }))
  mock.module("@opencode-ai/ui/context/dialog", () => ({
    useDialog: () => ({
      show: (render: () => JSX.Element) => {
        dialogElement = render()
      },
      close: () => {},
    }),
  }))
  mock.module("@opencode-ai/ui/dialog", () => ({
    Dialog: (props: { title?: string; children?: JSX.Element }) => (
      <div data-test-dialog>
        <div>{props.title}</div>
        {props.children}
      </div>
    ),
  }))
  mock.module("@opencode-ai/ui/button", () => ({
    Button: (props: { children?: JSX.Element; onClick?: () => void; disabled?: boolean }) => (
      <button type="button" disabled={props.disabled} onClick={() => props.onClick?.()}>
        {props.children}
      </button>
    ),
  }))
  mock.module("@opencode-ai/ui/toast", () => ({
    showToast: (options: unknown) => toastCalls.push(options),
  }))
}

const { NativePermissionControl } = await import("./native-permission-control")

afterEach(() => {
  setCurrentValue("workspace-write")
  commandCalls.length = 0
  toastCalls.length = 0
  dialogElement = undefined
})

describe("M15 native session permission control", () => {
  const skip = process.env.OCTO_M15_PERMISSION_UI_TEST ? test : test.skip

  skip("shows the current preset and switches through a confirmed native /permission command", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativePermissionControl, { sessionID: "ses_1" }), root)
    try {
      for (let attempt = 0; attempt < 80; attempt++) {
        if (root.querySelector("[data-native-permission-current]")) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-permission-current]")?.textContent).toContain(
        "native.permission.current:native.permission.workspaceWrite",
      )
      const readOnly = root.querySelector('[data-native-permission-preset="read-only"]') as HTMLButtonElement | null
      expect(readOnly).not.toBeNull()
      readOnly?.click()
      expect(dialogElement).toBeTruthy()
      expect(root.textContent).toContain("native.permission.scope")

      const dialogRoot = document.createElement("div")
      document.body.appendChild(dialogRoot)
      const disposeDialog = render(() => dialogElement, dialogRoot)
      try {
        const confirm = Array.from(dialogRoot.querySelectorAll("button")).find((button) =>
          button.textContent?.includes("native.permission.confirmAction"),
        ) as HTMLButtonElement | undefined
        expect(confirm).toBeTruthy()
        confirm?.click()
        for (let attempt = 0; attempt < 80 && commandCalls.length === 0; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        expect(commandCalls).toEqual([
          { sessionID: "ses_1", command: "permission", arguments: "read-only", agent: "octo_make" },
        ])
        for (let attempt = 0; attempt < 80; attempt++) {
          if (root.querySelector("[data-native-permission-current]")?.textContent?.includes("native.permission.readOnly")) break
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        expect(root.querySelector("[data-native-permission-current]")?.textContent).toContain(
          "native.permission.current:native.permission.readOnly",
        )
        expect(toastCalls).toEqual([])
      } finally {
        disposeDialog()
        dialogRoot.remove()
      }
    } finally {
      dispose()
      root.remove()
    }
  })
})
