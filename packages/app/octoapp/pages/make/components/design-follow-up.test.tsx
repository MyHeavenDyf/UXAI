import { plugin } from "bun"
import { expect, test } from "bun:test"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "design-follow-up-dom-test",
  setup(build) {
    build.onLoad({ filter: /design-follow-up\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { DesignFollowUp } = await import("./design-follow-up")

function mount(tasks: string[]) {
  const container = document.createElement("div")
  document.body.append(container)
  const actions: string[] = []
  const [props, update] = createStore({
    tasks,
    disabled: false,
    onContinue: () => actions.push("continue"),
    onDismiss: () => actions.push("dismiss"),
  })
  const dispose = render(() => createComponent(DesignFollowUp, props), container)
  return {
    container,
    actions,
    update,
    [Symbol.dispose]() {
      dispose()
      container.remove()
    },
  }
}

test("只有待处理需求才显示确认，长文本和标记原样展示", () => {
  using card = mount([])
  expect(card.container.querySelector("section")).toBeNull()
  const tasks = ["顶部导航改为深色", "增加 <input>，保留 [示例](https://example.org)\n" + "x".repeat(512)]
  card.update("tasks", tasks)
  const panel = card.container.querySelector("section")!
  expect(panel.getAttribute("aria-labelledby")).toBe(panel.querySelector("h3")!.id)
  expect(Array.from(panel.querySelectorAll("li"), (item) => item.textContent)).toEqual(tasks)
  expect(panel.querySelector("input, a")).toBeNull()
  expect(card.actions).toEqual([])
  card.update("tasks", [])
  expect(card.container.querySelector("button")).toBeNull()
})

test("确认和暂不修改分别触发对应操作，禁用期间不能重复提交", () => {
  using card = mount(["增加搜索框"])
  const buttons = Array.from(card.container.querySelectorAll("button"))
  expect(buttons.map((button) => button.textContent)).toEqual(["继续修改", "暂不修改"])
  card.update("disabled", true)
  for (const button of buttons) {
    expect(button.disabled).toBe(true)
    button.click()
  }
  expect(card.actions).toEqual([])
  card.update("disabled", false)
  buttons[0].click()
  expect(card.actions).toEqual(["continue"])
  buttons[1].click()
  expect(card.actions).toEqual(["continue", "dismiss"])
})
