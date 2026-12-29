import { afterEach, expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import { createComponent } from "solid-js"
import { isServer, render } from "solid-js/web"
import solid from "vite-plugin-solid"
import type { ToolCallInfo } from "./components/tool-call-card"
import type { DesktopApi } from "./lib/electron-api"

// Run with --conditions=browser --preload ./happydom.ts so the real dialog can mount.
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "design-tool-log-test",
  setup(build) {
    build.onLoad(
      { filter: /(?:tool-call-card|tool-error-dialog|tool-diagnostics|dialog|i18n|icon-button|icon|button)\.tsx$/ },
      async (args) => {
        const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
        if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
          throw new Error(`Cannot compile ${args.path}`)
        return { contents: result.code, loader: "ts" }
      },
    )
  },
})

const it = isServer ? test.skip : test
let dispose: (() => void) | undefined
const api = typeof window !== "undefined" && Object.getOwnPropertyDescriptor(window, "api")
afterEach(() => {
  dispose?.()
  if (typeof window === "undefined") return
  if (api) Object.defineProperty(window, "api", api)
  else Reflect.deleteProperty(window, "api")
})

function desktop(
  value: Pick<DesktopApi, "saveFilePicker" | "writeFileBuffer" | "exportToolDiagnostics" | "toolDiagnosticsEnabled" | "showDesignPreviewLog">,
) {
  Object.defineProperty(window, "api", { value, configurable: true })
}

async function mount(calls: ToolCallInfo[]) {
  const { DialogProvider } = await import("@opencode-ai/ui/context/dialog")
  const { ToolCallGroupCard } = await import("./components/tool-call-card")
  const root = document.createElement("div")
  document.body.append(root)
  const cleanup = render(
    () =>
      createComponent(DialogProvider, {
        get children() {
          return createComponent(ToolCallGroupCard, { calls })
        },
      }),
    root,
  )
  dispose = () => {
    cleanup()
    root.remove()
  }
}

function buttons(text: string) {
  return Array.from(document.querySelectorAll("button")).filter((button) => button.textContent?.includes(text))
}

const dialog = () => document.querySelector('[role="dialog"]')

it("单次失败可查看工具名、调用 ID 和多行错误原文", async () => {
  await mount([
    {
      name: "octo-d2c_get_design_data",
      status: "error",
      callID: "call_123",
      error: "无法读取设计稿\nSQLite: no such column: data",
    },
  ])
  expect(buttons("查看日志")).toHaveLength(1)
  buttons("查看日志")[0].click()
  expect(dialog()?.textContent).toContain("octo-d2c_get_design_data")
  expect(dialog()?.textContent).toContain("call_123")
  expect(dialog()?.textContent).toContain("无法读取设计稿\nSQLite: no such column: data")
})

it("折叠组只汇总失败记录，展开后可单独查看，打开日志不切换折叠状态", async () => {
  await mount([
    { name: "probe", status: "error", error: "超时" },
    { name: "probe", status: "done", output: "成功输出" },
    { name: "probe", status: "error", error: "连接中断" },
  ])
  expect(buttons("查看日志")).toHaveLength(1)
  buttons("查看日志")[0].click()
  expect(dialog()?.textContent).toContain("超时")
  expect(dialog()?.textContent).toContain("连接中断")
  expect(dialog()?.textContent).not.toContain("成功输出")
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  await Bun.sleep(120)
  expect(dialog()).toBeNull()
  expect(buttons("查看日志")).toHaveLength(1)
  buttons("x3")[0].click()
  expect(buttons("查看日志")).toHaveLength(3)
  buttons("查看日志")[2].click()
  expect(dialog()?.textContent).toContain("连接中断")
  expect(dialog()?.textContent).not.toContain("超时")
})

it("完成态的 MCP 失败和非零退出码仍有日志，正常完成与运行中没有入口", async () => {
  const { toolCallResult } = await import("./components/tool-call-card")
  await mount([
    {
      name: "octo-d2c_get_design_data",
      ...toolCallResult(
        {
          status: "completed",
          metadata: { mcpIsError: true },
          output: "MCP 连接失败",
        },
        "call_mcp",
      ),
    },
    {
      name: "bash",
      ...toolCallResult(
        {
          status: "completed",
          metadata: { exit: 127, truncated: true },
          output: "command not found",
        },
        "call_bash",
      ),
    },
    { name: "read", ...toolCallResult({ status: "completed", metadata: { exit: 0 }, output: "ok" }, "ok") },
    { name: "write", ...toolCallResult({ status: "running" }, "writing") },
  ])
  expect(buttons("查看日志")).toHaveLength(2)
  buttons("查看日志")[0].click()
  expect(dialog()?.textContent).toContain("MCP 连接失败")
  buttons("查看日志")[1].click()
  expect(dialog()?.textContent).toContain("退出码 127")
  expect(dialog()?.textContent).toContain("command not found")
  expect(dialog()?.textContent).toContain("已截断")
})

