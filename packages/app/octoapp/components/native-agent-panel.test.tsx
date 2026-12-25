import { afterAll, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "native-agent-panel-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const goal = {
  id: "goal-1",
  revision: 1,
  objective: "ship the M13 acceptance report",
  phase: "active" as const,
  activation: "armed" as const,
  maxGoalRounds: 8,
  roundsStarted: 2,
}
const calls: Array<{ action: string; ref: unknown }> = []
const [sessionSlug, setSessionSlug] = createSignal<string | undefined>("dsh-test")
const eventSignals: AbortSignal[] = []

if (process.env.OCTO_M13_UI_TEST) {
  mock.module("@/utils/runtime-composition", () => ({
    downloadArtifact: () => {},
    useRuntimeComposition: () => ({
      goal: async () => ({ live: true, goal }),
      goalAction: async (_id: string, input: { action: string; ref?: unknown }) => {
        calls.push({ action: input.action, ref: input.ref })
        return { live: true, goal }
      },
      goals: async () => ({ items: [] }),
      events: (_id: string, _onEvent: () => void, signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          if (signal) eventSignals.push(signal)
          signal?.addEventListener("abort", () => resolve(), { once: true })
        }),
    }),
  }))
  mock.module("@/context/sync", () => ({
    useSync: () => ({ session: { get: () => ({ slug: sessionSlug() }) } }),
  }))
  mock.module("@/context/language", () => ({
    useLanguage: () => ({ t: (key: string) => key }),
  }))
  mock.module("@/context/sdk", () => ({ useSDK: () => ({}) }))

}

const { NativeGoalBar } = await import("./native-agent-panel")

afterAll(() => mock.restore())

const describeM13 = process.env.OCTO_M13_UI_TEST ? describe : describe.skip

describeM13("M13 native goal bar", () => {
  test("aborts its event subscription when disposed", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const before = eventSignals.length
    const dispose = render(() => createComponent(NativeGoalBar, { sessionID: "ses_goal" }), root)
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-bar]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(eventSignals.length).toBeGreaterThan(before)
      const signal = eventSignals.at(-1)
      expect(signal?.aborted).toBe(false)
      dispose()
      expect(signal?.aborted).toBe(true)
    } finally {
      root.remove()
    }
  })

  test("shows the goal when session metadata arrives after mount", async () => {
    setSessionSlug(undefined)
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeGoalBar, { sessionID: "ses_goal" }), root)
    try {
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(root.querySelector("[data-native-goal-bar]")).toBeNull()
      setSessionSlug("dsh-test")
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-bar]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-goal-bar]")).not.toBeNull()
    } finally {
      setSessionSlug("dsh-test")
      dispose()
      root.remove()
    }
  })

  test("renders the live goal and sends pause with the current CAS ref", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeGoalBar, { sessionID: "ses_goal" }), root)
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-bar]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-goal-bar]")).not.toBeNull()
      expect(root.textContent).toContain("ship the M13 acceptance report")
      expect(root.textContent).toContain("native.goal.running")
      const actionOrder = Array.from(root.querySelectorAll("[data-native-goal-action]")).map((node) =>
        node.getAttribute("data-native-goal-action"),
      )
      expect(actionOrder).toEqual(["pause", "edit", "clear"])
      expect(root.querySelector('[data-native-goal-action="expand"]')).toBeNull()
      expect(root.textContent).not.toContain("native.goal.rounds")
      const pause = root.querySelector('[data-native-goal-action="pause"]') as HTMLButtonElement | null
      expect(pause).not.toBeNull()
      pause?.click()
      for (let attempt = 0; attempt < 50 && calls.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(calls).toEqual([{ action: "pause", ref: { id: "goal-1", revision: 1 } }])
      for (let attempt = 0; attempt < 50; attempt++) {
        const candidate = root.querySelector('[data-native-goal-action="edit"]') as HTMLButtonElement | null
        if (candidate && !candidate.disabled) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const edit = root.querySelector('[data-native-goal-action="edit"]') as HTMLButtonElement | null
      edit?.click()
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-edit]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-goal-edit]")).not.toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })
})
