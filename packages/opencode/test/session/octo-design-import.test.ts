import { expect, test } from "bun:test"
import { rejects } from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {
  designPendingMetadata,
  deliveryText,
  detectDesignInput,
  detectTransfer,
  extractDesignPending,
  getOctoDesignTask,
  hasDeliveredPreview,
  importOctoDesign,
  localTitle,
  mayContainCode,
  prepareToolArgs,
  previewResult,
  replyText,
  summaryRequest,
} from "@/session/octo-design-import"
import { tmpdir } from "../fixture/fixture"

const code = "cVrh9XAg"
const sessionID = "ses_0123456789abcd"

function request(directory: string, paths: string[]) {
  return {
    directory,
    sessionID,
    messageID: "msg_user",
    pending: new Map<string, string>(),
    scope: "session" as const,
    input: { input: `##${code}##`, projectRoot: directory },
    text: [
      "# 设计稿下载完成（分享口令模式）",
      "",
      "| 项目 | 值 |",
      "|------|------|",
      `| 来源 | 分享口令 ${code}（原始压缩包: export.zip） |`,
      `| 文件数 | ${paths.length} |`,
      "",
      "保存的文件：",
      ...paths.map((file) => "- `" + path.join(directory, ".octo", code, file) + "`"),
      "",
      "> 任务完成。文件已就绪，无需进一步操作。",
    ].join("\n"),
  }
}

function converted(directory: string, page = "支付 完成") {
  return {
    ...request(directory, []),
    input: { input: code, projectRoot: directory },
    text: [
      "# 设计稿处理完成",
      "",
      "| 项目 | 值 |",
      "|------|------|",
      `| 源文件 | \`${page}\` |`,
      `| 来源 | fileKey ${code} |`,
      "",
      "输出文件（最多显示 12 条）",
      "- `screenshot.png` (1.0 KB)",
      "- `index.html` (5.6 KB)",
      "- `skills/example/helper.js` (2.1 KB)",
      "",
      "资源文件 (assets/, 最多显示 12 条)",
      "- `assets/icon.svg` (845 B)",
      "",
      `> 文件已写入 .octo/${page}/ 目录，可直接使用。`,
      "> ✅ HTML 已生成完毕。ArkUI DSL 和 ArkTS 代码也正在生成中。",
      "",
      "# ArkUI DSL → ArkTS 转换完成",
      "| 源文件 | `other/file.json` |",
    ].join("\r\n"),
  }
}

test("detectDesignInput recognizes pure preview requests and preserves key format", () => {
  for (const [text, input] of [
    ["abc123xy 获取设计数据，生成html", "abc123xy"],
    ["请帮我获取设计数据：AbC1_2-X", "AbC1_2-X"],
    ["下载设计稿 aB12Cd34，然后生成 HTML 页面。", "aB12Cd34"],
    ["aB12Cd34\n获取设计稿数据，并生成html文件", "aB12Cd34"],
    ["  ##AbCd1234##  ", "##AbCd1234##"],
    ["##AbCd1234##，请在右侧预览 HTML 页面", "##AbCd1234##"],
    ["请通过传送口令：##aB-3_6cD## 获取设计数据", "##aB-3_6cD##"],
    ["传送口令是 abcdefgh", "abcdefgh"],
    ["分享口令：12345678", "12345678"],
    ["设计稿 ID 为：abcd-E_f", "abcd-E_f"],
    ["传送口令 1234abcd5678efgh，获取设计数据", "1234abcd5678efgh"],
    ["分享口令 _1234abcd5678efgh，获取设计数据", "_1234abcd5678efgh"],
    ["AbCd1234 获取设计数据，生成 HTML 并预览。", "AbCd1234"],
    ["请预览设计稿 AbCd1234", "AbCd1234"],
    ["传送口令 AbCd1234 仅需预览", "AbCd1234"],
  ]) {
    expect(detectDesignInput(text)).toEqual({ input, pure: true })
  }
})

test("detectDesignInput separates compound edits from pure previews and ignores uncertain prompts", () => {
  for (const key of ["##AbCd1234##", "abcdefgh", "12345678"]) {
    for (const word of ["CHECKOUT", "componentLibrary", "dropdown"]) {
      expect(detectDesignInput(`传送口令 ${key}，更新 ${word}`)).toEqual({ input: key, pure: false })
    }
  }
  expect(detectDesignInput("传送口令 abcdefgh，分享口令 ijklmnop")).toBeUndefined()
  for (const text of [
    "AbCd1234 获取设计数据，生成 HTML，修改按钮颜色",
    "下载设计稿 AbCd1234 并优化一下页面",
    "AbCd1234 获取设计稿，新增 dropdown 组件",
    "AbCd1234 获取设计稿并预览，把标题改成 Hello World！",
    "AbCd1234 获取设计稿，转换为 Vue",
  ]) {
    expect(detectDesignInput(text)).toEqual({ input: "AbCd1234", pure: false })
  }
  for (const text of [
    "AbCd1234",
    "AbCd1234 生成html",
    "AbCd1234 下载并预览",
    "传送口令 AbCd1234 生成两个 HTML 文件",
    "不要用 AbCd1234 获取设计数据，生成 HTML",
    "获取设计稿 AbCd1234 后只要 JSON，不要 HTML",
    "获取设计稿 AbCd1234，生成 HTML 并预览吗？",
    "预览设计稿 AbCd1234 和 XyZa5678",
    "分享口令 AbCd1234 是什么意思",
    "##AbCd1234## 仅列出本地文件",
    "获取设计数据 https://example.org/d/AbCd1234",
    "获取设计数据 AbCd1234.zip",
    "```\n传送口令 AbCd1234\n```",
  ]) {
    expect(detectDesignInput(text)?.pure).not.toBe(true)
  }
})

