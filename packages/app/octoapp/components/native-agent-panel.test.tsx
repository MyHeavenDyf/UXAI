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

const initialGoal = {
  id: "goal-1",
  revision: 1,
  objective: "ship the M13 acceptance report",
  phase: "active" as const,
  activation: "armed" as const,
  maxGoalRounds: 8,
  roundsStarted: 2,
}
let goalLive = true
let goal: {
  id: string
  revision: number
  objective: string
  phase: "active" | "paused" | "blocked" | "complete"
  activation: "armed" | "disarmed"
  maxGoalRounds: number
  roundsStarted: number
  blockedReason?: { code: string; message: string }
} = initialGoal
let onGoalEvent: (() => void) | undefined
let goalActionHook: ((input: { action: string; ref?: unknown; objective?: string }) => Promise<unknown>) | undefined
const calls: Array<{ action: string; ref: unknown }> = []
const [sessionSlug, setSessionSlug] = createSignal<string | undefined>("dsh-test")
const eventSignals: AbortSignal[] = []
let teamEnabled: Record<string, boolean> = {}
let teamWrites: Array<{ sessionID: string; enabled: boolean }> = []
let teamReadHook: ((sessionID: string) => Promise<{ live: boolean; enabled: boolean }> | undefined) | undefined
let teamWriteHook: ((sessionID: string, enabled: boolean) => Promise<unknown> | undefined) | undefined
let planProjection = {
  live: true,
  units: ["plan"],
  values: { plan: { active: false, pending: false } },
  asOfSeq: 1,
}
/** C06: the store's per-session changed files. */
let sessionDiffs: Record<string, Array<{ file: string; status?: string }>> = {}
const planCommands: Array<Record<string, unknown>> = []

if (process.env.OCTO_M13_UI_TEST) {
  mock.module("@/utils/runtime-composition", () => ({
    downloadArtifact: () => {},
    reasoningTokensFromTrace: () => undefined,
    averageTtft: () => undefined,
    formatDuration: (value: number) => `${value}ms`,
    useRuntimeComposition: () => ({
      goal: async () => ({ live: goalLive, goal }),
      goalAction: async (_id: string, input: { action: string; ref?: unknown }) => {
        calls.push({ action: input.action, ref: input.ref })
        if (goalActionHook) return goalActionHook(input)
        return { live: true, goal }
      },
      goals: async () => ({ items: [] }),
      teamTasks: async (id: string) => {
        const custom = teamReadHook?.(id)
        if (custom) return custom
        return { live: true, enabled: teamEnabled[id] ?? false }
      },
      projection: async () => planProjection,
      teamTaskEnabled: async (id: string, enabled: boolean) => {
        teamWrites.push({ sessionID: id, enabled })
        const custom = teamWriteHook?.(id, enabled)
        if (custom) return custom
        teamEnabled[id] = enabled
        return { live: true, enabled }
      },
      events: (_id: string, onEvent: () => void, signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          onGoalEvent = onEvent
          if (signal) eventSignals.push(signal)
          const abort = () => {
            if (onGoalEvent === onEvent) onGoalEvent = undefined
            resolve()
          }
          if (signal?.aborted) abort()
          else signal?.addEventListener("abort", abort, { once: true })
        }),
    }),
  }))
  mock.module("@/context/sync", () => ({
    useSync: () => ({ session: { get: () => ({ slug: sessionSlug() }) }, data: { session_diff: sessionDiffs } }),
  }))
  mock.module("@/context/language", () => ({
    useLanguage: () => ({ t: (key: string) => key }),
  }))
  mock.module("@/context/sdk", () => ({
    useSDK: () => ({
      client: {
        session: {
          command: async (input: Record<string, unknown>) => {
            planCommands.push(input)
            if (String(input.command) === "plan" && String(input.arguments) === "off") {
              planProjection = {
                ...planProjection,
                values: { plan: { active: false, pending: false } },
              }
            }
            return { data: {} }
          },
        },
      },
    }),
  }))

}

