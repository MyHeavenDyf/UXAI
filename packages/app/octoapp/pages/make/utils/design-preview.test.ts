import { expect, test } from "bun:test"
import type { AssistantMessage, TextPart } from "@opencode-ai/sdk/v2/client"
import {
  createDesignPreviewListener,
  designInputFromPart,
  designPreviewFromPart,
  designResumePart,
  pendingDesignFollowUp,
  isDesignPreviewFile,
  isDesignSourceLink,
  redactDesignPaths,
  redactDesignText,
} from "./design-preview"

const preview = {
  id: "adc644022caf",
  sessionID: "ses_1234567890abcde",
  name: "首页 PC",
  path: "首页 PC-adc644022caf/index.html",
  scope: "session",
  kind: "html",
} as const
const sessionFile = "/project/.octo/ses_1234567890abcde/outputs/首页 PC-adc644022caf/index.html"

const tool = "octo-d2c_get_design_data"
const state = {
  status: "completed",
  input: { input: "##a2x-3Y_4##" },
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
  expect(listen(part, root, "/project")?.filePath).toBe(sessionFile)
  expect(listen(wrapped, root, "/project")).toBeUndefined()
  const background = createDesignPreviewListener()
  expect(background(part, "ses_another", "/project")).toBeUndefined()
  expect(background(part, root, "/project")).toBeUndefined()
})

test("缺少 HTML 或复制失败时不弹提示、不打开旧文件，后续成功仍可预览", () => {
  const listen = createDesignPreviewListener()
  for (const output of ["设计稿已下载，暂无可预览的页面。", "设计稿已下载，预览副本创建失败。"]) {
    const failure = { ...part, state: { ...state, output, metadata: {} } }
    expect(listen(failure, preview.sessionID, "/project")).toBeUndefined()
  }
  expect(listen(part, preview.sessionID, "/project")?.filePath).toBe(sessionFile)
})

test("直接调用与 execute_tool 只为当前会话打开一次 HTML", () => {
  expect(designInputFromPart(wrapped)).toEqual({ task: "input:a2x-3Y_4" })
  const listen = createDesignPreviewListener()
  expect(listen(wrapped, preview.sessionID, "/project/")).toMatchObject({
    id: "design-preview-adc644022caf",
    sessionId: preview.sessionID,
    title: "首页 PC",
    type: "link",
    filePath: sessionFile,
    content: sessionFile,
  })
  expect(listen(part, preview.sessionID, "/project/")).toBeUndefined()
  expect(isDesignPreviewFile(sessionFile)).toBe(true)
})

test("代码工作区直接打开 output/D2C_页面名 和同名副本，仍识别旧版预览", () => {
  const project = { ...preview, scope: "project", name: "首页" }
  for (const folder of ["D2C_首页", "D2C_首页 (2)", "D2C_首页 (10)", "1234567890ab/首页-adc644022caf"]) {
    const path = `output/${folder}/index.html`
    const metadata = { octoDesignPreview: { ...project, path } }
    const listen = createDesignPreviewListener()
    const card = listen({ ...part, state: { ...state, metadata } }, preview.sessionID, "/repo")
    expect(card?.filePath).toBe("/repo/" + path)
    expect(isDesignPreviewFile(card?.filePath)).toBe(true)
    expect(isDesignPreviewFile(path.replaceAll("/", "\\"))).toBe(true)
  }
})

test("代码工作区忽略旧截图结果", () => {
  const listen = createDesignPreviewListener()
  const html = { ...preview, scope: "project", path: "output/D2C_首页 PC/index.html" }
  const image = { ...html, kind: "image", path: html.path.replace("index.html", "screenshot.png") }
  const open = (octoDesignPreview: unknown) =>
    listen({ ...part, state: { ...state, metadata: { octoDesignPreview } } }, preview.sessionID, "D:\\repo\\")
  expect(open(image)).toBeUndefined()
  const path = open(html)?.filePath
  expect(path).toBe("D:/repo/output/D2C_首页 PC/index.html")
  expect(isDesignPreviewFile(path)).toBe(true)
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
    { scope: "project", path: "output/D2C_别的页面/index.html" },
    { scope: "project", path: "output/D2C_首页 PC (1)/index.html" },
    { scope: "project", path: "output/D2C_首页 PC/../index.html" },
    { path: "output/D2C_首页 PC/index.html" },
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
    "/repo/output/首页/index.html",
    "/repo/output/D2C_/index.html",
    "/repo/output/D2C_首页/dir/index.html",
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
    expect(redactDesignText("传送口令为 " + key + "，设计稿 ID 是：" + key)).not.toContain(key)
    expect(isDesignSourceLink("/repo/.octo/" + key + "/index.html")).toBe(true)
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
  expect(isDesignSourceLink(sessionFile)).toBe(false)
  expect(isDesignSourceLink("/repo/.octo/ses_main/outputs/index.html")).toBe(false)
})