test("ordinary words do not delay titles and completed tool labels cannot leak private paths with spaces", () => {
  const completed = new Set([
    `read /Users/lin/Design Project/.octo/${code}/Page Draft/index.html`,
    String.raw`edit D:\Design Project\.octo\ab12cd34\Page Draft\index.html`,
    "write notes.txt",
  ])
  const turn = { preview: { ...request("/Users/lin/Design Project", []), completed } }
  expect(mayContainCode(turn, [{ type: "text", text: "generate a document" }])).toBe(false)
  expect(mayContainCode(turn, [{ type: "text", text: "abcdefgh" }])).toBe(true)
  expect(mayContainCode(turn, [{ type: "text", text: `Open ${code}` }])).toBe(true)
  expect(mayContainCode(turn, [{ type: "text", text: "##abcdefgh##" }])).toBe(true)
  expect(mayContainCode(turn, [{ type: "text", text: "分享口令 ABCDEFGH，页面名 Homepage" }])).toBe(true)
  expect(mayContainCode(turn, [{ type: "text", text: "下载设计稿 AbCdEfGh 并编辑" }])).toBe(true)
  expect(mayContainCode(turn, [{ type: "text", text: "Import AbCdEfGh" }])).toBe(true)
  const summary = summaryRequest(turn, [{ type: "text", text: "导入后修改导航" }])
  expect(summary).toContain("read\n- edit\n- write notes.txt")
  expect(summary).not.toMatch(/Users|Design|Draft|index.html|\.octo/)
  for (const entry of [...completed].slice(0, 2)) {
    const parts = [{ type: "text", text: `核对 ${entry.slice(5).trim()} 里的导航，##${code}##` }]
    for (const text of [localTitle(turn, parts), summaryRequest(turn, parts)]) {
      expect(text).toContain("里的导航")
      expect(text).not.toMatch(/Users|Design|Draft|index.html|\.octo/)
    }
  }
})

test("titles and summaries hide explicitly labeled sources that haven't been called", () => {
  const turn = { sourceCodes: new Set([code]) }
  const text = `分享口令 ${code}，确认后再导入 fileKey: AbCd1234、传送口令为 AlphaBeta1234567`
  const parts = [{ type: "text", text }]
  for (const value of [localTitle(turn, parts), summaryRequest(turn, parts)]) {
    expect(value).toContain("确认后再导入")
    expect(value).not.toMatch(/cVrh9XAg|AbCd1234|AlphaBeta1234567/)
  }
})

test("delivery summaries and quoted fallback requests cannot create Make artifacts", () => {
  const example = '待办：修改 <Artifact type="html" title="页面"><p>标题</p></Artifact>'
  for (const summary of [example, undefined]) {
    const text = deliveryText({}, example, summary, false)
    expect(text).toContain("待办：修改 &lt;Artifact")
    expect(text).not.toContain("<")
  }
})

test("only the delivery summary uses the confirmed plan behind the display label", () => {
  const plan = `调整标题，增加导出按钮\n参考 ##${code}##`
  const label = "[confirm-plan]"
  const text = `[Artifact Folder]: /workspace/private\n---\n${label}\n\n${plan}`
  const part = { type: "text", text, metadata: { displayText: label, octoPlanLength: plan.length } }
  const turn = { sourceCodes: new Set([code]) }
  expect(summaryRequest(turn, [part])).toBe("调整标题，增加导出按钮\n参考 设计稿")
  expect(localTitle(turn, [part])).toBe(label)
  expect(summaryRequest(turn, [{ ...part, metadata: { displayText: label } }])).toBe(label)
})

test("only standalone previews may supply an omitted design key", () => {
  const part = { type: "text", text: `##${code}## 下载设计稿` }
  for (const transfer of [
    detectTransfer([{ ...part, text: part.text + "，有权限才执行" }], []),
    detectTransfer([part, { type: "file" }], []),
    detectTransfer([part], ["review"]),
    detectTransfer([{ ...part, metadata: { designSystem: "custom" } }], []),
    detectTransfer([part], [], "json_schema"),
  ]) {
    expect(transfer?.direct).not.toBe(true)
    expect(prepareToolArgs(transfer, {}, "/workspace")).toEqual({})
  }
  const transfer = detectTransfer([part], [])
  expect(transfer?.direct).toBe(true)
  expect(prepareToolArgs(transfer, { input: "Other123" }, "/workspace")).toEqual({ input: "Other123" })
})

test("binding a design key preserves the MCP download mode even when the request mentions HTML", () => {
  const input = `##${code}##`
  for (const args of [{ downloadOnly: true }, { downloadOnly: false }, {}]) {
    const transfer = detectTransfer([{ type: "text", text: `${input} 预览 HTML` }], [])
    expect(prepareToolArgs(transfer, args, "/workspace")).toEqual({ ...args, input, projectRoot: "/workspace" })
  }
  const only = detectTransfer([{ type: "text", text: `${input} 下载设计稿，不生成 HTML` }], [])
  expect(prepareToolArgs(only, { input, downloadOnly: true }, "/workspace").downloadOnly).toBe(true)
})