it("按已配置的服务名识别 MCP 工具，优先匹配更长的服务名", async () => {
  const { mcpCall } = await import("./components/tool-call-card")
  const servers = ["octo", "octo-d2c", "内网.tool"]
  expect(mcpCall("octo-d2c_get_design_data", servers)).toEqual({ server: "octo-d2c", tool: "get_design_data" })
  expect(mcpCall("octo_read", servers)).toEqual({ server: "octo", tool: "read" })
  expect(mcpCall("___tool_ping", servers)).toEqual({ server: "内网.tool", tool: "ping" })
  expect(mcpCall("read", servers)).toBeUndefined()
  expect(mcpCall("octo-d2c_get_design_data", [])).toBeUndefined()
})

it("MCP 调用成功也能查看服务名、耗时、入参和返回，凭据已隐藏", async () => {
  const { toolCallResult } = await import("./components/tool-call-card")
  await mount([
    {
      name: "octo-d2c_read_design",
      mcp: { server: "octo-d2c", tool: "read_design" },
      input: { url: "https://design.test/f?token=secret-value&node=1", headers: '{"token":"secret-value"}' },
      ...toolCallResult(
        {
          status: "completed",
          output: '{"title":"登录页","auth":{"password":"secret-value"}}',
          time: { start: 1735700000000, end: 1735700001234 },
        },
        "call_ok",
      ),
    },
  ])
  // 工具名含 read，仍按 MCP 展示。
  expect(document.body.textContent).toContain("MCPocto-d2c · read_design1.2 秒完成")
  expect(buttons("查看日志")).toHaveLength(0)
  buttons("查看详情")[0].click()
  const text = dialog()?.textContent
  expect(text).toContain("MCP 调用详情")
  expect(text).toContain("耗时 1.2 秒")
  expect(text).toContain("call_ok")
  expect(text).toContain("入参")
  expect(text).toContain("node=1")
  expect(text).toContain("返回")
  expect(text).toContain('"title": "登录页"')
  expect(text).not.toContain("secret-value")
})

it("读取设计文件失败的弹窗和导出使用相同提示，原调用不变", async () => {
  const files: string[] = []
  desktop({
    saveFilePicker: async () => "/tmp/read-error.txt",
    writeFileBuffer: async (_, bytes) => { files.push(new TextDecoder().decode(bytes)) },
  })
  const filePath = "D:\\octo-new-project\\.octo\\Ax12Bc34\\首页 PC\\index.html"
  const call = { name: "read", input: { filePath }, status: "error", error: "File not found: " + filePath } as const
  await mount([call])
  buttons("查看日志")[0].click()
  buttons("导出日志")[0].click()
  await Bun.sleep(0)
  for (const text of [dialog()?.textContent, files[0]]) {
    expect(text).toContain("未找到设计文件 index.html")
    expect(text).not.toMatch(/\.octo|Ax12Bc34|octo-new-project|\[设计文件\]/)
  }
  expect(call.error).toBe("File not found: " + filePath)
  expect(call.input.filePath).toBe(filePath)
})

it("设计稿调用的详情、复制和导出均隐藏口令与原始下载目录", async () => {
  const copied: string[] = []
  const files: string[] = []
  desktop({
    saveFilePicker: async () => "/tmp/design.txt",
    writeFileBuffer: async (_, bytes) => {
      files.push(new TextDecoder().decode(bytes))
    },
  })
  const write = spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => {
    copied.push(text)
  })
  try {
    const name = "octo-d2c_get_design_data"
    const mcp = { server: "octo-d2c", tool: "get_design_data" }
    await mount([
      { name, mcp, status: "done", input: { input: "##Ax12Bc34##" }, output: "轮询 input:Ax12Bc34" },
      {
        name, mcp, status: "done", input: { task: "input:Ax12Bc34" },
        output: "下载完成\n分享口令 Ax12Bc34（Ax12Bc34.zip）\n- /repo/.octo/Ax12Bc34/index.html",
      },
    ])
    buttons("查看详情")[0].click()
    buttons("复制")[3].click()
    buttons("导出日志")[0].click()
    await Bun.sleep(0)
    for (const text of [files[0], copied[0], dialog()?.textContent]) {
      expect(text).toContain("下载完成")
      expect(text).toContain("设计文件 index.html")
      expect(text).not.toContain("Ax12Bc34")
      expect(text).not.toContain(".octo")
    }
  } finally {
    write.mockRestore()
  }
})