const sessionID = preview.sessionID
const reply: AssistantMessage = {
  sessionID, id: "msg_done", parentID: "msg_request", role: "assistant", agent: "octo_make", mode: "octo_make",
  time: { created: 1, completed: 1 }, finish: "stop", providerID: "test", modelID: "test", cost: 0,
  path: { cwd: "/project", root: "/project" },
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
}
const projectPreview = {
  sessionID, id: "abcdef012345", scope: "project", name: "首页", kind: "html", path: "output/D2C_首页 (2)/index.html",
}
const tasks = ["把导航改成深色", "增加搜索框"]
function receipt(followUp: unknown = { tasks, preview: projectPreview }): TextPart {
  return {
    id: "prt_done", messageID: reply.id, sessionID, type: "text", text: "设计稿已导入，HTML 预览已就绪。",
    metadata: { preserved: true, octo: { other: 1, designFollowUp: followUp } },
  }
}
const select = (part: TextPart) => pendingDesignFollowUp(sessionID, reply.parentID, reply, [part])

test("继续修改只绑定本轮导入的副本和剩余需求，用户消息不含工作区路径", () => {
  const pending = select(receipt())!
  expect(pending.tasks).toEqual(tasks)
  const prompt = designResumePart(pending, "D:\\项目")
  expect(prompt.text).toStartWith("[Workspace]: D:\\项目")
  expect(prompt.text).toContain("[Existing artifacts in this session]\n- D:/项目/output/D2C_首页 (2)/index.html")
  for (const task of tasks) expect(prompt.text).toContain(task)
  expect(prompt.metadata).toEqual({ displayText: "继续修改\n把导航改成深色\n增加搜索框", octoDesignScope: "project", octoDesignResume: true })
})

test("会话副本使用准确的产物路径，隐藏内部来源和口令", () => {
  const page = { ...projectPreview, scope: "session", path: "首页-abcdef012345/index.html" }
  const pending = select(receipt({ tasks: ["修正 .octo/AbCd1234/header.css", "避免显示 ##AbCd1234##"], preview: page }))!
  const prompt = designResumePart(pending, "/project/")
  expect(prompt.text).toStartWith(`[Artifact Folder]: /project/.octo/${sessionID}/outputs\n`)
  expect(prompt.text).toContain(`- /project/.octo/${sessionID}/outputs/${page.path}`)
  expect(prompt.text).not.toContain("AbCd1234")
  expect(prompt.metadata?.displayText).not.toMatch(/\.octo|AbCd1234|ses_|abcdef012345/)
})

test("Windows 会话续改与自动预览指向同一个副本", () => {
  const directory = "D:\\项目 A\\"
  const file = createDesignPreviewListener()(part, sessionID, directory)?.filePath
  expect(file).toBe("D:/项目 A/.octo/ses_1234567890abcde/outputs/首页 PC-adc644022caf/index.html")
  const prompt = designResumePart(select(receipt({ tasks, preview }))!, directory)
  expect(prompt.text).toStartWith(`[Artifact Folder]: D:/项目 A/.octo/${sessionID}/outputs\n`)
  expect(prompt.text).toContain(`[Existing artifacts in this session]\n- ${file}\n---`)
})

test("暂不修改仅移除待办标记，保留原始回复和其它字段，重载后不再询问", () => {
  const original = receipt()
  const { dismissed } = select(original)!
  expect(dismissed).toEqual({ ...original, metadata: { preserved: true, octo: { other: 1 } } })
  expect(select(dismissed)).toBeUndefined()
  expect(select(original)?.tasks).toEqual(tasks)
})

test("不接受过期、跨会话、未完成、路径不符和缺少有效任务的消息", () => {
  expect(pendingDesignFollowUp(sessionID, "msg_next", reply, [receipt()])).toBeUndefined()
  expect(pendingDesignFollowUp("ses_other", reply.parentID, reply, [receipt()])).toBeUndefined()
  expect(pendingDesignFollowUp(sessionID, reply.parentID, { ...reply, finish: "tool-calls" }, [receipt()])).toBeUndefined()
  for (const part of [
    { ...receipt(), sessionID: "ses_child" }, { ...receipt(), messageID: "msg_previous" },
    { ...receipt(), synthetic: true }, { ...receipt(), metadata: {} },
    receipt({ tasks, preview: { ...projectPreview, sessionID: "ses_child" } }),
    receipt({ tasks, preview: { ...projectPreview, path: "../index.html" } }),
    receipt({ tasks: [], preview: projectPreview }), receipt({ tasks: [" "], preview: projectPreview }), receipt({ tasks: [1], preview: projectPreview }),
  ]) expect(select(part)).toBeUndefined()
})