const { NativeGoalBar, NativePlanStatus, NativeTeamToggle, NewSessionTeamToggle } = await import("./native-agent-panel")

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
      // C06: the round budget is visible, not only a tooltip.
      expect(root.querySelector("[data-native-goal-rounds]")?.textContent).toBe("native.goal.rounds")
      expect(root.querySelector("[data-native-goal-limit]")).toBeNull()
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

  test("a cold goal keeps its real CAS ref and the continue action is usable", async () => {
    goalLive = false
    goal = { ...initialGoal, phase: "paused", activation: "disarmed", revision: 4 }
    calls.length = 0
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeGoalBar, { sessionID: "ses_goal" }), root)
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-bar]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.textContent).toContain("ship the M13 acceptance report")
      const resume = root.querySelector('[data-native-goal-action="resume"]') as HTMLButtonElement | null
      expect(resume).not.toBeNull()
      expect(resume?.disabled).toBe(false)
      resume?.click()
      for (let attempt = 0; attempt < 50 && calls.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(calls.at(-1)).toEqual({ action: "resume", ref: { id: "goal-1", revision: 4 } })
    } finally {
      goalLive = true
      goal = initialGoal
      calls.length = 0
      dispose()
      root.remove()
    }
  })

  test("a rejected write keeps the edit draft and error after refresh", async () => {
    goal = initialGoal
    goalActionHook = async () => {
      throw new Error("stale revision")
    }
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeGoalBar, { sessionID: "ses_goal" }), root)
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-bar]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const edit = root.querySelector('[data-native-goal-action="edit"]') as HTMLButtonElement | null
      edit?.click()
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-edit]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const input = root.querySelector("[data-native-goal-edit]") as HTMLTextAreaElement | null
      expect(input).not.toBeNull()
      if (input) {
        input.value = "edited objective"
        input.dispatchEvent(new Event("input", { bubbles: true }))
      }
      const save = root.querySelector('[data-native-goal-action="save"]') as HTMLButtonElement | null
      expect(save).not.toBeNull()
      save?.click()
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-error]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-goal-edit]")).not.toBeNull()
      expect((root.querySelector("[data-native-goal-edit]") as HTMLTextAreaElement | null)?.value).toBe("edited objective")
      expect(root.querySelector("[data-native-goal-error]")?.getAttribute("title")).toContain("stale revision")
    } finally {
      goalActionHook = undefined
      goal = initialGoal
      dispose()
      root.remove()
    }
  })

  test("C06 lists the session's changed files and opens one on click", async () => {
    goal = initialGoal
    sessionDiffs = {
      ses_goal: [
        { file: "/tmp/out/report.md", status: "added" },
        { file: "/tmp/out/board.html", status: "modified" },
      ],
    }
    const opened: string[] = []
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeGoalBar, { sessionID: "ses_goal", onOpenFile: (path: string) => opened.push(path) }),
      root,
    )
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-artifacts]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-goal-artifacts]")?.textContent).toContain("native.goal.artifacts")
      const files = [...root.querySelectorAll("[data-native-goal-artifact]")].map((node) => node.textContent)
      expect(files).toEqual(["report.md", "board.html"])
      const first = root.querySelector("[data-native-goal-artifact]") as HTMLButtonElement | null
      first?.click()
      expect(opened).toEqual(["/tmp/out/report.md"])
    } finally {
      sessionDiffs = {}
      dispose()
      root.remove()
    }
  })

  test("C06 shows the blocked reason and hands the next step to the user at the round limit", async () => {
    goal = {
      ...initialGoal,
      phase: "blocked",
      activation: "disarmed",
      roundsStarted: 8,
      blockedReason: { code: "round-limit", message: "no rounds left" },
    }
    calls.length = 0
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeGoalBar, { sessionID: "ses_goal" }), root)
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-blocked]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      // The reason and the limit are readable without hovering the phase label.
      expect(root.querySelector("[data-native-goal-blocked]")?.textContent).toBe("native.goal.blockedReason")
      expect(root.querySelector("[data-native-goal-limit]")?.textContent).toBe("native.goal.limitReached")
      // The user decides: continue is offered and sends the current CAS ref.
      const resume = root.querySelector('[data-native-goal-action="resume"]') as HTMLButtonElement | null
      expect(resume).not.toBeNull()
      resume?.click()
      for (let attempt = 0; attempt < 50 && calls.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(calls.at(-1)).toEqual({ action: "resume", ref: { id: "goal-1", revision: 1 } })
    } finally {
      goal = initialGoal
      calls.length = 0
      dispose()
      root.remove()
    }
  })

  test("shows the plan state and the permission wait next to the goal", async () => {
    goal = initialGoal
    goalLive = true
    planProjection = { ...planProjection, values: { plan: { active: true, pending: true } } }
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeGoalBar, { sessionID: "ses_goal", waitingPermission: true }),
      root,
    )
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector('[data-native-goal-plan="pending"]'); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector('[data-native-goal-plan="pending"]')?.textContent).toBe("native.goal.planPending")
      // A pending review must not also read as a plain "plan mode" chip.
      expect(root.querySelector('[data-native-goal-plan="active"]')).toBeNull()
      expect(root.querySelector("[data-native-goal-permission]")?.textContent).toBe("native.goal.waitingPermission")
    } finally {
      planProjection = { ...planProjection, values: { plan: { active: false, pending: false } } }
      dispose()
      root.remove()
    }
  })

  test("flags a pending plan as possibly stale after the goal is edited", async () => {
    goal = initialGoal
    goalActionHook = undefined
    calls.length = 0
    planProjection = { ...planProjection, values: { plan: { active: false, pending: true } } }
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeGoalBar, { sessionID: "ses_goal" }), root)
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector('[data-native-goal-plan="pending"]'); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-goal-plan-stale]")).toBeNull()
      const edit = root.querySelector('[data-native-goal-action="edit"]') as HTMLButtonElement | null
      edit?.click()
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-edit]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const input = root.querySelector("[data-native-goal-edit]") as HTMLTextAreaElement | null
      if (input) {
        input.value = "edited objective"
        input.dispatchEvent(new Event("input", { bubbles: true }))
      }
      const save = root.querySelector('[data-native-goal-action="save"]') as HTMLButtonElement | null
      save?.click()
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-plan-stale]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-goal-plan-stale]")?.textContent).toBe("native.goal.planStale")
    } finally {
      planProjection = { ...planProjection, values: { plan: { active: false, pending: false } } }
      goal = initialGoal
      calls.length = 0
      dispose()
      root.remove()
    }
  })

  test("A20 completion events racing the action response do not hang or overwrite a new goal", async () => {
    goal = initialGoal
    calls.length = 0
    let releaseAction: ((value: unknown) => void) | undefined
    goalActionHook = () =>
      new Promise((resolve) => {
        releaseAction = resolve
      })
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeGoalBar, { sessionID: "ses_goal" }), root)
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-goal-bar]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const pause = root.querySelector('[data-native-goal-action="pause"]') as HTMLButtonElement | null
      expect(pause).not.toBeNull()
      pause?.click()
      for (let attempt = 0; attempt < 50 && releaseAction === undefined; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(releaseAction).toBeDefined()
      expect(calls.at(-1)).toEqual({ action: "pause", ref: { id: "goal-1", revision: 1 } })

      // The completion event reaches the UI twice before the action response.
      const completed = { ...initialGoal, phase: "complete" as const }
      goal = completed
      onGoalEvent?.()
      onGoalEvent?.()
      for (let attempt = 0; attempt < 50 && root.querySelector("[data-native-goal-bar]") !== null; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-goal-bar]")).toBeNull()

      // A new goal is created while the old pause response is still in flight.
      goal = {
        ...initialGoal,
        id: "goal-2",
        revision: 1,
        objective: "the new goal must stay visible",
        phase: "active",
        activation: "armed",
      }
      onGoalEvent?.()
      for (let attempt = 0; attempt < 50; attempt++) {
        if (root.querySelector("[data-native-goal-bar]")?.textContent?.includes("the new goal must stay visible")) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelectorAll("[data-native-goal-bar]")).toHaveLength(1)
      expect(root.textContent).toContain("the new goal must stay visible")
      expect(root.textContent).not.toContain("ship the M13 acceptance report")

      // The delayed response resolves against the old goal; it must not replace
      // the new one or leave the bar permanently busy.
      releaseAction?.({ live: true, goal: completed })
      for (let attempt = 0; attempt < 50; attempt++) {
        const candidate = root.querySelector('[data-native-goal-action="pause"]') as HTMLButtonElement | null
        if (candidate && !candidate.disabled) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.textContent).toContain("the new goal must stay visible")
      const stillPause = root.querySelector('[data-native-goal-action="pause"]') as HTMLButtonElement | null
      expect(stillPause?.disabled).toBe(false)
    } finally {
      goalActionHook = undefined
      goal = initialGoal
      dispose()
      root.remove()
    }
  })
  test("shows an unknown/loading team mode until the metadata and read arrive", async () => {
    teamEnabled = {}
    teamWrites = []
    let release: ((value: { live: boolean; enabled: boolean }) => void) | undefined
    teamReadHook = (id) =>
      id === "ses_team"
        ? new Promise((resolve) => {
            release = resolve
          })
        : undefined
    setSessionSlug("dsh-test")
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeTeamToggle, { sessionID: "ses_team" }), root)
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-team-toggle]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-team-toggle]")).not.toBeNull()
      const main = root.querySelector("[data-native-team-toggle] > button") as HTMLButtonElement | null
      expect(main?.disabled).toBe(true)
      expect(root.textContent).toContain("common.loading")
      for (let attempt = 0; attempt < 50 && release === undefined; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      release?.({ live: true, enabled: false })
      for (let attempt = 0; attempt < 50 && (main?.disabled ?? true); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.textContent).toContain("native.team.off")
      expect(main?.disabled).toBe(false)
    } finally {
      teamReadHook = undefined
      dispose()
      root.remove()
    }
  })

  test("cancels a team confirmation when the target session changes", async () => {
    teamEnabled = { ses_team_a: false, ses_team_b: false }
    teamWrites = []
    teamReadHook = undefined
    teamWriteHook = undefined
    const [target, setTarget] = createSignal("ses_team_a")
    setSessionSlug("dsh-test")
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(NativeTeamToggle, {
          get sessionID() {
            return target()
          },
        }),
      root,
    )
    try {
      for (let attempt = 0; attempt < 50; attempt++) {
        const candidate = root.querySelector("[data-native-team-toggle] > button") as HTMLButtonElement | null
        if (candidate && !candidate.disabled) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const main = root.querySelector("[data-native-team-toggle] > button") as HTMLButtonElement | null
      expect(main?.disabled).toBe(false)
      main?.click()
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-team-confirm]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-team-confirm]")).not.toBeNull()
      setTarget("ses_team_b")
      for (let attempt = 0; attempt < 50 && root.querySelector("[data-native-team-confirm]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-team-confirm]")).toBeNull()
      for (let attempt = 0; attempt < 50 && !root.textContent?.includes("native.team.off"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.textContent).toContain("native.team.off")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("an in-flight team write from the old session does not affect the new one", async () => {
    teamEnabled = { ses_team_a: false, ses_team_b: false }
    teamWrites = []
    teamReadHook = undefined
    let release: ((value: unknown) => void) | undefined
    teamWriteHook = (id) =>
      id === "ses_team_a"
        ? new Promise((resolve) => {
            release = resolve
          })
        : undefined
    const [target, setTarget] = createSignal("ses_team_a")
    setSessionSlug("dsh-test")
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(NativeTeamToggle, {
          get sessionID() {
            return target()
          },
        }),
      root,
    )
    try {
      for (let attempt = 0; attempt < 50; attempt++) {
        const candidate = root.querySelector("[data-native-team-toggle] > button") as HTMLButtonElement | null
        if (candidate && !candidate.disabled) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const main = root.querySelector("[data-native-team-toggle] > button") as HTMLButtonElement | null
      main?.click()
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-team-confirm]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const confirm = root.querySelector("[data-native-team-confirm] button") as HTMLButtonElement | null
      expect(confirm).not.toBeNull()
      confirm?.click()
      for (let attempt = 0; attempt < 50 && release === undefined; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(release).toBeDefined()
      setTarget("ses_team_b")
      for (let attempt = 0; attempt < 50 && root.querySelector("[data-native-team-confirm]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      release?.({ live: true, enabled: true })
      for (let attempt = 0; attempt < 50 && !root.textContent?.includes("native.team.off"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-team-confirm]")).toBeNull()
      expect(root.textContent).toContain("native.team.off")
      expect(teamWrites.map((item) => item.sessionID)).not.toContain("ses_team_b")
    } finally {
      teamWriteHook = undefined
      dispose()
      root.remove()
    }
  })

  test("shows the DSH plan projection and exits through /plan off", async () => {
    planProjection = { live: true, units: ["plan"], values: { plan: { active: true, pending: false } }, asOfSeq: 1 }
    planCommands.length = 0
    setSessionSlug("dsh-test")
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativePlanStatus, { sessionID: "ses_plan" }), root)
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-plan-status]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-plan-status]")).not.toBeNull()
      expect(root.textContent).toContain("native.plan.active")
      const exit = root.querySelector("[data-native-plan-status] button") as HTMLButtonElement | null
      expect(exit).not.toBeNull()
      exit?.click()
      for (let attempt = 0; attempt < 50 && planCommands.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(planCommands[0]).toMatchObject({ sessionID: "ses_plan", command: "plan", arguments: "off" })
      for (let attempt = 0; attempt < 50 && root.querySelector("[data-native-plan-status]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-plan-status]")).toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("shows a durable plan state from a cold session and marks a pending transition", async () => {
    planProjection = { live: false, units: ["plan"], values: { plan: { active: true, pending: false } }, asOfSeq: 4 }
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativePlanStatus, { sessionID: "ses_cold_plan" }), root)
    try {
      for (let attempt = 0; attempt < 50 && !root.querySelector("[data-native-plan-status]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-plan-status]")).not.toBeNull()
      expect(root.textContent).toContain("native.plan.active")
    } finally {
      dispose()
      root.remove()
    }

    planProjection = { live: true, units: ["plan"], values: { plan: { active: false, pending: true } }, asOfSeq: 5 }
    const pendingRoot = document.createElement("div")
    document.body.appendChild(pendingRoot)
    const disposePending = render(() => createComponent(NativePlanStatus, { sessionID: "ses_pending_plan" }), pendingRoot)
    try {
      for (let attempt = 0; attempt < 50 && !pendingRoot.querySelector("[data-native-plan-status]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(pendingRoot.textContent).toContain("native.plan.pending")
    } finally {
      disposePending()
      pendingRoot.remove()
    }
  })

  test("a new session Teams toggle confirms the warning and reports the intent", async () => {
    const calls: boolean[] = []
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NewSessionTeamToggle, { enabled: false, onChange: (enabled) => calls.push(enabled) }),
      root,
    )
    try {
      const toggle = root.querySelector("[data-new-session-team-toggle] button") as HTMLButtonElement
      toggle.click()
      expect(root.querySelector("[data-new-session-team-confirm]")).not.toBeNull()
      expect(root.textContent).toContain("native.team.warning")
      expect(root.textContent).toContain("native.team.firstTurn")
      const enable = Array.from(root.querySelectorAll("[data-new-session-team-confirm] button")).find((button) =>
        button.textContent?.includes("native.team.enable"),
      ) as HTMLButtonElement | undefined
      enable?.click()
      expect(calls).toEqual([true])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("a new session Teams toggle can be turned off without a confirmation", async () => {
    const calls: boolean[] = []
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NewSessionTeamToggle, { enabled: true, onChange: (enabled) => calls.push(enabled) }),
      root,
    )
    try {
      expect(root.querySelector("[data-new-session-team-state]")?.textContent).toContain("native.team.on")
      const toggle = root.querySelector("[data-new-session-team-toggle] button") as HTMLButtonElement
      toggle.click()
      expect(calls).toEqual([false])
      expect(root.querySelector("[data-new-session-team-confirm]")).toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

})