it("MCP 失败显示错误，运行中可先看入参，同组一次列出全部调用并可导出", async () => {
  const file = { path: "", text: "" }
  desktop({
    saveFilePicker: async (opts) => "/tmp/" + opts?.defaultPath,
    writeFileBuffer: async (path, bytes) => {
      file.path = path
      file.text = new TextDecoder().decode(bytes)
    },
  })
  const { toolCallResult } = await import("./components/tool-call-card")
  const mcp = { server: "octo-d2c", tool: "probe" }
  await mount([
    {
      name: "octo-d2c_probe",
      mcp,
      input: { node: "失败的节点" },
      ...toolCallResult({ status: "completed", metadata: { mcpIsError: true }, output: "MCP 连接失败" }, "call_1"),
    },
    { name: "octo-d2c_probe", mcp, input: { node: "运行中的节点" }, ...toolCallResult({ status: "running" }, "call_2") },
  ])
  expect(buttons("查看详情")).toHaveLength(1)
  buttons("查看详情")[0].click()
  expect(dialog()?.textContent).toContain("错误")
  expect(dialog()?.textContent).toContain("调用还没结束")
  buttons("导出日志")[0].click()
  await Bun.sleep(0)
  expect(file.path).toContain("octo-mcp-calls-")
  for (const text of [file.text, dialog()?.textContent]) {
    expect(text).toContain("失败的节点")
    expect(text).toContain("MCP 连接失败")
    expect(text).toContain("运行中的节点")
  }
})

it("较长的返回默认折叠，可展开，也可复制完整内容", async () => {
  const copied: string[] = []
  const write = spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => {
    copied.push(text)
  })
  try {
    const output = Array.from({ length: 40 }, (_, index) => `第 ${index} 行`).join("\n")
    await mount([{ name: "octo-d2c_probe", mcp: { server: "octo-d2c", tool: "probe" }, status: "done", output }])
    buttons("查看详情")[0].click()
    const block = Array.from(dialog()?.querySelectorAll("pre") ?? [])[1]
    expect(block.style.maxHeight).toBe("220px")
    expect(buttons("展开全部")).toHaveLength(1)
    buttons("展开全部")[0].click()
    expect(block.style.maxHeight).toBe("")
    buttons("复制")[1].click()
    await Bun.sleep(0)
    expect(copied).toEqual([output])
    expect(buttons("已复制")).toHaveLength(1)
  } finally {
    write.mockRestore()
  }
})

it("桌面端导出本组全部失败日志，保留多行错误并隐藏常见凭据和原始入参", async () => {
  const file = { path: "", text: "" }
  desktop({
    saveFilePicker: async (opts) => "/tmp/" + opts?.defaultPath,
    writeFileBuffer: async (path, bytes) => {
      file.path = path
      file.text = new TextDecoder().decode(bytes)
    },
  })
  const { toolCallResult } = await import("./components/tool-call-card")
  await mount([
    {
      name: "probe",
      input: { query: "private-input" },
      ...toolCallResult(
        {
          status: "error",
          error: "请求失败\nAuthorization: Bearer secret-value\nHTTP 403",
          time: { end: 1735700000000 },
        },
        "call_1",
      ),
    },
    { name: "probe", status: "done", output: "private-output" },
    { name: "probe", status: "error", error: '读取失败\n{"token":"secret-value"}', callID: "call_3" },
  ])
  buttons("查看日志")[0].click()
  expect(buttons("导出日志")).toHaveLength(1)
  buttons("导出日志")[0].click()
  await Bun.sleep(0)
  expect(file.path).toMatch(/^\/tmp\/.+\.txt$/)
  for (const text of [file.text, dialog()?.textContent]) {
    expect(text).toContain("请求失败\nAuthorization")
    expect(text).toContain("HTTP 403")
    expect(text).toContain("call_1")
    expect(text).toContain("读取失败")
    expect(text).toContain("call_3")
    expect(text).not.toContain("secret-value")
    expect(text).not.toContain("private-")
  }
})

it("取消保存不写文件，写入失败可保留弹窗并重试", async () => {
  let path: string | null = null
  const writes: string[] = []
  desktop({
    saveFilePicker: async () => path,
    writeFileBuffer: async (file) => {
      writes.push(file)
      if (file === "locked.txt") throw new Error("permission denied")
    },
  })
  await mount([{ name: "probe", status: "error" }])
  buttons("查看日志")[0].click()
  expect(dialog()?.textContent).toContain("工具未返回具体错误信息")
  buttons("导出日志")[0].click()
  await Bun.sleep(0)
  expect(writes).toHaveLength(0)
  path = "locked.txt"
  buttons("导出日志")[0].click()
  await Bun.sleep(0)
  expect(dialog()?.textContent).toContain("导出失败")
  path = "log.txt"
  buttons("导出日志")[0].click()
  await Bun.sleep(0)
  expect(writes).toEqual(["locked.txt", "log.txt"])
  expect(dialog()?.textContent).toContain("已导出")
})

