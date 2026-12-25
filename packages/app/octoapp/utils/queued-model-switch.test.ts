// 运行方式（与其它 Solid DOM 测试同模式，按需单文件跑）：
//   bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/utils/queued-model-switch.test.ts
import { afterEach, describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createRoot, createSignal } from "solid-js"
import { render } from "solid-js/web"
import type { RuntimeQueuedRoute } from "@/utils/runtime-composition"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "queued-model-switch-dom-test",
  setup(build) {
    build.onLoad({ filter: /queued-model-switch-status\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid view could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { QueuedModelSwitchStatus } = await import("../components/queued-model-switch-status")
const { createQueuedModelSwitch, queuedRouteLabel } = await import("./queued-model-switch")
const make = await Bun.file(new URL("../pages/make/index.tsx", import.meta.url)).text()
const insight = await Bun.file(new URL("../pages/insight/index.tsx", import.meta.url)).text()
const hint = await Bun.file(new URL("../components/queued-model-switch-hint.tsx", import.meta.url)).text()
const composition = await Bun.file(new URL("./runtime-composition.ts", import.meta.url)).text()
const en = await Bun.file(new URL("../i18n/en.ts", import.meta.url)).text()
const zh = await Bun.file(new URL("../i18n/zh.ts", import.meta.url)).text()

async function waitFor(check: () => boolean, timeoutMs = 1_000) {
  const deadline = Date.now() + timeoutMs
  while (!check() && Date.now() < deadline) await Bun.sleep(5)
  return check()
}

describe("M11-0-13 / R-120 queued model switch hint", () => {
  test("labels a queued route with the model and its reasoning effort", () => {
    expect(queuedRouteLabel({ provider: "octo", model: "m-next" })).toBe("octo/m-next")
    expect(queuedRouteLabel({ provider: "octo", model: "m-next", reasoningEffort: "high" })).toBe(
      "octo/m-next (high)",
    )
  })

  test("polls while busy and while a switch is pending; quiet when idle", async () => {
    const calls: string[] = []
    let next: RuntimeQueuedRoute["queued"] = null
    let setBusy: (value: boolean) => void = () => undefined
    let queued: () => RuntimeQueuedRoute["queued"] | null = () => null
    let dispose = () => {}
    createRoot((d) => {
      dispose = d
      const [session] = createSignal("ses_1")
      const [busy, setB] = createSignal(false)
      setBusy = (value) => setB(value)
      queued = createQueuedModelSwitch({
        sessionID: session,
        busy,
        load: async (sessionID) => {
          calls.push(sessionID)
          return { queued: next }
        },
        pollMs: 10,
      }).queued
    })
    try {
      expect(await waitFor(() => calls.length === 1)).toBe(true)
      await Bun.sleep(40)
      // Idle with nothing pending: one initial read, no request loop.
      expect(calls.length).toBe(1)

      setBusy(true)
      expect(await waitFor(() => calls.length >= 3)).toBe(true)
      setBusy(false)
      await waitFor(() => calls.length >= 3)
      const stopped = calls.length
      await Bun.sleep(50)
      // Idle again with nothing pending: polling stops.
      expect(calls.length).toBe(stopped)

      // A queued switch keeps polling after the turn ends so it can observe
      // the next prompt applying (and clearing) it.
      next = { provider: "octo", model: "m-next", reasoningEffort: "high" }
      setBusy(true)
      expect(await waitFor(() => queued()?.model === "m-next")).toBe(true)
      setBusy(false)
      const whilePending = calls.length
      await Bun.sleep(60)
      expect(calls.length).toBeGreaterThan(whilePending)
      expect(queued()).toEqual({ provider: "octo", model: "m-next", reasoningEffort: "high" })

      next = null
      expect(await waitFor(() => queued() === null)).toBe(true)
      await Bun.sleep(20)
      const cleared = calls.length
      await Bun.sleep(50)
      expect(calls.length).toBe(cleared)
    } finally {
      dispose()
    }
  })

  test("a non-runtime session never asks the runtime for a queued route", async () => {
    const calls: string[] = []
    let setEnabled: (value: boolean) => void = () => undefined
    let queued: () => RuntimeQueuedRoute["queued"] | null = () => null
    let dispose = () => {}
    createRoot((d) => {
      dispose = d
      const [session] = createSignal("ses_legacy")
      const [enabled, set] = createSignal(false)
      setEnabled = set
      queued = createQueuedModelSwitch({
        sessionID: session,
        busy: () => true,
        enabled,
        load: async (sessionID) => {
          calls.push(sessionID)
          return { queued: { provider: "octo", model: "m-next" } }
        },
        pollMs: 10,
      }).queued
    })
    try {
      await Bun.sleep(40)
      // The in-tree session has no runtime mapping: no queued-route 404.
      expect(calls).toEqual([])
      expect(queued()).toBeNull()

      // Once the session is known to be runtime-backed, polling starts.
      setEnabled(true)
      expect(await waitFor(() => queued()?.model === "m-next")).toBe(true)
      expect(calls.length).toBeGreaterThan(0)
    } finally {
      dispose()
    }
  })

  test("renders the pending switch instead of hiding it", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const [queued, setQueued] = createSignal<RuntimeQueuedRoute["queued"]>(null)
    const dispose = render(
      () =>
        createComponent(QueuedModelSwitchStatus, {
          get queued() {
            return queued() ?? undefined
          },
          t: (key, params) => `${key}:${params?.model ?? ""}`,
        }),
      root,
    )
    try {
      expect(root.querySelector("[data-model-switch-queued]")).toBeNull()
      setQueued({ provider: "octo", model: "m-next", reasoningEffort: "high" })
      expect(await waitFor(() => root.querySelector("[data-model-switch-queued]") !== null)).toBe(true)
      expect(root.textContent).toContain("session.modelSwitchQueued:octo/m-next (high)")
      expect(root.querySelector("[data-model-switch-queued]")?.getAttribute("role")).toBe("status")
      setQueued(null)
      expect(await waitFor(() => root.querySelector("[data-model-switch-queued]") === null)).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })
})

describe("M11-0-13 wiring", () => {
  test("both session surfaces mount the hint on their composer", () => {
    expect(make).toContain('from "@/components/queued-model-switch-hint"')
    expect(make.split("<QueuedModelSwitchHint").length - 1).toBe(2)
    expect(make).toContain("busy={effectiveBusy()}")
    expect(insight).toContain('from "@/components/queued-model-switch-hint"')
    expect(insight).toContain("<QueuedModelSwitchHint")
    expect(insight).toContain("busy={isBusy()}")
  })

  test("the hint reads the runtime queued-route endpoint and translates both locales", () => {
    expect(composition).toContain("/experimental/runtime/session/${encodeURIComponent(sessionID)}/queued-route")
    // Only runtime sessions have a queued route; polling an in-tree session
    // makes the endpoint answer 404 and the browser log a failed resource.
    expect(hint).toContain("isRuntimeSession")
    expect(en).toContain('"session.modelSwitchQueued"')
    expect(zh).toContain('"session.modelSwitchQueued"')
  })
})
