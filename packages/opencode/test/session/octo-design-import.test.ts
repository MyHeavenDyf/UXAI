import { expect, test } from "bun:test"
import { rejects } from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { getOctoDesignTask, importOctoDesign } from "@/session/octo-design-import"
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

test("fileKey conversion imports only the emitted page and excludes the key, SDK files and stale siblings", async () => {
  await using tmp = await tmpdir()
  const page = path.join(tmp.path, ".octo", "支付 完成")
  await Bun.write(path.join(page, "index.html"), "<img src='./assets/icon.svg'>")
  await Bun.write(path.join(page, "screenshot.png"), "shot")
  await Bun.write(path.join(page, "assets/icon.svg"), "<svg/>")
  await Bun.write(path.join(page, "dsl.json"), "private")
  await Bun.write(path.join(tmp.path, ".octo", code, "index.html"), "stale")
  await Bun.write(path.join(tmp.path, ".octo", "other", "index.html"), "unrelated")
  const req = converted(tmp.path)
  const result = await importOctoDesign({ ...req, scope: "project" })
  expect(result).toMatchObject({ name: "支付 完成", path: "output/D2C_支付 完成/index.html" })
  expect(JSON.stringify(result)).not.toContain(code)
  expect(JSON.stringify(result)).not.toContain(".octo")
  const copy = path.join(tmp.path, result!.path)
  expect(await Bun.file(copy).text()).toBe("<img src='./assets/icon.svg'>")
  expect(await Bun.file(path.join(path.dirname(copy), "assets/icon.svg")).text()).toBe("<svg/>")
  expect((await fs.readdir(path.dirname(copy))).sort()).toEqual([".octo-d2c.json", "assets", "index.html", "screenshot.png"])
  const partial = req.text.replace(/^> 文件已写入 .*$/m, "> 设计稿截图和部分图片资源未下载成功。")
  expect((await importOctoDesign({ ...req, text: partial }))?.kind).toBe("html")
})