test("fileKey conversion imports only the emitted page and excludes the key, SDK files and stale siblings", async () => {
  await using tmp = await tmpdir()
  const page = path.join(tmp.path, ".octo", "支付 完成")
  const html = "<img src='./assets/icon.svg'><div class=\"[background-image:url(&#39;assets/nested/not-displayed.png&#39;)]\"></div>"
  await Bun.write(path.join(page, "index.html"), html)
  await Bun.write(path.join(page, "screenshot.png"), "shot")
  await Bun.write(path.join(page, "assets/icon.svg"), "<svg/>")
  await Bun.write(path.join(page, "assets/nested/not-displayed.png"), "extra")
  await Bun.write(path.join(page, "assets/stale.svg"), "old")
  await Bun.write(path.join(page, "assets/private.json"), "private")
  await Bun.write(path.join(page, "dsl.json"), "private")
  await Bun.write(path.join(tmp.path, ".octo", code, "index.html"), "stale")
  await Bun.write(path.join(tmp.path, ".octo", "other", "index.html"), "unrelated")
  const req = converted(tmp.path)
  req.text = req.text.replace("(845 B)", "(845 B)\n- ... 共 13 个")
  const result = await importOctoDesign({ ...req, scope: "project" })
  expect(result).toMatchObject({ name: "支付 完成", path: "output/D2C_支付 完成/index.html" })
  expect(JSON.stringify(result)).not.toContain(code)
  expect(JSON.stringify(result)).not.toContain(".octo")
  const copy = path.join(tmp.path, result!.path)
  expect(await Bun.file(copy).text()).toBe(html)
  expect(await Bun.file(path.join(path.dirname(copy), "assets/icon.svg")).text()).toBe("<svg/>")
  expect(await Bun.file(path.join(path.dirname(copy), "assets/nested/not-displayed.png")).text()).toBe("extra")
  expect(await Bun.file(path.join(path.dirname(copy), "assets/stale.svg")).exists()).toBe(false)
  expect(await Bun.file(path.join(path.dirname(copy), "assets/private.json")).exists()).toBe(false)
  expect((await fs.readdir(path.dirname(copy))).sort()).toEqual([".octo-d2c.json", "assets", "index.html", "screenshot.png"])
  const partial = req.text.replace(/^> 文件已写入 .*$/m, "> 设计稿截图和部分图片资源未下载成功。")
  expect((await importOctoDesign({ ...req, text: partial }))?.kind).toBe("html")
})

test("partial conversions show the page with an explicit warning and only confirmed assets", async () => {
  await using tmp = await tmpdir()
  const page = path.join(tmp.path, ".octo", "支付 完成")
  await Bun.write(path.join(page, "index.html"), '<img src="assets/icon.svg"><img src="assets/old.svg">')
  await Bun.write(path.join(page, "screenshot.png"), "shot")
  await Bun.write(path.join(page, "assets/icon.svg"), "new")
  await Bun.write(path.join(page, "assets/old.svg"), "old")
  const req = converted(tmp.path)
  for (const failed of [false, true]) {
    const text = failed ? req.text.replace(/^> 文件已写入 .*$/m,
      "失败资源：\n- `old`: timeout\n\n> 设计稿截图和部分图片资源未下载成功，可能影响页面显示效果。") : req.text
    const result = await previewResult({ ...req, text, messageID: "msg_" + String(failed) })
    const dir = path.dirname(path.join(tmp.path, ".octo", sessionID, "outputs", result!.preview.path))
    expect(await Bun.file(path.join(dir, "assets/icon.svg")).text()).toBe("new")
    expect(await Bun.file(path.join(dir, "assets/old.svg")).exists()).toBe(false)
    expect(result!.text.includes("未下载成功")).toBe(failed)
    for (const summary of [undefined, "已导入，请继续确认。"]) {
      expect(deliveryText({ delivered: result!.preview }, "", summary, false).includes("未下载成功")).toBe(failed)
    }
  }
})

test("fileKey results require the exact source, directory and emitted HTML, including after a handoff", async () => {
  await using tmp = await tmpdir()
  const req = converted(tmp.path)
  const entry = path.join(tmp.path, ".octo", "支付 完成", "index.html")
  await Bun.write(entry, "page")
  await Bun.write(path.join(path.dirname(entry), "screenshot.png"), "shot")
  await Bun.write(path.join(path.dirname(entry), "assets/icon.svg"), "<svg/>")
  for (const text of [
    req.text.replace(code, "Other123"),
    req.text.replace("fileKey", "URL"),
    req.text.replace(".octo/支付 完成/", ".octo/其它页面/"),
    req.text.replace("| 来源 |", "| 页面数 | 2 |\r\n| 来源 |"),
    "总页面数：2，全部成功\n- 共生成 2 个输出文件，0 个资源文件",
    `# 下载完成\n| 保存目录 | \`${path.dirname(entry)}\` |\n目录中的文件：\n- \`${entry}\``,
    `# 设计稿下载完成\n| 来源 | fileKey ${code} |\n| 保存路径 | \`${path.join(path.dirname(entry), "dsl.json")}\` |`,
  ])
    expect(await importOctoDesign({ ...req, text })).toBeUndefined()
  const noHtml = req.text.replace("`index.html`", "`index.ets`") + "\n请打开 index.html"
  await rejects(importOctoDesign({ ...req, text: noHtml }), { code: "missing_entry" })
  expect(await importOctoDesign({ ...req, input: { file: "支付 完成" } })).toBeUndefined()
  const task = `input:${code}`
  const pending = `# 任务仍在后台处理中\n| taskId | \`${task}\` |\n| 任务 | 处理设计稿: ${code} |\n`
  expect(getOctoDesignTask(req.input, pending)).toBe(task)
  expect(getOctoDesignTask(req.input, pending.replace(task, "input:Other123"))).toBeUndefined()
  expect(await importOctoDesign({ ...req, text: pending })).toBeUndefined()
  const poll = { ...req, input: { task } }
  expect(await importOctoDesign({ ...poll, messageID: "msg_next" })).toBeUndefined()
  expect((await importOctoDesign(poll))?.kind).toBe("html")
})

