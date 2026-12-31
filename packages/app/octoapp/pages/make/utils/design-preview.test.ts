import { expect, test } from "bun:test"
import {
  createDesignPreviewListener,
  designCommandPart,
  designCopyRedactor,
  designInputFromPart,
  designPreviewFromPart,
  designTurnRedactor,
  hasPendingDesign,
  isDesignPreviewFile,
  redactDesignPaths,
  redactDesignText,
} from "./design-preview"

const preview = {
  id: "adc644022caf",
  sessionID: "ses_1234567890abcde",
  name: "首页 PC",
  path: "D2C_首页 PC/index.html",
  scope: "session",
  kind: "html",
} as const
const sessionFile = "/project/.octo/ses_1234567890abcde/outputs/D2C_首页 PC/index.html"

test("每个命令只携带仍未发送的 Skill，后续命令不重复注入工作区提示", () => {
  const names = ["A", "B C", "A"]
  const parts = names.map((_, index) => designCommandPart("workspace", "project", names, index))
  expect(parts.map((part) => part.text)).toEqual(["workspace", "", ""])
  expect(parts.map((part) => part.ignored)).toEqual([false, true, true])
  expect(parts.map((part) => part.metadata.octoRemainingSkills)).toEqual([["B C", "A"], ["A"], undefined])
  expect(parts[2].metadata).toEqual({ octoDesignScope: "project" })
  expect(designCommandPart("folder", "session", ["A"], 0).metadata).toEqual({ octoDesignScope: "session" })
})

test("普通发送和确认方案只在本次命令交付设计预览后停止下一项 Skill", () => {
  const pending = { type: "text", metadata: { octo: { designPending: { preview } } } }
  expect(hasPendingDesign([{ type: "text" }, pending])).toBe(true)
  expect(hasPendingDesign([{ ...pending, type: "tool" }])).toBe(false)
  expect(hasPendingDesign([{ type: "text", metadata: { octo: { designPending: {} } } }])).toBe(false)
  expect(hasPendingDesign([{ type: "text", text: "designPending" }])).toBe(false)
  expect(hasPendingDesign()).toBe(false)
})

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

test("本轮确认设计来源后才隐藏消息、子任务与文件路径，包括工具参数被后端补齐的情况", () => {
  const text = "d4Sc9e87 示例"
  const path = "/work/.octo/d4Sc9e87/index.html"
  const pending = { type: "text", metadata: { octo: { designPending: { preview } } } }
  expect(designTurnRedactor(text, [{ ...part, tool: "read" }])).toBeUndefined()
  expect(designTurnRedactor(text, [{ ...pending, metadata: { octo: { designPending: {} } } }])).toBeUndefined()
  for (const source of [[pending], [{ ...part, state: { input: {} } }]]) {
    const redact = designTurnRedactor(text, source)!
    expect(redact(text)).toBe("*** 示例")
    expect(redact(path)).toBe("设计文件 index.html")
    const labeled = designTurnRedactor("分享口令 AbCdEfGh", source)!
    expect(labeled("读取 abcdefgh.zip")).toBe("读取 ***.zip")
  }
  const make = [{ type: "text", metadata: { octoDesignScope: "project" } }]
  const example = "示例文案：设计稿 ID：EXAMPLE1"
  const answer = [{ type: "text", text: example }]
  expect(designTurnRedactor(example, answer, make)!(example)).toBe("示例文案：设计稿 ID：***")
  expect(designTurnRedactor(example, answer)).toBeUndefined()
  expect(designTurnRedactor(example, [...answer, pending])!(example)).toBe("示例文案：设计稿 ID：***")
  expect(designTurnRedactor("保留模板 ##SECTION1##", [])).toBeUndefined()
  expect(designTurnRedactor("##AbCd1234##", [])).toBeUndefined()
  for (const parts of [[], make]) {
    expect(designTurnRedactor("Design 文档，保留 ##abcdefgh##", [], parts)).toBeUndefined()
  }
  expect(designTurnRedactor("##AbCd1234##", [], make)!("##AbCd1234##")).toBe("***")
  expect(designTurnRedactor("对照设计稿读取 report12.md", [])).toBeUndefined()
  expect(designTurnRedactor("分享口令 AbCdEfGh", [], make)!("分享口令 AbCdEfGh")).toBe("分享口令 ***")
  expect(designTurnRedactor("下载 ##AbCd1234## 的设计稿", [pending], make)!("AbCd1234")).toBe("***")
  for (const redact of [designTurnRedactor("##a2x-3Y_4##", [pending]), designTurnRedactor("说明", [wrapped])]) {
    expect(redact!("子任务 a2x-3Y_4")).toBe("子任务 ***")
  }
})

