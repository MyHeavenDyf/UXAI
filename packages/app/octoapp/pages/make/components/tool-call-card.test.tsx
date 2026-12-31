import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import type { ToolCallInfo, ToolCallStatus } from "./tool-call-card"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "tool-call-card-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { ToolCallGroupCard, toolGroupStatus } = await import("./tool-call-card")
const { FileOpsSummary, deriveFileOps } = await import("./file-ops-summary")

function call(id: string, status: ToolCallStatus = "done", name = "bash"): ToolCallInfo {
  return { id, name, status, input: { command: `cmd-${id}` } }
}

function calls(count: number, status: ToolCallStatus = "done", prefix = "call"): ToolCallInfo[] {
  return Array.from({ length: count }, (_, index) => call(`${prefix}-${index}`, status))
}

test("工具摘要和悬浮提示隐藏设计路径，保留真实参数和普通项目路径", () => {
  const path = "D:\\workspace\\.octo\\ABC123xy\\index.html"
  const tools: ToolCallInfo[] = [
    { ...call("glob", "done", "glob"), input: { pattern: ".octo/ABC123xy/**" } },
    { ...call("search", "done", "search"), input: { query: ".octo/ABC123xy/index.html" } },
    { ...call("bash"), input: { command: `cat "${path}"` } },
    { ...call("read", "error", "read"), filePath: path, error: `File not found: ${path}\n\nDid you mean one of these?\n${path}.bak` },
    { ...call("edit", "done", "edit"), filePath: "src/output/index.html" },
    { ...call("read-placeholder", "error", "read"), filePath: path, error: "File not found: D:\\octo-new-project\\[设计文件]" },
    { ...call("edit-spaces", "done", "edit"), filePath: "/work/.octo/首页/图标 ABC123xy.png" },
    { ...call("design", "done", "octo-d2c_get_design_data"), input: { input: "##ABC123xy##" } },
  ]
  const original = structuredClone(tools)
  const container = document.createElement("div")
  const dispose = render(() => createComponent(ToolCallGroupCard, { calls: tools }), container)
  try {
    const rows = [...container.querySelectorAll<HTMLElement>("[data-tool-call-id]")]
    expect(rows).toHaveLength(tools.length)
    for (const row of rows) expect(row.textContent + row.title).not.toMatch(/\.octo|ABC123xy|workspace|octo-new-project/)
    expect(rows[0].textContent).toContain("设计文件或目录")
    expect(rows[1].textContent).toContain("设计文件 index.html")
    expect(rows[2].title).toBe('cat "设计文件 index.html"')
    expect(rows[3].textContent).toContain("未找到设计文件 index.html")
    expect(rows[4].title).toBe("src/output/index.html")
    expect(rows[5].textContent).toContain("未找到设计文件或目录")
    expect(rows[6].title).toBe("设计文件")
    expect(tools).toEqual(original)
  } finally {
    dispose()
  }
})

test("普通任务保留会话文档和命令参数，设计稿调用只隐藏自己的口令", () => {
  const path = "/work/.octo/ses_example/outputs/report.docx"
  const command = "echo input:username"
  const tools: ToolCallInfo[] = [
    { ...call("read", "done", "read"), filePath: path },
    { ...call("bash"), input: { command } },
    { ...call("cache", "done", "read"), filePath: "/work/.octo/cache202/items.json" },
    { ...call("notes", "done", "read"), filePath: "/work/.octo/ses_regular/outputs/D2C_notes/index.html" },
  ]
  expect(deriveFileOps(tools)[0]).toMatchObject({ path, name: "report.docx" })
  expect(deriveFileOps(tools).map((entry) => entry.name)).toEqual(["report.docx", "items.json", "index.html"])
  const container = document.createElement("div")
  const [items, setItems] = createSignal(tools)
  const dispose = render(() => createComponent(ToolCallGroupCard, {
    get calls() { return items() },
    expandedGroups: { "read:cache": true },
  }), container)
  const row = (id: string) => container.querySelector<HTMLElement>('[data-tool-call-id="' + id + '"]')!
  try {
    expect(row("read").title).toBe(path)
    expect(row("bash").title).toBe(command)
    expect(row("cache").title).toBe(tools[2].filePath!)
    expect(row("notes").title).toBe(tools[3].filePath!)
    setItems([
      ...tools,
      { ...call("design", "done", "octo-d2c_get_design_data"), input: { input: "##Ax12Bc34##" } },
      { ...call("download"), input: { command: "unzip Ax12Bc34.zip" } },
    ])
    expect(row("download").title).toBe("unzip ***.zip")
    expect(row("read").title).toBe(path)
    expect(row("bash").title).toBe(command)
  } finally {
    dispose()
  }
})