test("Octo URL conversion binds the literal source, including after a truncated task label", async () => {
  await using tmp = await tmpdir()
  const url = "https://design.example.test/editor#edit&uniqueId=Design+ID&pageId=Page1234"
  expect(detectTransfer([{ type: "text", text: "获取设计稿 " + url }], [])).toBeUndefined()
  const base = converted(tmp.path)
  const req = { ...base, input: { input: url }, text: base.text.replace("fileKey " + code, "URL " + url) }
  const dir = path.join(tmp.path, ".octo", "支付 完成")
  await Bun.write(path.join(dir, "index.html"), "page")
  await Bun.write(path.join(dir, "screenshot.png"), "shot")
  await Bun.write(path.join(dir, "assets/icon.svg"), "<svg/>")
  const other = url.replace("Page1234", "Page5678")
  expect(await previewResult({ ...req, text: req.text.replace(url, other) })).toBeUndefined()
  expect(await previewResult({ ...req, input: { input: "https://design.example.test" } })).toBeUndefined()
  const task = "input:Page1234"
  const text = `# 任务仍在后台处理中\n| taskId | \`${task}\` |\n| 任务 | 处理设计稿: ${url.slice(0, 50)}... |\n`
  expect(getOctoDesignTask(req.input, text)).toBe(task)
  expect(getOctoDesignTask({ input: other }, text)).toBeUndefined()
  expect(await previewResult({ ...req, text })).toBeUndefined()
  const result = await previewResult({ ...req, input: { task } })
  expect(result?.preview.path).toBe("D2C_支付 完成/index.html")
  expect((await previewResult(req))?.preview.id).toBe(result?.preview.id)
  const parts = [{ type: "text", text: url + " 修改导航" }]
  const turn = { sourceCodes: new Set([url]) }
  expect(summaryRequest(turn, parts)).toBe("设计稿 修改导航")
  expect(localTitle(turn, parts)).toBe("修改导航")
})

test("supports a DesignGit archive and a download that explicitly saved this input's HTML", async () => {
  await using tmp = await tmpdir()
  const sc = "_Abcd1234Abcd1234"
  const base = request(tmp.path, ["页面/index.html"])
  const text = base.text
    .replaceAll(code, sc)
    .replace("分享口令模式", "DesignGit 分享链接")
    .replace(`分享口令 ${sc}（原始压缩包: export.zip）`, `DesignGit 分享码 (sc=${sc})`)
  await Bun.write(path.join(tmp.path, ".octo", sc, "页面/index.html"), "zip")
  expect(await importOctoDesign({ ...base, input: { input: sc }, text })).toMatchObject({
    name: "页面",
    path: "D2C_页面/index.html",
    kind: "html",
  })
  expect(await importOctoDesign({ ...base, text })).toBeUndefined()
  const file = path.join(tmp.path, ".octo", code, "index.html")
  await Bun.write(file, "direct")
  const download = `# 设计稿下载完成\n| 来源 | fileKey ${code} |\n| 保存路径 | \`${file}\` |`
  expect(await importOctoDesign({ ...base, text: download })).toMatchObject({
    name: "设计预览",
    path: "D2C_设计预览/index.html",
    kind: "html",
  })
  await rejects(importOctoDesign({ ...base, text: download.replace(file, path.join(tmp.path, "index.html")) }), {
    code: "copy_failed",
  })
})

test("rejects unsafe fileKey page names, relative escapes and symlinked source directories", async () => {
  await using tmp = await tmpdir()
  for (const name of [".cache", "skills", "node_modules", "../outside", "A\\..\\outside"]) {
    await rejects(importOctoDesign(converted(tmp.path, name)), { code: "copy_failed" })
  }
  const req = converted(tmp.path)
  await rejects(importOctoDesign({ ...req, text: req.text.replace("`index.html`", "`../index.html`") }), {
    code: "copy_failed",
  })
  await Bun.write(path.join(tmp.path, "outside/index.html"), "unrelated")
  await fs.mkdir(path.join(tmp.path, ".octo"))
  await fs.symlink(path.join(tmp.path, "outside"), path.join(tmp.path, ".octo/支付 完成"), "junction")
  await rejects(importOctoDesign(req), { code: "copy_failed" })
})

test("imports one page into D2C_页面名, preserving HTML and relative resources without unrelated files", async () => {
  await using tmp = await tmpdir()
  const title = "登录页"
  const page = path.join(tmp.path, ".octo", code, title)
  const html = '<link href="css/site.css"><img src="./assets/logo.svg">'
  await Bun.write(path.join(page, "index.html"), html)
  await Bun.write(path.join(page, "css/site.css"), ".logo { color: red }")
  await Bun.write(path.join(page, "assets/logo.svg"), "<svg/>")
  await Bun.write(path.join(page, "assets/nested/other.png"), "nested")
  await Bun.write(path.join(page, "dsl.json"), "{}")
  await Bun.write(path.join(page, "index.ets"), "source")
  await Bun.write(path.join(page, "screenshot.png"), "png")
  const files = ["index.html", "css/site.css", "assets/logo.svg", "dsl.json", "index.ets", "screenshot.png"]
  const req = request(
    tmp.path,
    files.map((file) => path.join(title, file)),
  )
  const result = await importOctoDesign(req)
  expect(result).toMatchObject({ name: title, kind: "html", scope: "session", sessionID, path: "D2C_登录页/index.html" })
  expect(JSON.stringify(result)).not.toContain(code)
  const copy = path.join(tmp.path, ".octo", sessionID, "outputs", result!.path)
  const dir = path.dirname(copy)
  expect(await Bun.file(copy).text()).toBe(html)
  expect(await Bun.file(path.join(dir, "css/site.css")).text()).toBe(".logo { color: red }")
  expect(await Bun.file(path.join(dir, "assets/logo.svg")).text()).toBe("<svg/>")
  expect(await Bun.file(path.join(dir, "assets/nested/other.png")).exists()).toBe(false)
  expect(await Bun.file(path.join(dir, ".octo-d2c.json")).json()).toEqual({ sessionID, id: result!.id, kind: "html" })
  expect(await Bun.file(path.join(dir, "dsl.json")).exists()).toBe(false)
  expect(await Bun.file(path.join(dir, "index.ets")).exists()).toBe(false)
  expect(await Bun.file(path.join(page, "dsl.json")).text()).toBe("{}")
})