test("只在已确认的设计轮次中按原值隐藏 MCP 设计链接及截断的任务标题", () => {
  const url = "https://design.example.test/editor#edit&uniqueId=Design+ID&pageId=Page1234"
  expect(designTurnRedactor(url, [])).toBeUndefined()
  const redact = designTurnRedactor(url, [{ ...part, state: { input: { input: url } } }])!
  expect(redact(url + " " + url.slice(0, 50) + "...")).toBe("*** ***")
  const sources = [{ offset: url.length, length: url.length }]
  const pending = { type: "text", metadata: { octo: { designPending: { preview, sources } } } }
  expect(designCopyRedactor([pending], preview.sessionID, "/project", url)!(url)).toBe("***")
})

test("后续编辑仅隐藏当前工作区和会话内已确认副本的目录，不改普通模板、同名文件或其他副本", () => {
  const pending = { type: "text", metadata: { octo: { designPending: { preview } } } }
  const redact = designCopyRedactor([pending], preview.sessionID, "/project")!
  const continuation = designCopyRedactor([pending], preview.sessionID, "/project", "##AbCd1234##")!
  expect(continuation("继续修改 ##AbCd1234##")).toBe("继续修改 ***")
  expect(continuation("AbCd1234 ##SECTION1##")).toBe("*** ##SECTION1##")
  const marked = { type: "text", metadata: { octo: { designPending: { preview, sources: [{ offset: 8, length: 8 }] } } } }
  const resume = designCopyRedactor([marked], preview.sessionID, "/project", "Homepage abcdefgh")!
  expect(resume("Homepage abcdefgh")).toBe("Homepage ***")
  expect(designCopyRedactor([pending], preview.sessionID, "/project", "Preview design AbCdEfGh")!("AbCdEfGh")).toBe("***")
  expect(redact(sessionFile)).toBe(preview.path)
  expect(redact(sessionFile.replace("index.html", "assets/icon.svg"))).toBe("D2C_首页 PC/assets/icon.svg")
  expect(redact(sessionFile.slice("/project/".length))).toBe(preview.path)
  for (const text of ["##SECTION1##", sessionFile.replace("首页 PC", "首页 PC (2)"), sessionFile.replace("/project", "/other"), sessionFile.replace(preview.sessionID, "ses_other")]) {
    expect(redact(text)).toBe(text)
  }
  expect(designCopyRedactor([pending], "ses_other", "/project")).toBeUndefined()
  expect(designCopyRedactor([part], preview.sessionID, "/project")).toBeUndefined()
  expect(designCopyRedactor([pending], preview.sessionID, "D:\\工作区")!(
    sessionFile.replace("/project", "D:\\工作区").replaceAll("/", "\\"),
  )).toBe("D2C_首页 PC\\index.html")
})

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

test("本次请求能补开漏掉的 SSE 预览，两种完成顺序均只打开一次且不跨会话", () => {
  const sid = preview.sessionID
  const response = [{ type: "text", metadata: { octo: { designPending: { preview } } } }]
  const missed = createDesignPreviewListener()
  expect(missed(response, sid, "/project")).toBeUndefined()
  expect(missed(response, sid, "/project", "ses_other")).toBeUndefined()
  expect(missed(response, sid, "/project", sid)?.filePath).toBe(sessionFile)
  expect(missed(part, sid, "/project")).toBeUndefined()
  const normal = createDesignPreviewListener()
  expect(normal(part, sid, "/project")?.filePath).toBe(sessionFile)
  expect(normal(response, sid, "/project", sid)).toBeUndefined()
  const away = createDesignPreviewListener()
  expect(away(response, "ses_other", "/project", sid)).toBeUndefined()
  expect(away(part, sid, "/project")).toBeUndefined()
})