it("浏览器下载可读的 UTF-8 文本，保留日志中的特殊字符", async () => {
  desktop({})
  await mount([{ name: "probe", status: "error", output: "失败 <script>\n请重试" }])
  const file = { name: "", url: "" }
  const click = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    file.name = this.download
    file.url = this.href
  })
  const create = spyOn(URL, "createObjectURL")
  try {
    buttons("查看日志")[0].click()
    expect(dialog()?.querySelector("script")).toBeNull()
    buttons("导出日志")[0].click()
    expect(file.name).toEndWith(".txt")
    expect(file.url).toStartWith("blob:")
    const blob = create.mock.calls[0][0]
    if (!(blob instanceof Blob)) throw new Error("没有生成日志文件")
    expect(await blob.text()).toContain("失败 <script>\n请重试")
  } finally {
    click.mockRestore()
    create.mockRestore()
  }
})

it("普通版可从设置定位独立的设计稿预览日志，定位失败不展示原始错误", async () => {
  const { DesignPreviewLog } = await import("../../components/tool-diagnostics")
  desktop({ showDesignPreviewLog: async () => { throw new Error("/private/log") } })
  const root = document.createElement("div")
  document.body.append(root)
  const cleanup = render(() => createComponent(DesignPreviewLog, {}), root)
  dispose = () => {
    cleanup()
    root.remove()
  }
  buttons("定位日志文件")[0].click()
  await Bun.sleep(0)
  expect(root.textContent).toContain("找不到日志")
  expect(root.textContent).not.toContain("private")
})

it("普通版即使暴露导出方法也不展示诊断入口", async () => {
  desktop({ toolDiagnosticsEnabled: false, exportToolDiagnostics: async () => null })
  await mount([{ name: "probe", status: "error" }])
  buttons("查看日志")[0].click()
  expect(buttons("导出完整诊断包")).toHaveLength(0)
  expect(dialog()?.textContent).not.toContain("调试版")
  expect(buttons("导出日志")).toHaveLength(1)
})

it("调试版保留 TXT 导出，诊断包只传失败调用 ID，不重复提交", async () => {
  const requests: unknown[] = []
  desktop({
    toolDiagnosticsEnabled: true,
    exportToolDiagnostics: async (opts) => {
      requests.push(opts)
      return "/private/saved.zip"
    },
  })
  await mount([
    { name: "probe", status: "error", callID: "call_1", input: { token: "private-input" } },
    { name: "probe", status: "done", callID: "call_2" },
    { name: "probe", status: "error", callID: "call_3", error: "Authorization: Bearer private-value" },
  ])
  buttons("查看日志")[0].click()
  expect(buttons("导出日志")).toHaveLength(1)
  expect(dialog()?.textContent).toContain("调试版")
  expect(dialog()?.textContent).toContain("分享前请检查")
  const button = buttons("导出完整诊断包")[0]
  button.click()
  button.click()
  await Bun.sleep(0)
  expect(requests).toEqual([{ callIDs: ["call_1", "call_3"] }])
  expect(dialog()?.textContent).toContain("诊断包已保存到本地")
  expect(dialog()?.textContent).not.toContain("private")
})

it("设置页诊断入口无需错误卡片和参数，取消及失败后可重试，隐藏异常原文", async () => {
  const requests: unknown[] = []
  desktop({
    toolDiagnosticsEnabled: true,
    exportToolDiagnostics: async (...args) => {
      requests.push(args)
      if (requests.length === 1) return null
      if (requests.length === 2) throw new Error("Authorization: Bearer private-value")
      return "saved.zip"
    },
  })
  const { ToolDiagnostics } = await import("../../components/tool-diagnostics")
  const root = document.createElement("div")
  document.body.append(root)
  const cleanup = render(() => createComponent(ToolDiagnostics, {}), root)
  dispose = () => {
    cleanup()
    root.remove()
  }
  const button = buttons("导出完整诊断包")[0]
  button.click()
  await Bun.sleep(0)
  expect(root.textContent).not.toContain("已保存")
  expect(root.textContent).not.toContain("导出失败")
  button.click()
  await Bun.sleep(0)
  expect(root.textContent).toContain("导出失败")
  expect(root.textContent).not.toContain("private-value")
  button.click()
  await Bun.sleep(0)
  expect(root.textContent).toContain("诊断包已保存到本地")
  expect(requests).toEqual([[], [], []])
})
