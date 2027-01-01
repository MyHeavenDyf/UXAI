import { afterAll, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "native-collab-panel-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const taskWriteCalls: Array<{ sessionID: string; input: Record<string, unknown> }> = []
const taskCreateCalls: Array<{ sessionID: string; input: Record<string, unknown> }> = []
let taskWriteError: unknown
let capabilitiesPayload: unknown
let capabilitiesError: unknown
const toasts: Array<{ title?: string; description?: string; variant?: string }> = []
const jobReadCalls: Array<[string, string, number]> = []
const jobKillCalls: Array<[string, string]> = []
const interruptCalls: Array<[string, string]> = []
const fileCalls: string[] = []
const openCalls: Array<[string, string]> = []
const artifactCalls: string[] = []
const shareCalls: Array<{ sessionID: string; files: Array<{ sessionID?: string; path: string }> }> = []
let jobStatus: "running" | "killed" = "running"
let eventsAborted = false
let eventSubscribeCalls = 0
let teamTaskCalls = 0
const [root2Status, setRoot2Status] = createSignal<"busy" | "idle">("idle")
let jobsError = false
let largeOutput = false
let includeLateChild = false
let duplicateJob = false
let childStatus: string = "running"
let childCurrentTask: { id?: string; subject: string; status?: string } | undefined
let taskBlockedBy: string[] = []
let stopOutcome: "requested" | "already-finished" = "requested"
let failJobWait = false
let hideJobs = false
let untitledChild = false
let teamDisabled = false
const jobsCalls: string[] = []
const diffSessions: string[] = []
const eventSignals: AbortSignal[] = []
const eventSessions: string[] = []
let eventCallback: ((event?: string, data?: unknown) => void) | undefined

const job = {
  id: "job-1",
  kind: "prompt",
  label: "M13 job",
  owner: "agent-1",
  detail: "waiting for output",
  status: "running" as const,
  startedAt: Date.now() - 1000,
}
const childJob = {
  ...job,
  id: "job-2",
  label: "M13 child job",
  owner: "agent-2",
}

if (process.env.OCTO_M13_UI_TEST) {
  mock.module("@/utils/runtime-composition", () => ({
    downloadArtifact: (name: string) => artifactCalls.push(name),
    averageTtft: () => undefined,
    formatDuration: (value: number) => `${value}ms`,
    reasoningTokensFromTrace: () => undefined,
    useRuntimeComposition: () => ({
      trace: async (sessionID: string) => ({
        sessionID,
        dshSessionID: `dsh:${sessionID}`,
        fromSeq: 0,
        limit: 500,
        events: [],
        messages: [],
        trace: { turns: [] },
      }),
      usage: async () => ({
        usage: { uncachedInputTokens: 10, outputTokens: 20, cacheReadTokens: 3, cacheWriteTokens: 4 },
      }),
      teamTasks: async (sessionID: string) => {
        teamTaskCalls += 1
        if (teamDisabled) return { live: true, enabled: false, tasks: [] }
        if (sessionID === "ses_root2") {
          await new Promise((resolve) => setTimeout(resolve, 100))
          return { live: true, enabled: true, tasks: [] }
        }
        if (teamTaskCalls > 1) await new Promise((resolve) => setTimeout(resolve, 150))
        return {
          live: true,
          enabled: true,
          tasks: [
            {
              id: "task-1",
              revision: 1,
              subject: "M13 native task",
              description: "shared task",
              status: "in_progress",
              blockedBy: taskBlockedBy,
              writeScopes: ["a.txt"],
              ownerId: "agent-1",
              ownerName: "agent-1",
              ready: true,
              writeScopeWarnings: ["write scopes overlap with task-2"],
            },
          ],
        }
      },
      agentInstances: async (sessionID: string) => {
        if (sessionID === "ses_root2") {
          return {
            rootID: "dsh:root2",
            requestedID: "dsh:root2",
            instances: [
              { id: "dsh:root2", productSessionID: "ses_root2", status: "idle" },
              ...(includeLateChild
                ? [
                    {
                      id: "dsh:late2",
                      productSessionID: "ses_late2",
                      parentDSHSessionID: "root2",
                      title: "late agent 2",
                      status: "idle",
                      running: false,
                    },
                  ]
                : []),
            ],
          }
        }
        return {
          rootID: "dsh:root",
          requestedID: "dsh:root",
          instances: [
            { id: "dsh:root", productSessionID: "ses_root", status: "idle" },
            {
              id: untitledChild ? "dsh:ad46382f-ce4a-45a3-a432-84bedd5f4306" : "dsh:child",
              productSessionID: "ses_child",
              parentDSHSessionID: "root",
              ...(untitledChild ? {} : { title: "child agent" }),
              status: childStatus,
              ...(childCurrentTask ? { currentTask: childCurrentTask } : {}),
              running: true,
            },
            ...(includeLateChild
              ? [
                  {
                    id: "dsh:late",
                    productSessionID: "ses_late",
                    parentDSHSessionID: "root",
                    title: "late agent",
                    status: "idle",
                    running: false,
                  },
                ]
              : []),
          ],
        }
      },
      jobs: async (sessionID: string) => {
        jobsCalls.push(sessionID)
        if (jobsError) throw new Error("jobs read failed")
        if (hideJobs) return { live: true, jobs: [] }
        return {
          live: true,
          jobs:
            sessionID === "ses_root"
              ? [{ ...job, status: jobStatus }]
              : sessionID === "ses_child"
                ? [duplicateJob ? { ...job, status: jobStatus } : childJob]
                : [],
        }
      },
      jobRead: async (sessionID: string, jobID: string, from: number) => {
        jobReadCalls.push([sessionID, jobID, from])
        return {
          live: true,
          read: {
            text: `${largeOutput && from === 0 ? "x".repeat(60_000) : ""}${from === 0 ? "job output" : " more"}`,
            from,
            next: from + 10,
          },
        }
      },
      jobKill: async (sessionID: string, jobID: string) => {
        jobKillCalls.push([sessionID, jobID])
        if (stopOutcome === "already-finished") return { outcome: "already-finished" }
        jobStatus = "killed"
        if (failJobWait) jobsError = true
        return { outcome: "requested" }
      },
      interruptSubagent: async (sessionID: string, target: string) => {
        interruptCalls.push([sessionID, target])
      },
      teamTaskUpdate: async (sessionID: string, input: Record<string, unknown>) => {
        taskWriteCalls.push({ sessionID, input })
        if (taskWriteError !== undefined) throw taskWriteError
        return { live: true, task: { id: String(input.taskId), revision: Number(input.expectedRevision) + 1 } }
      },
      capabilities: async () => {
        if (capabilitiesError !== undefined) throw capabilitiesError
        return capabilitiesPayload
      },
      teamTaskCreate: async (sessionID: string, input: Record<string, unknown>) => {
        taskCreateCalls.push({ sessionID, input })
        if (taskWriteError !== undefined) throw taskWriteError
        return { live: true, task: { id: "task-new", revision: 1 } }
      },
      shareDeliverables: async (sessionID: string, files: Array<{ sessionID?: string; path: string }>) => {
        shareCalls.push({ sessionID, files })
        return {
          live: true,
          receiver: "simulated" as const,
          count: files.length,
          files: files.map((file) => ({ sessionID: file.sessionID ?? sessionID, path: file.path })),
        }
      },
      events: (sessionID: string, onEvent: (event?: string, data?: unknown) => void, signal?: AbortSignal) => {
        eventSubscribeCalls += 1
        eventSessions.push(sessionID)
        eventCallback = onEvent
        if (signal) eventSignals.push(signal)
        return new Promise<void>((resolve) => {
          signal?.addEventListener(
            "abort",
            () => {
              eventsAborted = true
              resolve()
            },
            { once: true },
          )
        })
      },
    }),
  }))
  mock.module("@/pages/make/components/octo-toast", () => ({
    showOctoToast: (options: { title?: string; description?: string; variant?: string }) => {
      toasts.push(options)
      return 1
    },
  }))
  mock.module("@/context/sync", () => ({
    useSync: () => ({
      session: { get: () => ({ slug: "dsh-root" }) },
      data: {
        get session_status() {
          return {
            ses_root: { type: "idle" },
            ses_root2: { type: root2Status() },
          }
        },
      },
    }),
  }))
  mock.module("@/context/language", () => ({
    useLanguage: () => ({
      t: (key: string, params?: Record<string, unknown>) =>
        params === undefined ? key : `${key}:${Object.values(params).join(",")}`,
    }),
  }))
  mock.module("@/context/sdk", () => ({
    useSDK: () => ({
      directory: "/tmp/ws",
      client: {
        session: {
          diff: async (input: { sessionID: string }) => {
            diffSessions.push(input.sessionID)
            return { data: diffData(input.sessionID) }
          },
        },
        file: {
          read: async (input: { path: string }) => {
            if (input.path === "missing.txt") throw new Error("missing")
            return {
              data: {
                type: "text",
                content: input.path === "moved.txt" ? "moved content" : "report content",
              },
            }
          },
        },
      },
    }),
  }))
}

const { NativeCollabPanel } = await import("./native-agent-panel")

afterAll(() => mock.restore())

const waitFor = async (check: () => boolean, timeout = 3000) => {
  const deadline = Date.now() + timeout
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  return check()
}

const openPanel = async (root: HTMLElement) => {
  expect(await waitFor(() => root.querySelector("[data-native-collab-toggle]") !== null)).toBe(true)
  const toggle = root.querySelector("[data-native-collab-toggle]") as HTMLButtonElement | null
  toggle?.click()
  return toggle
}

const diffData = (sessionID: string) =>
  sessionID === "ses_root2"
    ? []
    : sessionID === "ses_root"
      ? [
          { file: "report.md", patch: "+3", additions: 3, deletions: 0, status: "modified" },
          { file: "missing.txt", patch: "-1", additions: 0, deletions: 1, status: "deleted" },
        ]
      : [
          { file: "report.md", patch: "+1", additions: 1, deletions: 0, status: "modified" },
          { file: "moved-from.txt", patch: "-1", additions: 0, deletions: 1, status: "deleted" },
          { file: "moved.txt", patch: "+2", additions: 2, deletions: 0, status: "added" },
        ]

/** Member actions live in an overflow menu; open it before reaching for one. */
const openMemberMenu = async (root: HTMLElement) => {
  const menu = root.querySelector("[data-native-team-menu]") as HTMLButtonElement | null
  menu?.click()
  return waitFor(() => root.querySelector("[data-native-team-menu]")?.getAttribute("aria-expanded") === "true")
}

const describeM13 = process.env.OCTO_M13_UI_TEST ? describe : describe.skip

describeM13("M13 native collaboration panel", () => {
  const mountPanel = () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeCollabPanel, { sessionID: "ses_root" }), root)
    return { root, dispose }
  }
  const openTaskMenu = async (root: HTMLElement) => {
    await waitFor(() => root.querySelector("[data-native-team-task-menu]") !== null)
    const menu = root.querySelector("[data-native-team-task-menu]") as HTMLButtonElement
    menu.click()
    return waitFor(() => root.querySelector('[data-native-team-task-action="complete"]') !== null)
  }

  test("C01 hides a section only when the host positively declares it closed", async () => {
    capabilitiesPayload = {
      subagents: true,
      agentTeams: true,
      jobs: true,
      agentPresets: true,
      mcpManager: true,
      compaction: true,
      toolResultPruner: true,
      tokenMeter: true,
      exposed: { jobs: true },
      exposedDeclared: true,
    }
    const { root, dispose } = mountPanel()
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-job]") !== null)).toBe(true)
      expect(root.querySelector("[data-native-jobs-hint]")?.textContent).toContain("native.jobs.hint")
      expect(root.querySelector("[data-native-team-task]")).toBeNull()
      expect(root.querySelector("[data-native-team-member]")).toBeNull()
    } finally {
      capabilitiesPayload = undefined
      dispose()
      root.remove()
    }
  })

  test("C01 a failed capability read never hides a working section", async () => {
    capabilitiesError = new Error("offline")
    const { root, dispose } = mountPanel()
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-team-task]") !== null)).toBe(true)
      expect(await waitFor(() => root.querySelector("[data-native-job]") !== null)).toBe(true)
    } finally {
      capabilitiesError = undefined
      dispose()
      root.remove()
    }
  })

  test("C10 a task write carries the revision the row was read at", async () => {
    taskWriteCalls.length = 0
    const { root, dispose } = mountPanel()
    try {
      await openPanel(root)
      expect(await openTaskMenu(root)).toBe(true)
      const readsBefore = teamTaskCalls
      const complete = root.querySelector('[data-native-team-task-action="complete"]') as HTMLButtonElement
      complete.click()
      expect(await waitFor(() => taskWriteCalls.length > 0)).toBe(true)
      expect(taskWriteCalls[0]).toEqual({
        sessionID: "ses_root",
        input: { taskId: "task-1", expectedRevision: 1, action: "complete" },
      })
      // The board is re-read after a write instead of trusting the local row.
      expect(await waitFor(() => teamTaskCalls > readsBefore)).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("C10 a stale revision is a conflict, never an overwrite", async () => {
    taskWriteCalls.length = 0
    toasts.length = 0
    taskWriteError = Object.assign(new Error("the task moved; refresh before retrying"), {
      status: 409,
      code: "team-task/stale-revision",
    })
    const { root, dispose } = mountPanel()
    try {
      await openPanel(root)
      expect(await openTaskMenu(root)).toBe(true)
      const complete = root.querySelector('[data-native-team-task-action="complete"]') as HTMLButtonElement
      complete.click()
      expect(await waitFor(() => toasts.length > 0)).toBe(true)
      // Exactly one attempt: the conflict is reported, not retried blindly.
      expect(taskWriteCalls).toHaveLength(1)
      expect(toasts[0]?.title).toBe("native.team.conflict")
      expect(toasts[0]?.variant).toBe("warn")
    } finally {
      taskWriteError = undefined
      dispose()
      root.remove()
    }
  })

  test("C10 deleting a task needs a confirmation", async () => {
    taskWriteCalls.length = 0
    const { root, dispose } = mountPanel()
    try {
      await openPanel(root)
      expect(await openTaskMenu(root)).toBe(true)
      const remove = root.querySelector('[data-native-team-task-action="delete"]') as HTMLButtonElement
      remove.click()
      // The first click only arms the action.
      expect(taskWriteCalls).toHaveLength(0)
      expect(await waitFor(() => root.querySelector("[data-native-team-task-delete-confirm]") !== null)).toBe(true)
      const confirm = root.querySelector(
        "[data-native-team-task-delete-confirm] .octo-collab-button-danger",
      ) as HTMLButtonElement
      confirm.click()
      expect(await waitFor(() => taskWriteCalls.length > 0)).toBe(true)
      expect(taskWriteCalls[0]?.input.action).toBe("delete")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("C10 edits content and dependencies with the row's revision", async () => {
    taskWriteCalls.length = 0
    const { root, dispose } = mountPanel()
    try {
      await openPanel(root)
      expect(await openTaskMenu(root)).toBe(true)
      const edit = root.querySelector("[data-native-team-task-edit]") as HTMLButtonElement
      edit.click()
      expect(await waitFor(() => root.querySelector("[data-native-team-task-edit-form]") !== null)).toBe(true)
      const subject = root.querySelector("[data-native-team-task-edit-subject]") as HTMLInputElement
      subject.value = "renamed task"
      subject.dispatchEvent(new Event("input", { bubbles: true }))
      const save = root.querySelector("[data-native-team-task-edit-save]") as HTMLButtonElement
      save.click()
      expect(await waitFor(() => taskWriteCalls.length > 0)).toBe(true)
      expect(taskWriteCalls[0]?.input).toEqual({
        taskId: "task-1",
        expectedRevision: 1,
        action: "edit",
        subject: "renamed task",
        description: "shared task",
      })

      expect(await openTaskMenu(root)).toBe(true)
      const dependencies = root.querySelector("[data-native-team-task-dependencies]") as HTMLButtonElement
      dependencies.click()
      expect(await waitFor(() => root.querySelector("[data-native-team-task-dependencies-form]") !== null)).toBe(true)
      const input = root.querySelector("[data-native-team-task-dependencies-input]") as HTMLInputElement
      input.value = "task-2"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      const saveDependencies = root.querySelector("[data-native-team-task-dependencies-save]") as HTMLButtonElement
      saveDependencies.click()
      expect(await waitFor(() => taskWriteCalls.length > 1)).toBe(true)
      expect(taskWriteCalls[1]?.input).toEqual({
        taskId: "task-1",
        expectedRevision: 1,
        action: "set_dependencies",
        blockedBy: ["task-2"],
      })
    } finally {
      dispose()
      root.remove()
    }
  })

  test("C10 refuses a dependency set that would close a cycle", async () => {
    taskWriteCalls.length = 0
    const { root, dispose } = mountPanel()
    try {
      await openPanel(root)
      expect(await openTaskMenu(root)).toBe(true)
      const dependencies = root.querySelector("[data-native-team-task-dependencies]") as HTMLButtonElement
      dependencies.click()
      expect(await waitFor(() => root.querySelector("[data-native-team-task-dependencies-form]") !== null)).toBe(true)
      const input = root.querySelector("[data-native-team-task-dependencies-input]") as HTMLInputElement
      // The task would depend on itself.
      input.value = "task-1"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      const save = root.querySelector("[data-native-team-task-dependencies-save]") as HTMLButtonElement
      save.click()
      expect(await waitFor(() => root.querySelector("[data-native-team-task-dependencies-error]") !== null)).toBe(true)
      // Nothing reached the board.
      expect(taskWriteCalls).toHaveLength(0)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("C10 reassigns to a member's DSH session id and can unassign", async () => {
    taskWriteCalls.length = 0
    const { root, dispose } = mountPanel()
    try {
      await openPanel(root)
      expect(await openTaskMenu(root)).toBe(true)
      const reassign = root.querySelector("[data-native-team-task-reassign]") as HTMLButtonElement
      reassign.click()
      expect(await waitFor(() => root.querySelector("[data-native-team-task-reassign-form]") !== null)).toBe(true)
      const select = root.querySelector("[data-native-team-task-reassign-select]") as HTMLSelectElement
      // The member id reaches the board without the app's `dsh:` prefix.
      expect([...select.options].map((option) => option.value)).toEqual(["", "child"])
      select.value = "child"
      select.dispatchEvent(new Event("change", { bubbles: true }))
      const save = root.querySelector("[data-native-team-task-reassign-save]") as HTMLButtonElement
      save.click()
      expect(await waitFor(() => taskWriteCalls.length > 0)).toBe(true)
      expect(taskWriteCalls[0]?.input).toEqual({
        taskId: "task-1",
        expectedRevision: 1,
        action: "reassign",
        owner: "child",
      })

      expect(await openTaskMenu(root)).toBe(true)
      const again = root.querySelector("[data-native-team-task-reassign]") as HTMLButtonElement
      again.click()
      await waitFor(() => root.querySelector("[data-native-team-task-reassign-form]") !== null)
      const unassign = root.querySelector("[data-native-team-task-reassign-save]") as HTMLButtonElement
      unassign.click()
      expect(await waitFor(() => taskWriteCalls.length > 1)).toBe(true)
      expect(taskWriteCalls[1]?.input).toEqual({ taskId: "task-1", expectedRevision: 1, action: "reassign" })
    } finally {
      dispose()
      root.remove()
    }
  })

  test("C11 a failed member states the impact and offers re-dispatch", async () => {
    childStatus = "failed"
    const redelivered: Array<{ sessionID: string; name: string; path: string }> = []
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(NativeCollabPanel, {
          sessionID: "ses_root",
          onRedeliverMember: (member: { sessionID: string; name: string; path: string }) => redelivered.push(member),
        }),
      root,
    )
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-team-failed-note]") !== null)).toBe(true)
      // The alternative and its impact are visible without opening the menu.
      expect(root.querySelector("[data-native-team-failed-note]")?.textContent).toBe("native.team.redeliverHint")
      await openMemberMenu(root)
      const redeliver = root.querySelector("[data-native-team-redeliver]") as HTMLButtonElement | null
      expect(redeliver).not.toBeNull()
      redeliver?.click()
      expect(redelivered).toHaveLength(1)
      expect(redelivered[0]?.sessionID).toBe("ses_child")
      expect(redelivered[0]?.path).toContain("child agent")
    } finally {
      childStatus = "running"
      dispose()
      root.remove()
    }
  })

  test("C09 a task leads to the member that owns it", async () => {
    childCurrentTask = { id: "task-1", subject: "M13 native task", status: "in_progress" }
    openCalls.length = 0
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(NativeCollabPanel, {
          sessionID: "ses_root",
          onOpenSession: (id: string, kind: string) => openCalls.push([id, kind]),
        }),
      root,
    )
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-team-task-owner]") !== null)).toBe(true)
      const owner = root.querySelector("[data-native-team-task-owner]") as HTMLButtonElement | null
      owner?.click()
      expect(openCalls).toEqual([["ses_child", "child"]])
    } finally {
      childCurrentTask = undefined
      openCalls.length = 0
      dispose()
      root.remove()
    }
  })

  test("shows team, jobs and deliverables and wires output/stop/preview/interrupt", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const [session, setSession] = createSignal("ses_root")
    const dispose = render(
      () =>
        createComponent(NativeCollabPanel, {
          get sessionID() {
            return session()
          },
          onOpenSession: (id: string, kind: string) => openCalls.push([id, kind]),
          onOpenFile: (file: string) => fileCalls.push(file),
        }),
      root,
    )
    try {
      const toggle = await openPanel(root)
      expect(
        await waitFor(
          () =>
            root.querySelector("[data-native-team-task]") !== null &&
            root.querySelector("[data-native-job]") !== null &&
            root.querySelector("[data-native-deliverable]") !== null,
        ),
      ).toBe(true)
      expect(root.textContent).toContain("M13 native task")
      expect(root.textContent).toContain("write scopes overlap with task-2")
      expect(root.textContent).toContain("child agent")
      expect(root.textContent).toContain("M13 job")
      expect(root.textContent).toContain("M13 child job")
      expect(root.textContent).toContain("report.md")
      expect(root.textContent).toContain("moved.txt")
      expect(root.textContent).toContain("moved-from.txt")
      expect(root.textContent).toContain("missing.txt")

      const output = root.querySelector("[data-native-job-output]") as HTMLButtonElement | null
      output?.click()
      expect(
        await waitFor(() => root.querySelector("[data-native-job-output-text]")?.textContent?.includes("job output") === true),
      ).toBe(true)
      expect(jobReadCalls[0]).toEqual(["ses_root", "job-1", 0])
      expect(
        await waitFor(() =>
          jobReadCalls.some(([sessionID, jobID, from]) => sessionID === "ses_root" && jobID === "job-1" && from === 10),
        ),
      ).toBe(true)
      expect(await waitFor(() => root.textContent?.includes("job output more") === true)).toBe(true)

      // A job owned by a child session is read through that child session.
      const childJobEntry = [...root.querySelectorAll("[data-native-job]")].find((entry) =>
        entry.textContent?.includes("M13 child job"),
      )
      const childOutput = childJobEntry?.querySelector("[data-native-job-output]") as HTMLButtonElement | null
      childOutput?.click()
      expect(
        await waitFor(() => jobReadCalls.some(([sessionID, jobID]) => sessionID === "ses_child" && jobID === "job-2")),
      ).toBe(true)

      const stop = root.querySelector("[data-native-job-stop]") as HTMLButtonElement | null
      stop?.click()
      // Stopping is destructive: the first click only arms the button.
      expect(jobKillCalls).toEqual([])
      expect(stop?.textContent).toBe("native.jobs.stopConfirm")
      stop?.click()
      expect(await waitFor(() => jobKillCalls.length === 1)).toBe(true)
      expect(jobKillCalls).toEqual([["ses_root", "job-1"]])

      const preview = root.querySelector("[data-native-deliverable-preview]") as HTMLButtonElement | null
      preview?.click()
      expect(await waitFor(() => fileCalls.length === 1)).toBe(true)
      expect(fileCalls).toEqual(["report.md"])

      // A29: duplicate reports collapse to one source; a child-owned moved
      // file keeps its source and can be previewed; a missing file is called out.
      const deliverables = [...root.querySelectorAll("[data-native-deliverable]")]
      expect(deliverables.filter((entry) => entry.textContent?.includes("report.md"))).toHaveLength(1)
      const movedEntry = deliverables.find((entry) => entry.textContent?.includes("moved.txt"))
      expect(movedEntry?.textContent).toContain("child agent")
      const movedPreview = movedEntry?.querySelector("[data-native-deliverable-preview]") as HTMLButtonElement | null
      movedPreview?.click()
      expect(await waitFor(() => fileCalls.includes("moved.txt"))).toBe(true)
      const reportEntry = deliverables.find((entry) => entry.textContent?.includes("report.md"))
      const reportExport = reportEntry?.querySelector("[data-native-deliverable-export]") as HTMLButtonElement | null
      reportExport?.click()
      expect(await waitFor(() => artifactCalls.includes("report.md"))).toBe(true)
      const missingEntry = deliverables.find((entry) => entry.textContent?.includes("missing.txt"))
      const missingPreview = missingEntry?.querySelector("[data-native-deliverable-preview]") as HTMLButtonElement | null
      missingPreview?.click()
      expect(
        await waitFor(
          () => root.querySelector("[data-native-deliverable-error]")?.textContent?.includes("native.deliverables.missing") === true,
        ),
      ).toBe(true)
      expect(fileCalls).not.toContain("missing.txt")

      const share = root.querySelector("[data-native-deliverable-share]") as HTMLButtonElement | null
      expect(share?.disabled).toBe(false)
      share?.click()
      expect(await waitFor(() => root.querySelector("[data-native-share-confirm]") !== null)).toBe(true)
      // A30: cancelling sends nothing, even after a previous generation was
      // interrupted and the user re-entered the session.
      const cancel = root.querySelector("[data-native-share-cancel]") as HTMLButtonElement | null
      cancel?.click()
      expect(root.querySelector("[data-native-share-confirm]")).toBeNull()
      expect(shareCalls).toEqual([])

      share?.click()
      expect(await waitFor(() => root.querySelector("[data-native-share-confirm]") !== null)).toBe(true)
      const confirm = root.querySelector("[data-native-share-confirm-action]") as HTMLButtonElement | null
      confirm?.click()
      expect(await waitFor(() => shareCalls.length === 1)).toBe(true)
      expect(shareCalls).toEqual([
        {
          sessionID: "ses_root",
          files: [{ sessionID: "ses_root", path: "report.md" }],
        },
      ])
      expect(await waitFor(() => root.querySelector("[data-native-share-receipt]")?.textContent?.includes("1") === true)).toBe(true)

      expect(await openMemberMenu(root)).toBe(true)
      const interrupt = root.querySelector("[data-native-team-interrupt]") as HTMLButtonElement | null
      interrupt?.click()
      expect(await waitFor(() => root.querySelector("[data-native-team-interrupt-confirm]") !== null)).toBe(true)
      expect(root.textContent).toContain("native.team.interruptConfirm:child agent")
      const confirmInterrupt = root.querySelector(
        "[data-native-team-interrupt-confirm] button",
      ) as HTMLButtonElement | null
      confirmInterrupt?.click()
      expect(await waitFor(() => interruptCalls.length === 1)).toBe(true)
      expect(interruptCalls).toEqual([["ses_root", "ses_child"]])

      // Jumping into the child session is an explicit user action.
      const enter = root.querySelector("[data-native-team-enter]") as HTMLButtonElement | null
      expect(enter).not.toBeNull()
      enter?.click()
      expect(openCalls).toContainEqual(["ses_child", "child"])

      // Collapsing releases the event subscription; reopening re-subscribes
      // and refreshes the panel (A27 reconnect path).
      toggle?.click()
      expect(await waitFor(() => eventsAborted)).toBe(true)
      const subscriptions = eventSubscribeCalls
      toggle?.click()
      expect(await waitFor(() => eventSubscribeCalls > subscriptions)).toBe(true)
      expect(await waitFor(() => root.querySelector("[data-native-job]") !== null)).toBe(true)

      // A18: switching sessions clears the old aggregate immediately, drops a
      // stale in-flight refresh, aborts its listeners and loads the new session.
      const signalsBeforeSwitch = eventSignals.length
      const callsBeforeTrigger = teamTaskCalls
      void eventCallback?.()
      await new Promise((resolve) => setTimeout(resolve, 350))
      expect(teamTaskCalls).toBeGreaterThan(callsBeforeTrigger)
      const callsBeforeSwitch = teamTaskCalls
      setSession("ses_root2")
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(root.querySelector("[data-native-team-task]")).toBeNull()
      expect(root.querySelector("[data-native-job]")).toBeNull()
      expect(root.querySelector("[data-native-deliverable]")).toBeNull()
      expect(eventSignals.slice(0, signalsBeforeSwitch).every((signal) => signal.aborted)).toBe(true)
      expect(eventSessions).toContain("ses_root2")
      expect(await waitFor(() => teamTaskCalls > callsBeforeSwitch)).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 180))
      expect(root.querySelector("[data-native-team-task]")).toBeNull()
      expect(root.querySelector("[data-native-job]")).toBeNull()
      expect(root.querySelector("[data-native-deliverable]")).toBeNull()
      expect(await waitFor(() => root.querySelector("[data-native-collab-panel]") === null)).toBe(true)
      expect(session()).toBe("ses_root2")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("keeps the newest output tail and stops polling once the job settles", async () => {
    jobStatus = "running"
    largeOutput = true
    jobsError = false
    stopOutcome = "requested"
    jobReadCalls.length = 0
    jobKillCalls.length = 0
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeCollabPanel, { sessionID: "ses_root" }),
      root,
    )
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-job]") !== null)).toBe(true)
      const output = root.querySelector("[data-native-job-output]") as HTMLButtonElement | null
      output?.click()
      expect(
        await waitFor(() => root.querySelector("[data-native-job-output-text]")?.textContent?.includes("job output") === true),
      ).toBe(true)
      expect(root.textContent).toContain("native.jobs.outputOmitted")
      const stop = root.querySelector("[data-native-job-stop]") as HTMLButtonElement | null
      stop?.click()
      stop?.click()
      expect(await waitFor(() => root.textContent?.includes("native.jobs.stopConfirmed") === true)).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 800))
      const reads = jobReadCalls.length
      await new Promise((resolve) => setTimeout(resolve, 1200))
      expect(jobReadCalls.length).toBe(reads)
    } finally {
      largeOutput = false
      jobStatus = "running"
      dispose()
      root.remove()
    }
  })

  test("a read error does not masquerade as an empty job list", async () => {
    jobsError = true
    largeOutput = false
    jobStatus = "running"
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeCollabPanel, { sessionID: "ses_root" }),
      root,
    )
    try {
      await openPanel(root)
      expect(await waitFor(() => root.textContent?.includes("jobs read failed") === true)).toBe(true)
      expect(root.textContent).not.toContain("native.jobs.none")
    } finally {
      jobsError = false
      dispose()
      root.remove()
    }
  })

  test("subscribes to a team member discovered after the panel opened", async () => {
    includeLateChild = false
    jobsError = false
    largeOutput = false
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeCollabPanel, { sessionID: "ses_root" }),
      root,
    )
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-team-member]") !== null)).toBe(true)
      includeLateChild = true
      void eventCallback?.()
      expect(await waitFor(() => eventSessions.includes("ses_late"))).toBe(true)
    } finally {
      includeLateChild = false
      dispose()
      root.remove()
    }
  })

  test("streaming deltas do not trigger a full diff refresh", async () => {
    jobsError = false
    largeOutput = false
    includeLateChild = false
    jobStatus = "running"
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeCollabPanel, { sessionID: "ses_root" }),
      root,
    )
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-job]") !== null)).toBe(true)
      expect(eventCallback).toBeDefined()
      const calls = teamTaskCalls
      eventCallback?.("part.delta")
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(teamTaskCalls).toBe(calls)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("distinguishes a job that ended naturally from a confirmed stop", async () => {
    jobStatus = "running"
    stopOutcome = "already-finished"
    jobsError = false
    failJobWait = false
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeCollabPanel, { sessionID: "ses_root" }),
      root,
    )
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-job]") !== null)).toBe(true)
      const stop = root.querySelector("[data-native-job-stop]") as HTMLButtonElement | null
      stop?.click()
      stop?.click()
      expect(await waitFor(() => root.textContent?.includes("native.jobs.stopNatural") === true)).toBe(true)
    } finally {
      stopOutcome = "requested"
      dispose()
      root.remove()
    }
  })

  test("a stop-result read failure is reported as unknown, not as a stop", async () => {
    jobStatus = "running"
    stopOutcome = "requested"
    jobsError = false
    failJobWait = true
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeCollabPanel, { sessionID: "ses_root" }),
      root,
    )
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-job]") !== null)).toBe(true)
      const stop = root.querySelector("[data-native-job-stop]") as HTMLButtonElement | null
      stop?.click()
      stop?.click()
      expect(await waitFor(() => root.textContent?.includes("native.jobs.stopError") === true)).toBe(true)
    } finally {
      failJobWait = false
      jobsError = false
      dispose()
      root.remove()
    }
  })

  test("hides the panel when a session has no collaboration data", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativeCollabPanel, { sessionID: "ses_root2" }),
      root,
    )
    try {
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(root.querySelector("[data-native-collab-panel]")).toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })
  test("discovers a late member while busy and collapsed", async () => {
    includeLateChild = false
    setRoot2Status("busy")
    const before = eventSubscribeCalls
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeCollabPanel, { sessionID: "ses_root2" }), root)
    try {
      expect(await waitFor(() => eventSubscribeCalls > before, 3000)).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(root.querySelector("[data-native-collab-toggle]")).toBeNull()
      includeLateChild = true
      eventCallback?.("raw")
      expect(await waitFor(() => root.querySelector("[data-native-collab-toggle]") !== null, 3000)).toBe(true)
    } finally {
      includeLateChild = false
      setRoot2Status("idle")
      dispose()
      root.remove()
    }
  })

  test("shows a waiting member and the blocked task reason", async () => {
    childStatus = "waiting"
    childCurrentTask = { subject: "Waiting for answer" }
    taskBlockedBy = ["task-0"]
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeCollabPanel, { sessionID: "ses_root" }), root)
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-team-member]") !== null, 3000)).toBe(true)
      expect(root.textContent).toContain("waiting")
      expect(root.textContent).toContain("Waiting for answer")
      expect(root.textContent).toContain("native.team.blockedBy:task-0")
    } finally {
      childStatus = "running"
      childCurrentTask = undefined
      taskBlockedBy = []
      dispose()
      root.remove()
    }
  })

  test("inserts a stable member reference with the owning session id", async () => {
    childStatus = "running"
    childCurrentTask = undefined
    taskBlockedBy = []
    const references: Array<{ sessionID: string; name: string; path: string }> = []
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(NativeCollabPanel, {
          sessionID: "ses_root",
          onReferenceMember: (member) => references.push(member),
        }),
      root,
    )
    try {
      await openPanel(root)
      expect(await openMemberMenu(root)).toBe(true)
      expect(await waitFor(() => root.querySelector("[data-native-team-reference]") !== null, 3000)).toBe(true)
      const reference = root.querySelector("[data-native-team-reference]") as HTMLButtonElement
      reference.click()
      expect(references).toEqual([
        { sessionID: "ses_child", name: "child agent", path: "dsh:root/child agent" },
      ])
    } finally {
      childStatus = "running"
      dispose()
      root.remove()
    }
  })

  test("opens an on-demand inspector and usage for a member", async () => {
    childStatus = "running"
    childCurrentTask = undefined
    taskBlockedBy = []
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeCollabPanel, { sessionID: "ses_root" }), root)
    try {
      await openPanel(root)
      expect(await openMemberMenu(root)).toBe(true)
      expect(await waitFor(() => root.querySelector("[data-native-team-inspect]") !== null, 3000)).toBe(true)
      const inspect = root.querySelector("[data-native-team-inspect]") as HTMLButtonElement
      inspect.click()
      expect(await waitFor(() => root.querySelector("[data-native-member-inspector]") !== null, 3000)).toBe(true)
      expect(root.querySelector("[data-agent-inspector]")).not.toBeNull()
      expect(
        await waitFor(
          () => root.querySelector("[data-agent-usage-input]")?.textContent?.includes("10") === true,
          3000,
        ),
      ).toBe(true)
      expect(root.querySelector("[data-agent-usage-output]")?.textContent).toContain("20")
    } finally {
      childStatus = "running"
      dispose()
      root.remove()
    }
  })

  test("deduplicates the same background job across the member family and shows its owner", async () => {
    duplicateJob = true
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeCollabPanel, { sessionID: "ses_root" }), root)
    try {
      await openPanel(root)
      expect(
        await waitFor(() => root.querySelectorAll("[data-native-job]").length === 1, 3000),
      ).toBe(true)
      expect(root.querySelector("[data-native-job-owner]")?.textContent).toContain("native.jobs.owner:agent-1")
      expect(root.querySelector("[data-native-job-detail]")?.textContent).toContain(
        "native.jobs.detail:waiting for output",
      )
    } finally {
      duplicateJob = false
      dispose()
      root.remove()
    }
  })

  test("shows only the sections that have content and localizes statuses", async () => {
    hideJobs = true
    jobsError = false
    largeOutput = false
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeCollabPanel, { sessionID: "ses_root" }), root)
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-team-task]") !== null, 3000)).toBe(true)
      expect(await waitFor(() => root.querySelector("[data-native-deliverable]") !== null, 3000)).toBe(true)
      expect(root.querySelector('[data-native-collab-section="jobs"]')).toBeNull()
      expect(root.textContent).not.toContain("native.jobs.none")
      expect(root.querySelector("[data-native-team-task-status]")?.textContent).toBe("native.team.status.in_progress")
      expect(root.querySelector("[data-native-team-member-status]")?.textContent).toBe("native.team.memberStatus.running")
      expect(root.querySelector("[data-native-deliverable-status]")?.textContent).toBe(
        "native.deliverables.status.modified",
      )
    } finally {
      hideJobs = false
      dispose()
      root.remove()
    }
  })

  test("a member without a title falls back to a short id", async () => {
    untitledChild = true
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeCollabPanel, { sessionID: "ses_root" }), root)
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-team-member]") !== null, 3000)).toBe(true)
      const enter = root.querySelector("[data-native-team-enter]") as HTMLButtonElement | null
      expect(enter?.textContent).toBe("dsh:ad46382f")
      expect(enter?.getAttribute("title")).toBe("dsh:ad46382f-ce4a-45a3-a432-84bedd5f4306")
    } finally {
      untitledChild = false
      dispose()
      root.remove()
    }
  })

  test("team mode off replaces the empty board with a single notice", async () => {
    teamDisabled = true
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeCollabPanel, { sessionID: "ses_root" }), root)
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-team-member]") !== null, 3000)).toBe(true)
      expect(root.textContent).toContain("native.team.closed")
      expect(root.textContent).not.toContain("native.team.noTasks")
    } finally {
      teamDisabled = false
      dispose()
      root.remove()
    }
  })

  test("a board write re-reads only the task board", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeCollabPanel, { sessionID: "ses_root" }), root)
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-team-task]") !== null, 3000)).toBe(true)
      // The opening read walks team → members → jobs → files; wait for the
      // last section before counting what a board write re-reads.
      expect(await waitFor(() => root.querySelector("[data-native-deliverable]") !== null, 3000)).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 100))
      const teamCalls = teamTaskCalls
      const jobsBefore = jobsCalls.length
      const diffsBefore = diffSessions.length
      eventCallback?.("raw", { type: "raw", eventType: "team/task" })
      expect(await waitFor(() => teamTaskCalls > teamCalls, 3000)).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(jobsCalls.length).toBe(jobsBefore)
      expect(diffSessions.length).toBe(diffsBefore)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("a file summary re-reads only that session's diff", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeCollabPanel, { sessionID: "ses_root" }), root)
    try {
      await openPanel(root)
      expect(await waitFor(() => root.querySelector("[data-native-deliverable]") !== null, 3000)).toBe(true)
      const jobsBefore = jobsCalls.length
      const diffsBefore = diffSessions.length
      eventCallback?.("raw", { type: "raw", eventType: "workspace/changes" })
      expect(await waitFor(() => diffSessions.length > diffsBefore, 3000)).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(diffSessions.slice(diffsBefore)).toEqual(["ses_child"])
      expect(jobsCalls.length).toBe(jobsBefore)
      expect(root.querySelectorAll("[data-native-deliverable]")).toHaveLength(4)
    } finally {
      dispose()
      root.remove()
    }
  })

})
