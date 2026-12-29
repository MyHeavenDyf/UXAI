import { expect, test } from "bun:test"
import { traceKey, type DesignTraceEvent } from "@opencode-ai/core/design-preview-trace"
import {
  createDesignPreviewListener,
  designInputFromPart,
  designPreviewCards,
  designPreviewFromPart,
  designPreviewPath,
  isDesignPreviewFile,
  isDesignSourceLink,
  redactDesignPaths,
  redactDesignText,
  traceDesignFile,
  traceDesignSend,
} from "./design-preview"

const preview = {
  id: "adc644022caf",
  sessionID: "ses_1234567890abcde",
  name: "首页 PC",
  path: "首页 PC-adc644022caf/index.html",
  scope: "session",
  kind: "html",
} as const

const tool = "octo-d2c_get_design_data"
const state = {
  status: "completed",
  input: { input: "##a2x-3Y_4##" },
  time: { end: 1700000000000 },
  metadata: { octoDesignPreview: preview, truncated: true },
  output: "原始清单已截断",
}
const part = { type: "tool", tool, sessionID: "ses_child", state }
const wrapped = {
  ...part,
  tool: "execute_tool",
  state: { ...state, input: { tool_name: tool, params: { task: "input:a2x-3Y_4" } } },
}

test("仅实时完成时打开当前主会话，重放、重试或已切走的会话不抢焦点", () => {
  const listen = createDesignPreviewListener()
  const root = preview.sessionID
  expect(listen({ ...part, state: { ...state, status: "running" } }, root, "/project")).toBeUndefined()
  expect(listen(part, root, "/project")?.card?.filePath).toBe(designPreviewPath(preview, "/project"))
  expect(listen(wrapped, root, "/project")).toBeUndefined()
  const background = createDesignPreviewListener()
  expect(background(part, "ses_another", "/project")).toBeUndefined()
  expect(background(part, root, "/project")).toBeUndefined()
  expect(designPreviewCards([part], root, "/project")).toHaveLength(1)
})

test("导入失败只提示一次，避免打开下载目录中残留的旧文件", () => {
  const listen = createDesignPreviewListener()
  const metadata = { octoDesignIssue: { code: "missing_entry", sessionID: preview.sessionID } }
  const failure = { ...part, id: "prt_failed", state: { ...state, metadata } }
  expect(listen(failure, preview.sessionID, "/project")).toEqual({ warning: "暂无可预览的页面" })
  expect(listen(failure, preview.sessionID, "/project")).toBeUndefined()
})

test("诊断区分未收到副本、错误、无效副本和页面切换，忽略无关调用", () => {
  const events: DesignTraceEvent[] = []
  const listen = createDesignPreviewListener((event) => events.push(event))
  const root = preview.sessionID
  listen({ ...part, tool: "other_tool" }, root, "/project")
  listen({ ...part, state: { ...state, status: "running" } }, root, "/project")
  expect(events).toEqual([])
  const cases = [
    { ...state, metadata: {} },
    { ...state, metadata: { octoDesignPreview: { ...preview, path: "/project/.octo/a2x-3Y_4" } } },
    { ...state, metadata: { mcpIsError: true } },
    { ...state, status: "error" },
    { ...state, metadata: { octoDesignIssue: { code: "missing_entry", sessionID: root } } },
  ]
  for (const state of cases) listen({ ...part, id: "prt_a", state }, root, "/project")
  listen(wrapped, "ses_other", "/project")
  listen(part, root, "/project")
  expect(events.filter((event) => event.stage === "ui.skip").map((event) => event.reason)).toEqual([
    "missing_metadata", "invalid_metadata", "mcp_error", "tool_error", "missing_entry", "session_mismatch", "duplicate",
  ])
  expect(JSON.stringify(events)).not.toMatch(/a2x-3Y_4|\.octo|\/project|ses_|首页/)
})

