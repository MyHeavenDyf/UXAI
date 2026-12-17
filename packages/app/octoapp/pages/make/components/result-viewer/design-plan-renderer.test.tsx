/**
 * 「编辑」快速双击不能建出两个 Vditor(任务书 M9-29)。
 *
 * 回归形态:initEditor 只在 vditorInstance 已存在时早退,而 `import("vditor")` 是异步的 ——
 * 第二次点击到达时实例还没建,于是又走一遍,动态 import 回来后建出第二个实例,第一个泄漏。
 *
 * 这里不打桩组件逻辑:用 vite-plugin-solid 真编译 design-plan-renderer.tsx,只把
 * vditor / vditor 的 css / 主题与 Markdown 这几个外部依赖换成最小替身(主题 context 用了
 * import.meta.glob,bun 下必须替身)。
 */
import { describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "design-plan-renderer-dom-test",
  setup(build) {
    build.onLoad({ filter: /design-plan-renderer\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid view could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

type FakeVditor = { destroyed: boolean; value: string }
const created: FakeVditor[] = []
let failNextConstruct = false

class VditorStub {
  destroyed = false
  value: string
  constructor(_el: HTMLElement, options: { value?: string }) {
    if (failNextConstruct) {
      failNextConstruct = false
      throw new Error("vditor 构造失败(测试替身)")
    }
    this.value = options.value ?? ""
    created.push(this)
  }
  getValue() {
    return this.value
  }
  setTheme() {}
  destroy() {
    this.destroyed = true
  }
}

// 真实 vditor 有 23MB,动态 import 要几十毫秒;替身必须同样「慢」才能复现双击竞态
// (import 秒回时,第一次点击的实例会在第二次点击的 rAF 之前就建好,竞态不复现)。
const IMPORT_DELAY_MS = 40

mock.module("vditor", async () => {
  await Bun.sleep(IMPORT_DELAY_MS)
  return { default: VditorStub }
})
mock.module("vditor/dist/index.css", async () => {
  await Bun.sleep(IMPORT_DELAY_MS)
  return {}
})
mock.module("@opencode-ai/ui/theme/context", () => ({ useTheme: () => ({ mode: () => "light" }) }))
mock.module("@opencode-ai/ui/markdown", () => ({ Markdown: () => null }))

const { DesignPlanRenderer } = await import("./design-plan-renderer")

const mount = () => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(
    () =>
      createComponent(DesignPlanRenderer, {
        content: "# 方案",
        title: "策略",
        confirmed: false,
        onConfirm: () => {},
      }),
    root,
  )
  return { root, dispose }
}

const button = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll("button")].find((item) => item.textContent?.includes(text))

const settle = () => new Promise((resolve) => setTimeout(resolve, 200))

describe("DesignPlanRenderer 编辑器初始化", () => {
  test("快速双击「编辑」只创建一个 Vditor 实例", async () => {
    created.length = 0
    const { root, dispose } = mount()
    try {
      const edit = button(root, "编辑")!
      edit.click()
      edit.click()
      await settle()
      expect(created.length).toBe(1)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("切回预览后实例被销毁,再点编辑重新建一个(不会复用已销毁的实例)", async () => {
    created.length = 0
    const { root, dispose } = mount()
    try {
      const edit = button(root, "编辑")!
      const preview = button(root, "预览")!
      edit.click()
      await settle()
      expect(created.length).toBe(1)
      preview.click()
      expect(created[0]!.destroyed).toBe(true)
      edit.click()
      await settle()
      expect(created.length).toBe(2)
      expect(created[1]!.destroyed).toBe(false)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("组件卸载时,懒加载回来后不再建实例", async () => {
    created.length = 0
    const { root, dispose } = mount()
    try {
      button(root, "编辑")!.click()
      dispose()
      await settle()
      expect(created.length).toBe(0)
    } finally {
      root.remove()
    }
  })

  test("初始化失败后 in-flight promise 被清掉,再点编辑能重新初始化", async () => {
    created.length = 0
    failNextConstruct = true
    const { root, dispose } = mount()
    try {
      const edit = button(root, "编辑")!
      edit.click()
      await settle()
      expect(created.length).toBe(0)
      edit.click()
      await settle()
      expect(created.length).toBe(1)
    } finally {
      dispose()
      root.remove()
    }
  })
})