test("a complete download manifest never publishes assets left by a previous extraction", async () => {
  await using tmp = await tmpdir()
  const page = path.join(tmp.path, ".octo", code, "首页")
  await Bun.write(path.join(page, "index.html"), '<img src="assets/old.svg">')
  await Bun.write(path.join(page, "assets/old.svg"), "stale")
  const result = await importOctoDesign({ ...request(tmp.path, ["首页/index.html"]), scope: "project" })
  const dir = path.dirname(path.join(tmp.path, result!.path))
  expect(await Bun.file(path.join(dir, "assets/old.svg")).exists()).toBe(false)
  expect(await Bun.file(path.join(page, "assets/old.svg")).text()).toBe("stale")
})

test("repeat or concurrent calls preserve the first snapshot and new turns number collisions in both scopes", async () => {
  await using tmp = await tmpdir()
  const source = path.join(tmp.path, ".octo", code, "index.html")
  for (const scope of ["project", "session"] as const) {
    await Bun.write(source, "v1")
    const req = { ...request(tmp.path, ["index.html"]), scope }
    const prefix = scope === "project" ? "output/" : ""
    const baseDir = scope === "project" ? tmp.path : path.join(tmp.path, ".octo", sessionID, "outputs")
    const [first, second] = await Promise.all([importOctoDesign(req), importOctoDesign(req)])
    expect(first?.path).toBe(`${prefix}D2C_设计预览/index.html`)
    expect(first).toEqual(second)
    await Bun.write(source, "v2")
    expect(await importOctoDesign(req)).toEqual(first)
    const next = await importOctoDesign({ ...req, messageID: "msg_next" })
    expect(next?.id).not.toBe(first?.id)
    expect(next?.path).toBe(`${prefix}D2C_设计预览 (2)/index.html`)
    expect(await Bun.file(path.join(baseDir, first!.path)).text()).toBe("v1")
    expect(await Bun.file(path.join(baseDir, next!.path)).text()).toBe("v2")
    await fs.rm(path.dirname(path.join(baseDir, first!.path)), { recursive: true })
    expect(await importOctoDesign({ ...req, messageID: "msg_next" })).toEqual(next)
  }
})

test("project previews preserve user files and reserve distinct page folders across sessions", async () => {
  await using tmp = await tmpdir()
  const output = path.join(tmp.path, "output")
  const source = path.join(tmp.path, ".octo", code, "首页")
  await Bun.write(path.join(source, "index.html"), "page")
  await Bun.write(path.join(source, "assets/logo.svg"), "logo")
  await Bun.write(path.join(output, "D2C_首页"), "user file")
  await fs.mkdir(path.join(output, "D2C_首页 (2)"))
  const req = { ...request(tmp.path, ["首页/index.html", "首页/assets/logo.svg"]), scope: "project" as const }
  const results = await Promise.all([importOctoDesign(req), importOctoDesign({ ...req, sessionID: "ses_other" })])
  expect(results.map((r) => r!.path).sort()).toEqual(["output/D2C_首页 (3)/index.html", "output/D2C_首页 (4)/index.html"])
  for (const result of results) {
    expect(result!.name).toBe("首页")
    const dir = path.dirname(path.join(tmp.path, result!.path))
    expect(await Bun.file(path.join(dir, "assets/logo.svg")).text()).toBe("logo")
    expect(await Bun.file(path.join(dir, ".octo-d2c.json")).json()).toEqual({
      sessionID: result!.sessionID,
      id: result!.id,
      kind: "html",
      workspace: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
  }
  const edited = path.join(tmp.path, results[0]!.path)
  await Bun.write(edited, "user edit")
  expect(await importOctoDesign(req)).toEqual(results[0])
  expect(await Bun.file(edited).text()).toBe("user edit")
  expect(await Bun.file(path.join(output, "D2C_首页")).text()).toBe("user file")
  expect(await fs.readdir(path.join(output, "D2C_首页 (2)"))).toEqual([])
})

test("page names normalize forbidden characters and avoid duplicating the D2C prefix", async () => {
  await using tmp = await tmpdir()
  const page = "D2C_首页~展示..新版/index.html"
  await Bun.write(path.join(tmp.path, ".octo", code, page), "page")
  expect(await importOctoDesign({ ...request(tmp.path, [page]), scope: "project" })).toMatchObject({
    name: "首页_展示_新版",
    path: "output/D2C_首页_展示_新版/index.html",
  })
  expect(await importOctoDesign({ ...request(tmp.path, [page]), scope: "session" })).toMatchObject({
    name: "首页_展示_新版",
    path: "D2C_首页_展示_新版/index.html",
  })
})

test("a screenshot cannot substitute for missing, stale or empty HTML", async () => {
  await using tmp = await tmpdir()
  const html = path.join(tmp.path, ".octo", code, "index.html")
  await Bun.write(path.join(tmp.path, ".octo", code, "screenshot.png"), "png")
  const req = request(tmp.path, ["screenshot.png", "index.html"])
  await rejects(importOctoDesign(req), { code: "missing_entry" })
  await Bun.write(html, "stale")
  await rejects(importOctoDesign(request(tmp.path, ["screenshot.png"])), { code: "missing_entry" })
  await Bun.write(html, "")
  await rejects(importOctoDesign(req), { code: "missing_entry" })
  expect(await fs.readdir(path.join(tmp.path, ".octo"))).toEqual([code])
})

test("automatic polling requires a matching input and task, and replyText skips leading non-text items", () => {
  const input = { input: `##${code}##` }
  const id = `input:${code}`
  const handoff = `# 任务仍在后台处理中\n\n| taskId | \`${id}\` |\n| 任务 | 处理设计稿: ${input.input} |\n`
  const running = handoff.replace("任务仍在后台处理中", "后台任务状态").replaceAll("\n", "\r\n")
  expect(getOctoDesignTask(input, handoff)).toBe(id)
  const directory = path.resolve("project")
  expect(getOctoDesignTask({ ...input, projectRoot: directory }, handoff, directory)).toBe(id)
  expect(getOctoDesignTask({ ...input, projectRoot: path.resolve("other") }, handoff, directory)).toBeUndefined()
  expect(getOctoDesignTask(input, running)).toBe(id)
  expect(getOctoDesignTask(input, replyText([{ type: "image" }, { type: "text", text: running }]))).toBe(id)
  expect(getOctoDesignTask({ ...input, saveName: "Export" }, running.replace(id, "input:Export"))).toBe("input:Export")
  expect(getOctoDesignTask(input, running.replace(id, "input:other"))).toBeUndefined()
  expect(getOctoDesignTask(input, running.replace(input.input, "##Other123##"))).toBeUndefined()
  expect(getOctoDesignTask(input, handoff.replace("任务仍在后台处理中", "下载完成"))).toBeUndefined()
  expect(getOctoDesignTask({ input: code }, handoff)).toBeUndefined()
  expect(getOctoDesignTask({ task: id }, running)).toBeUndefined()
  expect(getOctoDesignTask({ ...input, file: "file" }, running)).toBeUndefined()
})

test("only a matching handoff in this workspace, session and turn can resolve task polling", async () => {
  await using tmp = await tmpdir()
  await Bun.write(path.join(tmp.path, ".octo", code, "index.html"), "page")
  const req = request(tmp.path, ["index.html"])
  const task = "input:Export"
  const poll = { ...req, input: { task } }
  expect(await importOctoDesign(poll)).toBeUndefined()
  const handoff = "# 任务仍在后台处理中\n\n| taskId | `input:Export` |\n"
  expect(await importOctoDesign({ ...req, input: { ...req.input, saveName: "Export" }, text: handoff })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, text: "# 后台任务状态" })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, sessionID: "ses_different" })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, pending: new Map() })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, messageID: "msg_next" })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, scope: "project" })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, input: { task: "input:other" } })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, text: req.text.replaceAll(code, "xxxx1111") })).toBeUndefined()
  expect((await importOctoDesign(poll))?.kind).toBe("html")
})

