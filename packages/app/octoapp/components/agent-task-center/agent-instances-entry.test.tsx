import { describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, type JSX } from "solid-js"
import { render } from "solid-js/web"
import type { RuntimeAgentInstances } from "../../utils/runtime-composition"

// Bun's default JSX transform is React's; compile the two Solid views used by
// the titlebar entry exactly like the other task-center DOM tests.
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "agent-instances-entry-dom-test",
  setup(build) {
    build.onLoad({ filter: /agent-(?:instances-entry|topology)\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid view could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

// The real popover is a Kobalte portal; its trigger/panel composition is what
// this test verifies. Mount the trigger and panel directly so the view can be
// rendered in happy-dom without the UI package's JSX transform.
mock.module("@opencode-ai/ui/popover", () => ({
  Popover: (props: { trigger?: JSX.Element; children?: JSX.Element }): JSX.Element => [props.trigger, props.children],
}))

const { AgentInstancesEntry, AgentInstancesEntryView } = await import("./agent-instances-entry")

const instances: RuntimeAgentInstances = {
  rootID: "dsh:root",
  requestedID: "dsh:root",
  instances: [
    { id: "dsh:root", productSessionID: "ses_owner", preset: "octo-passthrough", status: "idle", live: true },
    {
      id: "dsh:a",
      productSessionID: "ses_a",
      parentInstanceID: "dsh:root",
      preset: "octo_make",
      agent: "octo_make",
      status: "running",
    },
    {
      id: "dsh:b",
      productSessionID: "ses_b",
      parentInstanceID: "dsh:root",
      preset: "octo_make",
      agent: "octo_make",
      status: "waiting_tool",
    },
    {
      id: "dsh:g",
      productSessionID: "ses_g",
      parentInstanceID: "dsh:a",
      preset: "octo_make",
      status: "succeeded",
    },
  ],
}

const mount = (input: { count: number; instances?: RuntimeAgentInstances }) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(
    () =>
      createComponent(AgentInstancesEntryView, {
        count: input.count,
        label: "Agents",
        title: "Agent topology",
        sessionID: "ses_owner",
        instances: input.instances,
      }),
    root,
  )
  return { root, dispose }
}

describe("agent instances titlebar entry", () => {
  test("renders the trigger count and the no-plan instance tree", () => {
    const { root, dispose } = mount({ count: instances.instances.length, instances })
    try {
      const entry = root.querySelector("[data-agent-instances-entry]")
      expect(entry).not.toBeNull()
      expect(entry?.textContent).toContain("Agents")
      expect(entry?.textContent).toContain("4")
      expect(root.querySelector("[data-agent-instances-panel]")).not.toBeNull()
      expect(root.querySelectorAll("[data-agent-topology-node]")).toHaveLength(4)
      expect(root.querySelector('[data-agent-topology-node="instance:dsh:g"]')).not.toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("stays hidden when the session has no instances", () => {
    const { root, dispose } = mount({ count: 0, instances: { requestedID: "dsh:root", instances: [] } })
    try {
      expect(root.querySelector("[data-agent-instances-entry]")).toBeNull()
      expect(root.textContent).toBe("")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("mounts in the titlebar without a SyncProvider", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(AgentInstancesEntry, {
          sessionID: "ses_owner",
          instances,
          language: { t: (key: string) => key },
          onOpenSession: () => {},
        }),
      root,
    )
    try {
      expect(root.querySelector("[data-agent-instances-entry]")).not.toBeNull()
      expect(root.querySelectorAll("[data-agent-topology-node]")).toHaveLength(4)
    } finally {
      dispose()
      root.remove()
    }
  })
})