test.skipIf(typeof window === "undefined")("发送、事件和渲染的诊断可关联，仅传指纹和状态，日志写入失败不影响开卡", () => {
  const previous = Object.getOwnPropertyDescriptor(window, "api")
  const events: DesignTraceEvent[] = []
  const api = { logDesignPreview: (event: DesignTraceEvent) => { events.push(event) } }
  Object.defineProperty(window, "api", { value: api, configurable: true })
  try {
    const root = preview.sessionID
    const path = designPreviewPath(preview, "/project")
    traceDesignSend(root, "普通会话", "prompt")
    traceDesignFile("/project/index.html", "ui.load")
    expect(events).toEqual([])
    traceDesignSend(root, state.input.input, "prompt", "session")
    traceDesignSend(root, "传送口令", "command")
    createDesignPreviewListener()({ ...wrapped, callID: "call_private", messageID: "msg_private" }, root, "/project")
    traceDesignFile(path, "ui.tab", "created")
    traceDesignFile(path, "ui.load")
    traceDesignFile(path.replace("index.html", "screenshot.png"), "ui.error")
    expect(events).toEqual([
      { stage: "ui.send", session: traceKey(root), reason: "prompt", scope: "session" },
      { stage: "ui.send", session: traceKey(root), reason: "command", scope: "missing" },
      { stage: "ui.event", session: traceKey(root), call: traceKey("call_private", "msg_private"), preview: preview.id, kind: "html", scope: "session" },
      { stage: "ui.tab", preview: preview.id, kind: "html", reason: "created" },
      { stage: "ui.load", preview: preview.id, kind: "html" },
      { stage: "ui.error", preview: preview.id, kind: "image" },
    ])
    api.logDesignPreview = () => { throw new Error("IPC unavailable") }
    expect(createDesignPreviewListener()(part, root, "/project")?.card?.filePath).toBe(path)
  } finally {
    if (previous) Object.defineProperty(window, "api", previous)
    else Reflect.deleteProperty(window, "api")
  }
})

test("直接调用与 execute_tool 的历史记录都能重建副本入口，重复轮询只显示一张卡", () => {
  expect(designInputFromPart(wrapped)).toEqual({ task: "input:a2x-3Y_4" })
  expect(designPreviewFromPart(part)).toEqual(preview)
  expect(designPreviewFromPart(wrapped)).toEqual(preview)
  const cards = designPreviewCards([part, wrapped], preview.sessionID, "/project/")
  expect(cards).toHaveLength(1)
  const file = "/project/.octo/ses_1234567890abcde/outputs/首页 PC-adc644022caf/index.html"
  expect(cards[0]).toEqual({
    id: "design-preview-adc644022caf",
    sessionId: preview.sessionID,
    artifactKind: "octoDesignPreview",
    title: "首页 PC",
    type: "link",
    filePath: file,
    content: file,
    createdAt: new Date(state.time.end),
  })
  expect(designPreviewCards([part], part.sessionID, "/project")).toEqual([])
  expect(isDesignPreviewFile(file)).toBe(true)
})

test("代码工作区按主会话前缀定位副本，截图可重开但不作为可编辑页面", () => {
  const image = {
    ...preview,
    path: "output/1234567890ab/首页 PC-adc644022caf/screenshot.png",
    kind: "image",
    scope: "project",
  } as const
  const toolPart = { ...part, state: { ...state, metadata: { octoDesignPreview: image } } }
  expect(designPreviewFromPart(toolPart)).toEqual(image)
  const path = designPreviewPath(image, "D:\\repo\\")
  expect(path).toBe("D:/repo/output/1234567890ab/首页 PC-adc644022caf/screenshot.png")
  expect(designPreviewCards([toolPart], preview.sessionID, "D:\\repo")[0].content).toBe(path)
  expect(isDesignPreviewFile(path)).toBe(false)
  expect(isDesignPreviewFile("D:\\repo\\output\\1234567890ab\\首页 PC-adc644022caf\\index.html")).toBe(true)
})

test("忽略工具原文、其他工具、未完成的下载及失败的 MCP 响应", () => {
  const list = [
    null,
    { ...part, type: "text" },
    { ...part, tool: "other_get_design_data" },
    { ...wrapped, state: { ...state, input: { tool_name: "other_get_design_data" } } },
    { ...wrapped, state: { ...state, input: "pending" } },
    { ...part, state: { ...state, metadata: {}, output: JSON.stringify(preview) } },
    { ...part, state: { ...state, metadata: { ...state.metadata, mcpIsError: true } } },
    ...["pending", "running", "error"].map((status) => ({ ...part, state: { ...state, status } })),
  ]
  for (const invalid of list) expect(designPreviewFromPart(invalid)).toBeUndefined()
})

test("拒绝目录穿越、来源文件、跨会话前缀和不匹配的文件类型", () => {
  const invalid = [
    { id: "AABB11223344", path: "首页 PC-AABB11223344/index.html" },
    { scope: "project", path: "output/000000000000/" + preview.path },
    { scope: "other" },
    { kind: "image" },
    { kind: "pdf" },
    { sessionID: "ses_../root" },
    { path: ".octo/a2x-3Y_4/index.html" },
    { path: "/tmp/" + preview.path },
    { path: "../" + preview.path },
    ...["", ".", "..", ".octo", "a/b", "a\\b", "首页#1", "x\nx", "z".repeat(49)].map((name) => ({
      name,
      path: name + "-adc644022caf/index.html",
    })),
  ]
  for (const item of invalid) {
    const metadata = { octoDesignPreview: { ...preview, ...item } }
    expect(designPreviewFromPart({ ...part, state: { ...state, metadata } })).toBeUndefined()
  }
  for (const path of [
    undefined,
    "index.html",
    preview.path,
    ".octo/a2x-3Y_4/" + preview.path,
    "/repo/output/1234567890ab/index.html",
    "/repo/output/1234567890ab/首页 PC/index.html",
    "/repo/output/1234567890ab/" + preview.path + ".bak",
  ]) expect(isDesignPreviewFile(path)).toBe(false)
})