test("ignores ordinary MCP results and mismatched input, and reports ambiguous or missing entries", async () => {
  await using tmp = await tmpdir()
  const req = request(tmp.path, ["dsl.json"])
  expect(await importOctoDesign({ ...req, text: "downloaded" })).toBeUndefined()
  await rejects(importOctoDesign({ ...req, text: req.text.replace("保存的文件：", "Files:") }), { code: "missing_entry" })
  expect(await importOctoDesign({ ...req, input: { input: "##BADVALUE##" } })).toBeUndefined()
  expect(await importOctoDesign({ ...req, text: req.text.replace("分享口令模式", "DesignGit 分享链接") })).toBeUndefined()
  expect(
    await importOctoDesign({ ...req, input: { ...req.input, projectRoot: path.dirname(tmp.path) } }),
  ).toBeUndefined()
  expect(await importOctoDesign({ ...req, sessionID: "../elsewhere" })).toBeUndefined()
  for (const files of [["dsl.json"], ["index.html"], ["注册/index.html", "登录/index.html"]]) {
    await rejects(importOctoDesign(request(tmp.path, files)), { code: "missing_entry" })
  }
})

test("rejects out-of-root paths and symlinks on both sides, cleaning any partial copy", async () => {
  await using tmp = await tmpdir()
  const source = path.join(tmp.path, ".octo", code)
  const outside = path.join(tmp.path, "outside")
  const output = path.join(tmp.path, ".octo", sessionID, "outputs")
  await fs.mkdir(outside)
  await Bun.write(path.join(source, "index.html"), "page")
  const req = request(tmp.path, ["index.html"])
  await rejects(importOctoDesign(request(tmp.path, ["../../outside/index.html"])), {
    code: "copy_failed",
  })
  await fs.symlink(outside, path.join(source, "assets"), "junction")
  await rejects(importOctoDesign(req), { code: "copy_failed" })
  expect(await fs.readdir(output)).toEqual([])
  await fs.unlink(path.join(source, "assets"))
  await fs.symlink(outside, path.join(tmp.path, "output"), "junction")
  await rejects(importOctoDesign({ ...req, scope: "project" }), { code: "copy_failed" })
  expect(await fs.readdir(outside)).toEqual([])
})

test("preserves unmarked user directories on collision and excludes metadata and skills", async () => {
  await using tmp = await tmpdir()
  const folder = `##${code}##-图表`
  const src = path.join(tmp.path, ".octo", code, folder)
  const files = ["index.html", "skills/helper.js", "arkUIDSL.json"]
  for (const file of files) await Bun.write(path.join(src, file), "example")
  const req = request(
    tmp.path,
    files.map((file) => path.join(folder, file)),
  )
  const result = await importOctoDesign(req)
  expect(result?.name).not.toContain(code)
  expect(result?.name).not.toContain("#")
  const dest = path.join(tmp.path, ".octo", sessionID, "outputs", result!.path)
  const dir = path.dirname(dest)
  expect((await fs.readdir(dir)).sort()).toEqual([".octo-d2c.json", "index.html"])
  await fs.unlink(path.join(dir, ".octo-d2c.json"))
  await Bun.write(dest, "modified")
  const next = await importOctoDesign(req)
  expect(next?.path).toBe(result!.path.replace("/index.html", " (2)/index.html"))
  expect(await Bun.file(dest).text()).toBe("modified")
})