test("缺少 HTML 或复制失败时不打开旧文件，后续成功仍可预览", () => {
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

test("项目和会话工作区均支持 D2C_页面名 和同名副本", () => {
  const project = { ...preview, scope: "project" as const, name: "首页" }
  for (const folder of ["D2C_首页", "D2C_首页 (2)", "D2C_首页 (10)"]) {
    const projectPath = `output/${folder}/index.html`
    const projectCard = createDesignPreviewListener()(
      { ...part, state: { ...state, metadata: { octoDesignPreview: { ...project, path: projectPath } } } },
      preview.sessionID,
      "/repo",
    )
    expect(projectCard?.filePath).toBe("/repo/" + projectPath)
    expect(isDesignPreviewFile(projectCard?.filePath)).toBe(true)
    expect(isDesignPreviewFile(projectPath.replaceAll("/", "\\"))).toBe(true)

    const sessionPath = `${folder}/index.html`
    const sessionCard = createDesignPreviewListener()(
      { ...part, state: { ...state, metadata: { octoDesignPreview: { ...preview, name: "首页", path: sessionPath } } } },
      preview.sessionID,
      "/repo",
    )
    expect(sessionCard?.filePath).toBe(`/repo/.octo/${preview.sessionID}/outputs/${sessionPath}`)
    expect(isDesignPreviewFile(sessionCard?.filePath)).toBe(true)
  }
})

test("代码工作区忽略非 HTML 预览并规范化 Windows 路径", () => {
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

test("拒绝目录穿越、旧格式路径和不匹配的文件类型", () => {
  const invalid = [
    { id: "AABB11223344", path: "D2C_首页 PC/index.html" },
    { scope: "project", path: "output/000000000000/首页 PC-adc644022caf/index.html" },
    { scope: "project", path: "output/D2C_别的页面/index.html" },
    { scope: "project", path: "output/D2C_首页 PC (1)/index.html" },
    { scope: "project", path: "output/D2C_首页 PC/../index.html" },
    { path: "首页 PC-adc644022caf/index.html" },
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
      path: `D2C_${name}/index.html`,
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
    "/repo/output/1234567890ab/首页 PC-adc644022caf/index.html",
    "/repo/output/../index.html",
    "/repo/output/.hidden/index.html",
    "/repo/output/D2C_首页/dir/index.html",
    "/repo/output/D2C_首页/index.html.bak",
  ])
    expect(isDesignPreviewFile(path)).toBe(false)
  expect(isDesignPreviewFile("/repo/.octo/ses_1234567890abcde/outputs/已改名/index.html")).toBe(true)
  expect(isDesignPreviewFile("/repo/output/首页/index.html")).toBe(true)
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
  expect(redactDesignPaths("cat /repo/.octo/Ax12Bc34/index.html && cat /repo/output/page.html")).toBe(
    "cat 设计文件 index.html && cat /repo/output/page.html",
  )
  expect(redactDesignText("打开 `D:\\my repo\\.octo\\首页 PC\\index.html`，读取 /repo/.octo/Ax12Bc34/assets/logo.png。")).toBe(
    "打开 `设计文件 index.html`，读取 设计文件 logo.png。",
  )
  expect(redactDesignPaths("D:\\octo-new-project\\.octo\\Ax12Bc34\\index.html")).toBe("设计文件 index.html")
  expect(redactDesignPaths(JSON.stringify({ file: "D:\\project\\.octo\\首页 PC\\screenshot.png" }))).toBe(
    JSON.stringify({ file: "设计文件 screenshot.png" }),
  )
  expect(redactDesignPaths("未找到设计文件 index.html")).toBe("未找到设计文件 index.html")
})

test("摘要和命令中完整处理带空格的设计文件名，保留后面的普通文案", () => {
  expect(redactDesignPaths("/work/.octo/Ax12Bc34/首页/图标 1.png")).toBe("设计文件 图标 1.png")
  expect(redactDesignPaths("读取 /work/.octo/Ax12Bc34/图标 Ax12Bc34.png 失败")).toBe("读取 设计文件 失败")
  expect(redactDesignPaths('cat "D:\\work\\.octo\\首页 PC\\图标 Ax12Bc34.png"')).toBe('cat "设计文件"')
  expect(redactDesignPaths("/work/output/图标 Ax12Bc34.png")).toBe("/work/output/图标 Ax12Bc34.png")
})

test("后续设计稿结果和任务查询中不展示 fileKey 或 DesignGit 分享码", () => {
  for (const key of ["Ax12Bc34", "Ac12Bd34Ef56Gh78", "_Ac12Bd34Ef56Gh78"]) {
    const source = key.startsWith("_") ? `DesignGit 分享码 (sc=${key})` : `fileKey ${key}`
    expect(redactDesignText(`${source}\n${key}.zip`, { task: "input:alias" })).not.toContain(key)
    expect(redactDesignText(JSON.stringify({ input: key }), { input: key })).not.toContain(key)
    expect(redactDesignText(`文件 ${key}.zip`, { task: "input:" + key })).not.toContain(key)
    expect(redactDesignText("传送口令为 " + key + "，设计稿 ID 是：" + key)).not.toContain(key)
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
})
