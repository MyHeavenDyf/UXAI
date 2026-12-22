import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import type { SessionStatus } from "@opencode-ai/sdk/v2"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "session-retry-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { SessionRetry } = await import("@opencode-ai/ui/session-retry")

function mount(status: SessionStatus, show: () => boolean) {
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(SessionRetry, {
        get status() {
          return status
        },
        get show() {
          return show()
        },
      }),
    container,
  )
  return { container, dispose }
}

test("shows a lightweight retry status only after two seconds", async () => {
  const next = Date.now() + 3_000
  const mounted = mount(
    { type: "retry", attempt: 1, message: "rate limit", next } as SessionStatus,
    () => true,
  )
  try {
    expect(mounted.container.querySelector('[data-slot="session-turn-retry"]')).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 2_100))
    const retry = mounted.container.querySelector('[data-slot="session-turn-retry"]')
    expect(retry?.textContent).toContain("已达到每分钟请求限制，正在等待恢复…")
    expect(mounted.container.querySelector(".error-card")).toBeNull()
    expect(retry?.querySelector('[data-component="spinner"]')).not.toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("clears the delayed retry status when recovery ends early", async () => {
  const [show, setShow] = createSignal(true)
  const mounted = mount(
    { type: "retry", attempt: 1, message: "service unavailable", next: Date.now() + 3_000 } as SessionStatus,
    show,
  )
  try {
    await new Promise((resolve) => setTimeout(resolve, 100))
    setShow(false)
    await new Promise((resolve) => setTimeout(resolve, 2_100))
    expect(mounted.container.querySelector('[data-slot="session-turn-retry"]')).toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})
