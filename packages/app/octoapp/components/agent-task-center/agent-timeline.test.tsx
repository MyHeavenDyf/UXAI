import { describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { RuntimeTrace } from "../../utils/runtime-composition"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "agent-timeline-dom-test",
  setup(build) {
    build.onLoad({ filter: /agent-timeline\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string") {
        throw new Error("Solid view could not be compiled")
      }
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { AgentTimeline } = await import("./agent-timeline")

const trace: RuntimeTrace = {
  sessionID: "ses_a",
  dshSessionID: "dsh:a",
  fromSeq: 0,
  limit: 500,
  events: [
    { type: "turn/start", seq: 4, time: 1, data: { turn: 1 } },
    { type: "tool/call", seq: 5, time: 2, data: { callId: "call-1", name: "bash" } },
    { type: "tool/result", seq: 6, time: 3, data: { message: { toolCallId: "call-1", content: [] } } },
    { type: "step/start", seq: 7, time: 4, data: { turn: 1, step: 1 } },
  ],
  messages: [],
  trace: { turns: [], toolCalls: [] },
  nextFromSeq: 7,
  hasMore: true,
}

const mount = (props: Partial<Parameters<typeof AgentTimeline>[0]>) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(AgentTimeline, props), root)
  return { root, dispose }
}

describe("agent timeline", () => {
  test("renders real events and filters by event type", async () => {
    const { root, dispose } = mount({ trace })
    try {
      expect(root.querySelectorAll("[data-agent-timeline-event]")).toHaveLength(4)
      const select = root.querySelector("[data-agent-timeline-filter] select") as HTMLSelectElement | null
      expect(select).not.toBeNull()
      if (select) {
        select.value = "tool/call"
        select.dispatchEvent(new Event("change", { bubbles: true }))
      }
      await Bun.sleep(10)
      expect(root.querySelectorAll("[data-agent-timeline-event]")).toHaveLength(1)
      expect(root.querySelector('[data-agent-timeline-type="tool/call"]')).not.toBeNull()
      if (select) {
        select.value = "all"
        select.dispatchEvent(new Event("change", { bubbles: true }))
      }
      const stepSelect = root.querySelector("[data-agent-timeline-step-filter]") as HTMLSelectElement | null
      expect(stepSelect).not.toBeNull()
      if (stepSelect) {
        stepSelect.value = "1:1"
        stepSelect.dispatchEvent(new Event("change", { bubbles: true }))
      }
      await Bun.sleep(10)
      expect(root.querySelectorAll("[data-agent-timeline-event]")).toHaveLength(1)
      expect(root.querySelector('[data-agent-timeline-type="step/start"]')).not.toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("shows loading, error and empty states without synthesizing events", () => {
    const loading = mount({ loading: true })
    try {
      expect(loading.root.querySelector("[data-agent-timeline-loading]")).not.toBeNull()
      expect(loading.root.querySelector("[data-agent-timeline-event]")).toBeNull()
    } finally {
      loading.dispose()
      loading.root.remove()
    }

    const error = mount({ error: "boom" })
    try {
      expect(error.root.querySelector("[data-agent-timeline-error]")?.textContent).toContain("boom")
      expect(error.root.querySelector("[data-agent-timeline-event]")).toBeNull()
    } finally {
      error.dispose()
      error.root.remove()
    }

    const empty = mount({})
    try {
      expect(empty.root.querySelector("[data-agent-timeline-empty]")).not.toBeNull()
      expect(empty.root.querySelector("[data-agent-timeline-event]")).toBeNull()
    } finally {
      empty.dispose()
      empty.root.remove()
    }
  })

  test("loads more through the cursor callback", () => {
    const onLoadMore = mock(() => {})
    const { root, dispose } = mount({ trace, hasMore: true, onLoadMore })
    try {
      const button = root.querySelector("[data-agent-timeline-load-more]") as HTMLButtonElement | null
      expect(button).not.toBeNull()
      button?.click()
      expect(onLoadMore).toHaveBeenCalledTimes(1)
    } finally {
      dispose()
      root.remove()
    }
  })
})
