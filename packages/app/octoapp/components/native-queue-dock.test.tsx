import { afterAll, afterEach, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import { SubmitReceipts } from "@/context/submit-receipt"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "native-queue-dock-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const [sessionSlug, setSessionSlug] = createSignal<string | undefined>("dsh-test")
const [running, setRunning] = createSignal(true)
const [agentRunning, setAgentRunning] = createSignal(true)
let queue: Array<{ id: string; source: { kind: string }; content: Array<Record<string, unknown>> }> = []
const calls: Array<{ itemId: string; action: string; text?: string }> = []
const eventSignals: AbortSignal[] = []
const eventCallbacks: Array<(event?: string, data?: unknown) => void> = []
const projectionCalls: string[] = []

const projection = async () => ({
  live: true,
  units: ["inbox"],
  values: {
    inbox: {
      "next-turn": queue,
      "next-step": [],
    },
  },
  asOfSeq: 1,
})

const agentInstances = async () => ({
  rootID: "dsh:ses_q",
  requestedID: "dsh:ses_q",
  instances: [
    {
      id: "dsh:ses_q",
      dshSessionID: "ses_q",
      productSessionID: "ses_q",
      status: agentRunning() ? "running" : "idle",
      running: agentRunning(),
    },
  ],
})

if (process.env.OCTO_M13_UI_TEST) {
  mock.module("@/utils/runtime-composition", () => ({
    downloadArtifact: () => {},
    useRuntimeComposition: () => ({
      projection,
      agentInstances,
      events: (_id: string, onEvent: (event?: string, data?: unknown) => void, signal?: AbortSignal) => {
        eventCallbacks.push(onEvent)
        return new Promise<void>((resolve) => {
          if (signal) eventSignals.push(signal)
          signal?.addEventListener("abort", () => resolve(), { once: true })
        })
      },
      queueAction: async (_id: string, input: { itemId: string; action: string; text?: string }) => {
        calls.push(input)
        if (input.action === "remove") queue = queue.filter((item) => item.id !== input.itemId)
        if (input.action === "edit" && input.text !== undefined) {
          queue = queue.map((item) =>
            item.id === input.itemId ? { ...item, content: [{ type: "text", text: input.text! }] } : item,
          )
        }
        return { accepted: true }
      },
    }),
  }))
  mock.module("@/context/sync", () => ({
    useSync: () => ({
      session: { get: (id: string) => (id === "ses_q" ? { slug: sessionSlug() } : undefined) },
      data: {
        session_status: {
          ses_q: { type: running() ? "busy" : "idle" },
        },
      },
    }),
  }))
  mock.module("@/context/language", () => ({
    useLanguage: () => ({
      t: (key: string, params?: Record<string, string | number>) =>
        params ? `${key}:${Object.values(params).join(",")}` : key,
    }),
  }))
  mock.module("@/pages/make/components/octo-toast", () => ({ showOctoToast: () => 1 }))
}

const { NativeQueueDock } = await import("./native-queue-dock")

afterEach(() => {
  queue = []
  calls.length = 0
  eventCallbacks.length = 0
  projectionCalls.length = 0
  setRunning(true)
  setAgentRunning(true)
  SubmitReceipts.reset()
})

describe("M13 native queue dock", () => {
  const skip = process.env.OCTO_M13_UI_TEST ? test : test.skip

  skip("renders DSH queue rows and hides internal goal prompts", async () => {
    queue = [
      { id: "user-1", source: { kind: "user" }, content: [{ type: "text", text: "先检查首页" }] },
      { id: "goal-1", source: { kind: "goal" }, content: [{ type: "text", text: "<goal_round>internal</goal_round>" }] },
    ]
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeQueueDock, { sessionID: "ses_q" }), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-native-queue-dock]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-native-queue-dock]")).not.toBeNull()
      expect(root.textContent).toContain("先检查首页")
      expect(root.textContent).not.toContain("<goal_round>")
      expect(root.querySelector('[data-queue-item="user-1"]')).not.toBeNull()
      expect(root.querySelector('[data-queue-item="goal-1"]')).toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("removes a host queue item through the runtime route", async () => {
    queue = [
      { id: "user-1", source: { kind: "user" }, content: [{ type: "text", text: "first" }] },
      { id: "user-2", source: { kind: "user" }, content: [{ type: "text", text: "second" }] },
    ]
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeQueueDock, { sessionID: "ses_q" }), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-native-queue-dock]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      // Two rows default to the collapsed DSH header.
      const header = root.querySelector(".octo-queue-header") as HTMLButtonElement | null
      expect(header).not.toBeNull()
      header?.click()
      const remove = root.querySelector('[data-queue-item="user-1"] .octo-queue-action[aria-label="native.queue.remove"]') as HTMLButtonElement | null
      expect(remove).not.toBeNull()
      remove?.click()
      for (let attempt = 0; attempt < 80 && calls.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(calls).toEqual([{ itemId: "user-1", action: "remove" }])
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("renders the local in-flight submission echo and edit action", async () => {
    queue = [{ id: "user-1", source: { kind: "user" }, content: [{ type: "text", text: "original" }] }]
    SubmitReceipts.start("ses_q", "msg-pending", undefined, "new in-flight text")
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeQueueDock, { sessionID: "ses_q" }), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-submission-echo]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-submission-echo]")).not.toBeNull()
      expect(root.textContent).toContain("new in-flight text")
      for (let attempt = 0; attempt < 80 && !root.querySelector(".octo-queue-header"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const header = root.querySelector(".octo-queue-header") as HTMLButtonElement | null
      header?.click()
      for (let attempt = 0; attempt < 80 && !root.querySelector('[data-queue-item="user-1"]'); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const edit = root.querySelector('[data-queue-item="user-1"] .octo-queue-action[aria-label="native.queue.edit"]') as HTMLButtonElement | null
      expect(edit).not.toBeNull()
      edit?.click()
      for (let attempt = 0; attempt < 80 && !root.querySelector(".octo-queue-edit"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const input = root.querySelector(".octo-queue-edit") as HTMLInputElement | null
      expect(input).not.toBeNull()
      input!.value = "edited text"
      input!.dispatchEvent(new Event("input", { bubbles: true }))
      const save = root.querySelector('[data-queue-item="user-1"] .octo-queue-action[aria-label="native.queue.save"]') as HTMLButtonElement | null
      expect(save).not.toBeNull()
      save?.click()
      for (let attempt = 0; attempt < 80 && calls.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(calls).toEqual([{ itemId: "user-1", action: "edit", text: "edited text" }])
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("keeps ambiguous same-text receipts pending instead of guessing by order", async () => {
    queue = [{ id: "host-1", source: { kind: "user" }, content: [{ type: "text", text: "same" }] }]
    SubmitReceipts.start("ses_q", "msg-1", undefined, "same")
    SubmitReceipts.start("ses_q", "msg-2", undefined, "same")
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeQueueDock, { sessionID: "ses_q" }), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-native-queue-dock]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const header = root.querySelector(".octo-queue-header") as HTMLButtonElement | null
      header?.click()
      for (let attempt = 0; attempt < 80 && !root.querySelector('[data-queue-item="host-1"]'); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector('[data-queue-item="host-1"]')).not.toBeNull()
      expect(root.querySelectorAll("[data-submission-echo]").length).toBe(2)
      expect(root.querySelector("[data-native-queue-stop-hint]")?.textContent).toContain("native.queue.stopHint")
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("keeps an accepted submission visible until the host row arrives", async () => {
    SubmitReceipts.start("ses_q", "msg-queued", undefined, "still queued", false)
    SubmitReceipts.queued("ses_q", "msg-queued")
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeQueueDock, { sessionID: "ses_q" }), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-submission-echo]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-submission-echo]")).not.toBeNull()
      expect(root.textContent).toContain("still queued")
      queue = [{ id: "host-queued", source: { kind: "user" }, content: [{ type: "text", text: "still queued" }] }]
      eventCallbacks.at(-1)?.()
      for (let attempt = 0; attempt < 80 && !root.querySelector('[data-queue-item="host-queued"]'); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector('[data-queue-item="host-queued"]')).not.toBeNull()
      expect(root.querySelector("[data-submission-echo]")).toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("disables edit for a queue item with an attachment", async () => {
    queue = [
      {
        id: "user-att",
        source: { kind: "user" },
        content: [
          { type: "text", text: "with file" },
          { type: "file", attachment: { name: "a.pdf" } },
        ],
      },
    ]
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeQueueDock, { sessionID: "ses_q" }), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-native-queue-dock]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const edit = root.querySelector(
        '[data-queue-item="user-att"] .octo-queue-action[aria-label="native.queue.edit"]',
      ) as HTMLButtonElement | null
      expect(edit).not.toBeNull()
      expect(edit?.disabled).toBe(true)
      expect(edit?.title).toContain("native.queue.editUnsupported")
    } finally {
      dispose()
      root.remove()
    }
  })

  skip("enables steering from the live agent even when sync status lags", async () => {
    queue = [{ id: "user-1", source: { kind: "user" }, content: [{ type: "text", text: "queued" }] }]
    setRunning(false)
    setAgentRunning(true)
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => createComponent(NativeQueueDock, { sessionID: "ses_q" }), root)
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-native-queue-dock]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const steer = root.querySelector(
        '.octo-queue-row .octo-queue-action[aria-label="native.queue.steer"]',
      ) as HTMLButtonElement | null
      for (let attempt = 0; attempt < 80 && steer?.disabled; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(steer).not.toBeNull()
      expect(steer?.disabled).toBe(false)
    } finally {
      dispose()
      root.remove()
    }
  })
})

afterAll(() => {
  mock.restore()
  setSessionSlug("dsh-test")
  setRunning(true)
  setAgentRunning(true)
})