test("文件摘要按原路径分组，同名设计文件独立计数且标签和悬浮提示隐藏路径", () => {
  const first = "/work/.octo/ABC123xy/index.html"
  const tools: ToolCallInfo[] = [
    { ...call("a", "done", "read"), filePath: first },
    { ...call("b", "error", "read"), filePath: "/work/.octo/ZYX456ab/index.html" },
    { ...call("c", "done", "edit"), filePath: first },
    { ...call("d", "done", "read"), filePath: "src/index.html" },
    { ...call("design", "done", "octo-d2c_get_design_data"), input: { input: "ABC123xy" } },
  ]
  expect(deriveFileOps(tools).map((entry) => entry.status)).toEqual(["done", "error", "done"])
  const container = document.createElement("div")
  const dispose = render(() => createComponent(FileOpsSummary, { calls: tools }), container)
  try {
    expect(container.textContent).toContain("编辑 1 · 读取 3")
    const rows = [...container.querySelectorAll<HTMLElement>("[title]")]
    expect(rows.map((row) => row.title)).toEqual(["设计文件 index.html", "设计文件 index.html", "src/index.html"])
    expect(rows.map((row) => row.querySelector("span")?.textContent)).toEqual(["设计文件 index.html", "设计文件 index.html", "index.html"])
  } finally {
    dispose()
  }
})

test("tool group status counts success, failure, running and cancelled separately", () => {
  expect(toolGroupStatus(calls(19))).toMatchObject({ label: "19 成功", tone: "done" })
  expect(toolGroupStatus([...calls(18), call("failed", "error")])).toMatchObject({
    label: "18 成功 · 1 失败",
    tone: "warning",
  })
  expect(toolGroupStatus([...calls(17), call("failed", "error"), call("running", "running")])).toMatchObject({
    label: "运行中 · 1 失败",
    tone: "running",
  })
  expect(toolGroupStatus([...calls(18), call("running", "running")])).toMatchObject({
    label: "运行中",
    tone: "running",
  })
  expect(toolGroupStatus(calls(19, "error"))).toMatchObject({ label: "19 失败", tone: "danger" })
  expect(toolGroupStatus([...calls(18), call("cancelled", "cancelled")])).toMatchObject({
    label: "18 成功 · 1 已取消",
    tone: "muted",
  })
})

test("expanded tool group keeps identity and open state when calls update", async () => {
  const [current, setCurrent] = createSignal(calls(19, "running"))
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(ToolCallGroupCard, {
        get calls() {
          return current()
        },
      }),
    container,
  )
  try {
    const toggle = container.querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(toggle).not.toBeNull()
    expect(toggle!.getAttribute("aria-expanded")).toBe("false")
    toggle!.click()
    expect(toggle!.getAttribute("aria-expanded")).toBe("true")
    expect(container.querySelectorAll("[data-tool-call-id]").length).toBe(19)
    const rows = Array.from(container.querySelectorAll("[data-tool-call-id]"))

    // 19 -> 20 条，且 running 变为 done/error；分组与条目节点都应复用、展开状态保持。
    setCurrent(
      Array.from({ length: 20 }, (_, index) =>
        call(`call-${index}`, index === 0 ? "done" : index === 1 ? "error" : "running"),
      ),
    )
    await Bun.sleep(0)
    expect(container.querySelector("[data-tool-group-toggle]")).toBe(toggle)
    expect(toggle!.getAttribute("aria-expanded")).toBe("true")
    expect(container.querySelectorAll("[data-tool-call-id]").length).toBe(20)
    const nextRows = Array.from(container.querySelectorAll("[data-tool-call-id]"))
    expect(nextRows.slice(0, 19).every((node, index) => node === rows[index])).toBe(true)

    // 用户主动收起后，新增调用不能自动展开。
    toggle!.click()
    expect(toggle!.getAttribute("aria-expanded")).toBe("false")
    setCurrent(calls(21, "done"))
    await Bun.sleep(0)
    expect(container.querySelector("[data-tool-group-toggle]")).toBe(toggle)
    expect(toggle!.getAttribute("aria-expanded")).toBe("false")
  } finally {
    dispose()
    container.remove()
  }
})

test("non-contiguous same-family groups stay independent", async () => {
  const [current, setCurrent] = createSignal([
    call("bash-1", "running"),
    call("bash-2", "running"),
    call("read-1", "done", "read"),
    call("bash-3", "running"),
    call("bash-4", "running"),
  ])
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(ToolCallGroupCard, {
        get calls() {
          return current()
        },
      }),
    container,
  )
  try {
    const first = container.querySelector<HTMLButtonElement>('[data-tool-group-key="bash:bash-1"] [data-tool-group-toggle]')
    const second = container.querySelector<HTMLButtonElement>('[data-tool-group-key="bash:bash-3"] [data-tool-group-toggle]')
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(container.querySelector('[data-tool-group-key="bash:bash-2"]')).toBeNull()

    first!.click()
    expect(first!.getAttribute("aria-expanded")).toBe("true")
    expect(second!.getAttribute("aria-expanded")).toBe("false")

    second!.click()
    expect(first!.getAttribute("aria-expanded")).toBe("true")
    expect(second!.getAttribute("aria-expanded")).toBe("true")

    // 同类型分组追加调用后各自保持展开。
    setCurrent([...current(), call("bash-5", "done")])
    await Bun.sleep(0)
    expect(container.querySelector('[data-tool-group-key="bash:bash-1"] [data-tool-group-toggle]')?.getAttribute("aria-expanded")).toBe("true")
    expect(container.querySelector('[data-tool-group-key="bash:bash-3"] [data-tool-group-toggle]')?.getAttribute("aria-expanded")).toBe("true")
  } finally {
    dispose()
    container.remove()
  }
})
