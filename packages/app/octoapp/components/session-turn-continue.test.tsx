import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { Message } from "@opencode-ai/sdk/v2"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "session-turn-continue-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { SessionTurn } = await import("@opencode-ai/ui/session-turn")
const { DataProvider, DialogProvider, FileComponentProvider } = await import("@opencode-ai/ui/context")

const sessionID = "ses_continue"
const userID = "msg_user"
const assistantID = "msg_assistant"

const user: Message = {
  id: userID,
  sessionID,
  role: "user",
  time: { created: 1 },
  agent: "build",
  model: { providerID: "test", modelID: "test-model" },
  tools: {},
}

const assistant: Message = {
  id: assistantID,
  sessionID,
  role: "assistant",
  time: { created: 2 },
  parentID: userID,
  modelID: "test-model",
  providerID: "test",
  mode: "primary",
  agent: "build",
  path: { cwd: "/tmp", root: "/tmp" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  error: {
    name: "LocalInterruptionError",
    data: { message: "模型凭证已变更，请重试", reason: "auth-changed" },
  },
}

function mount(input: { active: boolean; onContinue?: () => void }) {
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(DialogProvider, {
        get children() {
          return createComponent(FileComponentProvider, {
            component: () => null,
            get children() {
              return createComponent(DataProvider, {
                data: {
                  session: [],
                  session_status: { [sessionID]: { type: input.active ? "busy" : "idle" } },
                  session_diff: {},
                  message: {},
                  part: {},
                },
                directory: "/tmp",
                get children() {
                  return createComponent(SessionTurn, {
                    sessionID,
                    messageID: userID,
                    messages: [user, assistant],
                    actions: input.onContinue ? { onContinue: input.onContinue } : {},
                    active: input.active,
                    status: { type: input.active ? "busy" : "idle" },
                  })
                },
              })
            },
          })
        },
      }),
    container,
  )
  return { container, dispose }
}

test("shows continue for an interrupted idle turn and invokes the action", () => {
  const calls: string[] = []
  const mounted = mount({ active: false, onContinue: () => calls.push("continue") })
  try {
    const button = mounted.container.querySelector<HTMLButtonElement>('[data-slot="session-turn-continue"] button')
    expect(button?.textContent).toContain("Continue generating")
    button?.click()
    expect(calls).toEqual(["continue"])
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test.each([{ active: true, onContinue: true }, { active: false, onContinue: false }])(
  "hides continue when active or action is unavailable",
  (input) => {
    const mounted = mount({
      active: input.active,
      onContinue: input.onContinue ? () => {} : undefined,
    })
    try {
      expect(mounted.container.querySelector('[data-slot="session-turn-continue"]')).toBeNull()
    } finally {
      mounted.dispose()
      mounted.container.remove()
    }
  },
)