test("extractDesignPending reads only the immediately preceding turn and hasDeliveredPreview ignores sibling errors", () => {
  const preview = {
    id: "0123456789ab",
    sessionID,
    name: "首页",
    path: "output/D2C_首页/index.html",
    scope: "project" as const,
    kind: "html" as const,
  }
  const meta = designPendingMetadata(preview, "ses_child_1")
  const marked = designPendingMetadata(preview, undefined, { sourceCodes: new Set(["abcdefgh"]) }, [
    { type: "text", text: "Homepage abcdefgh" },
  ])
  expect(marked.octo.designPending.sources).toEqual([{ offset: 8, length: 8 }])
  expect(JSON.stringify(marked)).not.toContain("abcdefgh")
  const msgs = [
    { info: { id: "u1", role: "user" }, parts: [{ type: "text", text: "下载" }] },
    { info: { id: "a1", role: "assistant" }, parts: [{ type: "text", text: "已就绪", metadata: meta }] },
    { info: { id: "u2", role: "user" }, parts: [{ type: "text", text: "继续" }] },
  ]
  expect(extractDesignPending(msgs, "u2", sessionID, "/repo")).toEqual({
    file: path.join("/repo", "output/D2C_首页/index.html"),
    childSessionID: "ses_child_1",
  })
  expect(extractDesignPending(msgs, "u2", "ses_other", "/repo")).toBeNull()
  const afterNormal = [
    ...msgs,
    { info: { id: "a2", role: "assistant" }, parts: [{ type: "text", text: "改完了" }] },
    { info: { id: "u3", role: "user" }, parts: [{ type: "text", text: "下一个问题" }] },
  ]
  expect(extractDesignPending(afterNormal, "u3", sessionID, "/repo")).toBeNull()
  const completed = { type: "tool", state: { status: "completed", metadata: { octoDesignPreview: preview } } }
  expect(hasDeliveredPreview({}, [completed])).toBe(false)
  const sibling = (status: string) => ({ type: "tool", state: { status } })
  expect(hasDeliveredPreview({ delivered: preview }, [completed, sibling("error")])).toBe(true)
  expect(hasDeliveredPreview({ delivered: preview }, [completed, sibling("running")])).toBe(false)
  expect(hasDeliveredPreview({ delivered: preview }, [completed, sibling("pending")])).toBe(false)
})

test("copies only listed shared assets without overwriting page-local names or changing the download", async () => {
  await using tmp = await tmpdir()
  const source = path.join(tmp.path, ".octo", code)
  const html = '<link href="../assets/css/a%20b.css"><img src="../assets/图.svg?size=2#icon"><img src="assets/图.svg">' +
    '<source srcset="assets/图.svg 1x, ../assets/图.svg?size=2 2x, ../assets/图.svg#large 3x">' +
    '<style>body{background:url(../assets/图.svg)}</style><div style="background-image:url(&quot;../assets/图.svg#icon&quot;)"></div>'
  await Bun.write(path.join(source, "登录/index.html"), html)
  await Bun.write(path.join(source, "登录/assets/图.svg"), "local")
  await Bun.write(path.join(source, "assets/css/a b.css"), "body{}")
  await Bun.write(path.join(source, "assets/图.svg"), "shared")
  await Bun.write(path.join(source, "assets/other.png"), "other")
  const result = await importOctoDesign(request(tmp.path, ["登录/index.html", "登录/assets/图.svg", "assets/图.svg", "assets/css/a b.css"]))
  const copy = path.join(tmp.path, ".octo", sessionID, "outputs", result!.path)
  const dir = path.dirname(copy)
  expect(await Bun.file(copy).text()).toBe(html.replaceAll("../assets/", "shared/assets/"))
  expect(await Bun.file(path.join(source, "登录/index.html")).text()).toBe(html)
  expect(await Bun.file(path.join(dir, "assets/图.svg")).text()).toBe("local")
  expect(await Bun.file(path.join(dir, "shared/assets/css/a b.css")).text()).toBe("body{}")
  expect(await Bun.file(path.join(dir, "shared/assets/other.png")).exists()).toBe(false)
  expect(await Bun.file(path.join(dir, "shared/assets/图.svg")).text()).toBe("shared")
})

test("rebases SVG xlink:href only for listed shared images", async () => {
  await using tmp = await tmpdir()
  const source = path.join(tmp.path, ".octo", code)
  const html = '<!-- ../assets/old.svg --><svg><image xlink:href="../assets/图.svg?size=2#icon"/></svg>'
  await Bun.write(path.join(source, "页面/index.html"), html)
  await Bun.write(path.join(source, "assets/图.svg"), "<svg/>")
  await rejects(importOctoDesign(request(tmp.path, ["页面/index.html"])), { code: "copy_failed" })
  const result = await importOctoDesign(request(tmp.path, ["页面/index.html", "assets/图.svg"]))
  const copy = path.join(tmp.path, ".octo", sessionID, "outputs", result!.path)
  expect(await Bun.file(copy).text()).toBe(html.replace("../assets/图.svg", "shared/assets/图.svg"))
  expect(await Bun.file(path.join(path.dirname(copy), "shared/assets/图.svg")).text()).toBe("<svg/>")
})

test("keeps shared paths in HTML comments verbatim without requiring or copying them", async () => {
  await using tmp = await tmpdir()
  const html = '<!-- <img src="../assets/old.svg"> -->\n<main>登录</main>'
  await Bun.write(path.join(tmp.path, ".octo", code, "页面/index.html"), html)
  const result = await importOctoDesign(request(tmp.path, ["页面/index.html"]))
  const copy = path.join(tmp.path, ".octo", sessionID, "outputs", result!.path)
  expect(await Bun.file(copy).text()).toBe(html)
  expect((await fs.readdir(path.dirname(copy))).sort()).toEqual([".octo-d2c.json", "index.html"])
})