test("fileKey results require the exact source, directory and emitted HTML, including after a handoff", async () => {
  await using tmp = await tmpdir()
  const req = converted(tmp.path)
  const entry = path.join(tmp.path, ".octo", "支付 完成", "index.html")
  await Bun.write(entry, "page")
  await Bun.write(path.join(path.dirname(entry), "screenshot.png"), "shot")
  for (const text of [
    req.text.replace(code, "Other123"),
    req.text.replace("fileKey", "URL"),
    req.text.replace(".octo/支付 完成/", ".octo/其它页面/"),
    req.text.replace("| 来源 |", "| 页面数 | 2 |\r\n| 来源 |"),
    "总页面数：2，全部成功\n- 共生成 2 个输出文件，0 个资源文件",
    `# 下载完成\n| 保存目录 | \`${path.dirname(entry)}\` |\n目录中的文件：\n- \`${entry}\``,
    `# 设计稿下载完成\n| 来源 | fileKey ${code} |\n| 保存路径 | \`${path.join(path.dirname(entry), "dsl.json")}\` |`,
  ]) expect(await importOctoDesign({ ...req, text })).toBeUndefined()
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

test("supports a DesignGit archive and a download that explicitly saved this input's HTML", async () => {
  await using tmp = await tmpdir()
  const sc = "_Abcd1234Abcd1234"
  const base = request(tmp.path, ["页面/index.html"])
  const text = base.text.replaceAll(code, sc)
    .replace("分享口令模式", "DesignGit 分享链接")
    .replace(`分享口令 ${sc}（原始压缩包: export.zip）`, `DesignGit 分享码 (sc=${sc})`)
  await Bun.write(path.join(tmp.path, ".octo", sc, "页面/index.html"), "zip")
  expect(await importOctoDesign({ ...base, input: { input: sc }, text })).toMatchObject({ name: "页面", kind: "html" })
  expect(await importOctoDesign({ ...base, text })).toBeUndefined()
  const file = path.join(tmp.path, ".octo", code, "index.html")
  await Bun.write(file, "direct")
  const download = `# 设计稿下载完成\n| 来源 | fileKey ${code} |\n| 保存路径 | \`${file}\` |`
  expect(await importOctoDesign({ ...base, text: download })).toMatchObject({ name: "设计预览", kind: "html" })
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

test("imports one page, preserving HTML and relative resources without unrelated source files", async () => {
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
  expect(result).toMatchObject({ name: title, kind: "html", scope: "session", sessionID })
  expect(result?.path).toMatch(/^登录页-[a-f0-9]{12}\/index\.html$/)
  expect(JSON.stringify(result)).not.toContain(code)
  const copy = path.join(tmp.path, ".octo", sessionID, "outputs", result!.path)
  const dir = path.dirname(copy)
  expect(await Bun.file(copy).text()).toBe(html)
  expect(await Bun.file(path.join(dir, "css/site.css")).text()).toBe(".logo { color: red }")
  expect(await Bun.file(path.join(dir, "assets/logo.svg")).text()).toBe("<svg/>")
  expect(await Bun.file(path.join(dir, "assets/nested/other.png")).text()).toBe("nested")
  expect(await Bun.file(path.join(dir, ".octo-d2c.json")).json()).toEqual({ sessionID, id: result!.id, kind: "html" })
  expect(await Bun.file(path.join(dir, "dsl.json")).exists()).toBe(false)
  expect(await Bun.file(path.join(dir, "index.ets")).exists()).toBe(false)
  expect(await Bun.file(path.join(page, "dsl.json")).text()).toBe("{}")
})

test("repeat or concurrent calls preserve the first snapshot, a new user turn creates another", async () => {
  await using tmp = await tmpdir()
  const source = path.join(tmp.path, ".octo", code, "index.html")
  await Bun.write(source, "v1")
  const req = { ...request(tmp.path, ["index.html"]), scope: "project" as const }
  const [first, second] = await Promise.all([importOctoDesign(req), importOctoDesign(req)])
  expect(first?.path).toBe("output/D2C_设计预览/index.html")
  expect(first).toEqual(second)
  await Bun.write(source, "v2")
  expect(await importOctoDesign(req)).toEqual(first)
  const next = await importOctoDesign({ ...req, messageID: "msg_next" })
  expect(next?.id).not.toBe(first?.id)
  expect(next?.path).toBe("output/D2C_设计预览 (2)/index.html")
  expect(await Bun.file(path.join(tmp.path, first!.path)).text()).toBe("v1")
  expect(await Bun.file(path.join(tmp.path, next!.path)).text()).toBe("v2")
  expect(await fs.readdir(path.join(tmp.path, "output"))).toHaveLength(2)
  await fs.rm(path.dirname(path.join(tmp.path, first!.path)), { recursive: true })
  expect(await importOctoDesign({ ...req, messageID: "msg_next" })).toEqual(next)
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
      sessionID: result!.sessionID, id: result!.id, kind: "html",
    })
  }
  const edited = path.join(tmp.path, results[0]!.path)
  await Bun.write(edited, "user edit")
  expect(await importOctoDesign(req)).toEqual(results[0])
  expect(await Bun.file(edited).text()).toBe("user edit")
  expect(await Bun.file(path.join(output, "D2C_首页")).text()).toBe("user file")
  expect(await fs.readdir(path.join(output, "D2C_首页 (2)"))).toEqual([])
})

test("project page names remain browsable in the file panel", async () => {
  await using tmp = await tmpdir()
  const page = "首页~展示..新版/index.html"
  await Bun.write(path.join(tmp.path, ".octo", code, page), "page")
  const result = await importOctoDesign({ ...request(tmp.path, [page]), scope: "project" })
  expect(result?.path).toBe("output/D2C_首页_展示_新版/index.html")
})

test("project retries also recognize a marked legacy copy and avoid duplicating the D2C prefix", async () => {
  await using tmp = await tmpdir()
  await Bun.write(path.join(tmp.path, ".octo", code, "D2C_首页/index.html"), "page")
  const req = { ...request(tmp.path, ["D2C_首页/index.html"]), scope: "project" as const }
  const first = await importOctoDesign(req)
  expect(first).toMatchObject({ name: "首页", path: "output/D2C_首页/index.html" })
  const legacy = `output/0123456789ab/D2C_首页-${first!.id}`
  await fs.mkdir(path.join(tmp.path, "output", "0123456789ab"))
  await fs.rename(path.dirname(path.join(tmp.path, first!.path)), path.join(tmp.path, legacy))
  expect(await importOctoDesign(req)).toMatchObject({ name: "D2C_首页", path: legacy + "/index.html" })
  expect(await fs.readdir(path.join(tmp.path, "output"))).toEqual(["0123456789ab"])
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

test("automatic polling requires a matching input and task in a pending response", () => {
  const input = { input: `##${code}##` }
  const id = `input:${code}`
  const handoff = `# 任务仍在后台处理中\n\n| taskId | \`${id}\` |\n| 任务 | 处理设计稿: ${input.input} |\n`
  const running = handoff.replace("任务仍在后台处理中", "后台任务状态").replaceAll("\n", "\r\n")
  expect(getOctoDesignTask(input, handoff)).toBe(id)
  expect(getOctoDesignTask(input, running)).toBe(id)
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
  expect(
    await importOctoDesign({ ...req, text: req.text.replace("分享口令模式", "DesignGit 分享链接") }),
  ).toBeUndefined()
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

test("preserves existing user files on collision and excludes metadata and skills from the published copy", async () => {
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
  await rejects(importOctoDesign(req), { code: "copy_failed" })
  expect(await Bun.file(dest).text()).toBe("modified")
})