test("设计文件找不到时展示文件名，隐藏 Windows 路径、目录建议和旧占位符", () => {
  const error = "File not found: D:\\octo new project\\.octo\\Ax12Bc34\\首页 PC\\index.html"
  const suggestions = "\r\n\r\nDid you mean one of these?\r\nD:\\octo new project\\.octo\\Ax12Bc34\\首页 PC\\index.html.bak"
  expect(redactDesignText(error + suggestions, { input: "Ax12Bc34" })).toBe("未找到设计文件 index.html")
  expect(redactDesignPaths('File not found: "/tmp/my project/.octo/首页 PC/assets/图标 1.png"')).toBe("未找到设计文件 图标 1.png")
  expect(redactDesignPaths("file not found： D：\\octo-new-project\\\\[设计文件]")).toBe("未找到设计文件或目录")
  expect(redactDesignPaths("File not found: /repo/.octo")).toBe("未找到设计目录")
  expect(redactDesignPaths("File not found: .octo/Ax12Bc34")).toBe("未找到设计文件或目录")
  expect(redactDesignPaths("File not found: /repo/.octo/Ax12Bc34.json")).toBe("未找到设计文件")
  expect(redactDesignPaths("File not found: /repo/.octo/Ax12Bc34.zip")).toBe("未找到设计文件或目录")
})

test("仅替换内部设计路径，不改普通项目的错误和输出目录", () => {
  const normal = "File not found: D:\\repo\\output\\pages\\index.html"
  expect(redactDesignText(normal)).toBe(normal)
  expect(redactDesignPaths("File not found: /repo/.octo-backup/page.html")).toBe("File not found: /repo/.octo-backup/page.html")
  expect(redactDesignPaths("cat /repo/.octo/Ax12Bc34/index.html && cat /repo/output/page.html"))
    .toBe("cat 设计文件 index.html && cat /repo/output/page.html")
  expect(redactDesignText("打开 `D:\\my repo\\.octo\\首页 PC\\index.html`，读取 /repo/.octo/Ax12Bc34/assets/logo.png。"))
    .toBe("打开 `设计文件 index.html`，读取 设计文件 logo.png。")
  expect(redactDesignPaths("D:\\octo-new-project\\.octo\\Ax12Bc34\\index.html")).toBe("设计文件 index.html")
  expect(redactDesignPaths(JSON.stringify({ file: "D:\\project\\.octo\\首页 PC\\screenshot.png" })))
    .toBe(JSON.stringify({ file: "设计文件 screenshot.png" }))
  expect(redactDesignPaths("未找到设计文件 index.html")).toBe("未找到设计文件 index.html")
})

test("后续设计稿结果和任务查询中不展示 fileKey 或 DesignGit 分享码", () => {
  for (const key of ["Ax12Bc34", "Ac12Bd34Ef56Gh78", "_Ac12Bd34Ef56Gh78"]) {
    const source = key.startsWith("_") ? `DesignGit 分享码 (sc=${key})` : `fileKey ${key}`
    expect(redactDesignText(`${source}\n${key}.zip`, { task: "input:alias" })).not.toContain(key)
    expect(redactDesignText(JSON.stringify({ input: key }), { input: key })).not.toContain(key)
    expect(redactDesignText(`文件 ${key}.zip`, { task: "input:" + key })).not.toContain(key)
  }
})

test("展示文案隐藏原始设计目录和口令，保留可读信息与真实调用参数", () => {
  const text = "分享口令 a2x-3Y_4（压缩包 a2x-3Y_4.zip）\nD:\\repo\\.octo\\a2x-3Y_4\\index.html\n下载完成"
  for (const input of [state.input, wrapped.state.input.params, { task: "input:alias" }]) {
    const masked = redactDesignText(text, input)
    expect(masked).not.toContain("a2x-3Y_4")
    expect(masked).not.toContain(".octo")
    expect(masked).toContain("下载完成")
  }
  expect(redactDesignText("##a2x-3Y_4##，input:a2x-3Y_4")).toBe("***，input:***")
  expect(state.input.input).toBe("##a2x-3Y_4##")
  expect(isDesignSourceLink("/repo/.octo/a2x-3Y_4/index.html")).toBe(true)
  expect(isDesignSourceLink("D:\\repo\\.octo\\a2x-3Y_4\\screenshot.png")).toBe(true)
  expect(isDesignSourceLink(designPreviewPath(preview, "/repo"))).toBe(false)
  expect(isDesignSourceLink("/repo/.octo/ses_main/outputs/index.html")).toBe(false)
})