test("keeps a stylesheet's shared image under the preview ticket even when the manifest lists it first", async () => {
  await using tmp = await tmpdir()
  const source = path.join(tmp.path, ".octo", code)
  const css = "body{background:url('../../assets/hero.svg?size=2#icon')}"
  await Bun.write(path.join(source, "landing/index.html"), '<link rel="stylesheet" href="./styles/site.css">')
  await Bun.write(path.join(source, "landing/styles/site.css"), css)
  await Bun.write(path.join(source, "assets/hero.svg"), "hero")
  const result = await previewResult(request(tmp.path, ["assets/hero.svg", "landing/index.html", "landing/styles/site.css"]))
  expect(result?.preview.path).toBe("D2C_landing/index.html")
  const dir = path.join(tmp.path, ".octo", sessionID, "outputs", "D2C_landing")
  const copy = await Bun.file(path.join(dir, "styles/site.css")).text()
  expect(copy).toBe("body{background:url('../shared/assets/hero.svg?size=2#icon')}")
  const ticket = "http://localhost/artifact/d2c/t/ticket/"
  expect(new URL(copy.split("'")[1], ticket + "styles/site.css").href).toBe(ticket + "shared/assets/hero.svg?size=2#icon")
  expect(await Bun.file(path.join(dir, "shared/assets/hero.svg")).text()).toBe("hero")
  expect(await Bun.file(path.join(source, "landing/styles/site.css")).text()).toBe(css)
})

test("rebases shared imports and URLs in nested page assets without changing page-local references", async () => {
  await using tmp = await tmpdir()
  const source = path.join(tmp.path, ".octo", code)
  const css = '@import "../../../assets/a%20b.css"; .a{background:url( ../../../assets/a.svg ),url(../a.svg)}'
  await Bun.write(path.join(source, "landing/index.html"), '<link rel="stylesheet" href="assets/themes/dark.css">')
  await Bun.write(path.join(source, "landing/assets/themes/dark.css"), css)
  await Bun.write(path.join(source, "landing/assets/a.svg"), "local")
  await Bun.write(path.join(source, "assets/a.svg"), "shared")
  await Bun.write(path.join(source, "assets/a b.css"), ".b{background:url(a.svg)}")
  const files = ["landing/index.html", "landing/assets/themes/dark.css", "landing/assets/a.svg", "assets/a.svg", "assets/a b.css"]
  const result = await importOctoDesign(request(tmp.path, files))
  const dir = path.dirname(path.join(tmp.path, ".octo", sessionID, "outputs", result!.path))
  expect(await Bun.file(path.join(dir, "assets/themes/dark.css")).text()).toBe(css.replaceAll("../../../", "../../shared/"))
  expect(await Bun.file(path.join(dir, "shared/assets/a b.css")).text()).toBe(".b{background:url(a.svg)}")
  expect(await Bun.file(path.join(dir, "assets/a.svg")).text()).toBe("local")
  expect(await Bun.file(path.join(dir, "shared/assets/a.svg")).text()).toBe("shared")
})

test("falls back to the MCP result for unsafe, unlisted or conflicting stylesheet resources", async () => {
  await using tmp = await tmpdir()
  const source = path.join(tmp.path, ".octo", code)
  const files = ["landing/index.html", "landing/site.css"]
  const req = request(tmp.path, [...files, "assets/a.svg"])
  await Bun.write(path.join(source, "landing/index.html"), '<link rel="stylesheet" href="site.css">')
  await Bun.write(path.join(source, "assets/a.svg"), "shared")
  for (const url of ["../../assets/a.svg", "../assets/%2e%2e/a.svg", "../assets/sub%2fa.svg", "../assets/b.svg"]) {
    await Bun.write(path.join(source, "landing/site.css"), `body{background:url(${url})}`)
    expect(await previewResult(req)).toBeUndefined()
  }
  await Bun.write(path.join(source, "landing/site.css"), "body{background:url(../assets/a.svg)}")
  expect(await previewResult(request(tmp.path, files))).toBeUndefined()
  await Bun.write(path.join(source, "landing/shared/assets/a.svg"), "local")
  expect(await previewResult(request(tmp.path, [...files, "assets/a.svg", "landing/shared/assets/a.svg"]))).toBeUndefined()
  await fs.link(path.join(source, "assets/a.svg"), path.join(tmp.path, "outside.svg"))
  expect(await previewResult(req)).toBeUndefined()
  expect(await fs.readdir(path.join(tmp.path, ".octo", sessionID, "outputs"))).toEqual([])
})

test("rejects missing, unlisted, unsupported and linked shared assets before publishing", async () => {
  await using tmp = await tmpdir()
  const source = path.join(tmp.path, ".octo", code)
  const entry = path.join(source, "登录/index.html")
  const req = request(tmp.path, ["登录/index.html", "assets/a.svg"])
  await Bun.write(entry, '<img src="../assets/a.svg">')
  await fs.mkdir(path.join(source, "assets"))
  await rejects(importOctoDesign(req), { code: "copy_failed" })
  await Bun.write(path.join(source, "assets/a.svg"), "shared")
  await rejects(importOctoDesign(request(tmp.path, ["登录/index.html"])), { code: "copy_failed" })
  for (const html of [
    '<style>body { background:url(../assets/missing.svg) }</style>',
    '<div style="background:url(../assets/%2e%2e/a.svg)"></div>',
    '<script>fetch("../assets/a.svg")</script>',
    '<script>fetch("../assets/a.svg")</script><!-- ../assets/a.svg -->',
    '<script>const text = "<!-- ../assets/a.svg -->"</script>',
    '<base href="other/"><img src="../assets/a.svg">',
    '<img src="../assets/%2e%2e/a.svg">',
    '<source srcset="../assets/a.svg 1x, ../assets/unknown.svg 2x">',
  ]) {
    await Bun.write(entry, html)
    await rejects(importOctoDesign(req), { code: "copy_failed" })
  }
  await Bun.write(entry, '<img src="../assets/a.svg">')
  await fs.link(path.join(source, "assets/a.svg"), path.join(tmp.path, "outside.svg"))
  await rejects(importOctoDesign(req), { code: "copy_failed" })
  expect(await fs.readdir(path.join(tmp.path, ".octo", sessionID, "outputs"))).toEqual([])
})
