import { expect, test } from "bun:test"
import { rejects } from "node:assert/strict"
import { channel } from "node:diagnostics_channel"
import { sanitizeDesignTrace, type DesignTraceEvent } from "@opencode-ai/core/design-preview-trace"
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
    callID: "call_first",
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
  expect(result?.path).toMatch(/^output\/0123456789ab\/支付 完成-[a-f0-9]{12}\/index\.html$/)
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
    req.text.replace("`index.html`", "`index.ets`") + "\n请打开 index.html",
    "总页面数：2，全部成功\n- 共生成 2 个输出文件，0 个资源文件",
    `# 下载完成\n| 保存目录 | \`${path.dirname(entry)}\` |\n目录中的文件：\n- \`${entry}\``,
    `# 设计稿下载完成\n| 来源 | fileKey ${code} |\n| 保存路径 | \`${path.join(path.dirname(entry), "dsl.json")}\` |`,
  ]) expect(await importOctoDesign({ ...req, text })).toBeUndefined()
  expect(await importOctoDesign({ ...req, input: { file: "支付 完成" } })).toBeUndefined()
  const task = `input:${code}`
  const pending = `# 任务仍在后台处理中\n| taskId | \`${task}\` |\n| 任务 | 处理设计稿: ${code} |\n`
  expect(getOctoDesignTask(req.input, pending)).toBe(task)
  expect(getOctoDesignTask(req.input, pending.replace(task, "input:Other123"))).toBeUndefined()
  expect(await importOctoDesign({ ...req, text: pending })).toBeUndefined()
  const poll = { ...req, callID: "call_poll", input: { task } }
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

test("diagnostics identify silent skips, entry failures and successful imports without leaking the manifest", async () => {
  await using tmp = await tmpdir()
  const req = request(tmp.path, ["页面/index.html"])
  const raw: unknown[] = []
  const bus = channel("octo.design-preview")
  const observe = (event: unknown) => raw.push(event)
  bus.subscribe(observe)
  try {
    await importOctoDesign({ ...req, input: { ...req.input, projectRoot: path.dirname(tmp.path) } })
    await importOctoDesign({ ...req, input: { task: "input:untracked" } })
    await importOctoDesign({ ...req, text: "downloaded" })
    await importOctoDesign({ ...req, text: req.text.replace(code, "OTHER123") })
    await rejects(importOctoDesign({ ...req, text: req.text.replace("保存的文件：", "Files:") }))
    await rejects(importOctoDesign(request(tmp.path, ["A/index.html", "B/index.html"])))
    await Bun.write(path.join(tmp.path, ".octo", code, "页面/index.html"), "secret-content")
    const result = await importOctoDesign(req)
    const events = raw.map(sanitizeDesignTrace).filter((item): item is DesignTraceEvent => !!item)
    expect(raw).toEqual(events)
    expect(events.flatMap((e) => e.reason ?? [])).toEqual([
      "root_mismatch", "unknown_task", "title_mismatch", "source_mismatch", "invalid_manifest", "multiple_pages", "created",
    ])
    expect(events.at(-1)).toMatchObject({ stage: "import.ready", preview: result?.id, scope: "session", kind: "html" })
    for (const value of [code, tmp.path, "页面", "secret-content", req.sessionID, req.callID, req.messageID]) {
      expect(JSON.stringify(events)).not.toContain(value)
    }
  } finally {
    bus.unsubscribe(observe)
  }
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
  const [first, second] = await Promise.all([importOctoDesign(req), importOctoDesign({ ...req, callID: "again" })])
  expect(first?.path).toMatch(/^output\/0123456789ab\/设计预览-[a-f0-9]{12}\/index\.html$/)
  expect(first).toEqual(second)
  await Bun.write(source, "v2")
  expect(await importOctoDesign(req)).toEqual(first)
  const next = await importOctoDesign({ ...req, messageID: "msg_next" })
  expect(next?.id).not.toBe(first?.id)
  expect(await Bun.file(path.join(tmp.path, first!.path)).text()).toBe("v1")
  expect(await Bun.file(path.join(tmp.path, next!.path)).text()).toBe("v2")
  expect(await fs.readdir(path.join(tmp.path, "output", "0123456789ab"))).toHaveLength(2)
})

test("the declared file list decides the entry, even with a stale HTML file from another download", async () => {
  await using tmp = await tmpdir()
  await Bun.write(path.join(tmp.path, ".octo", code, "index.html"), "stale")
  await Bun.write(path.join(tmp.path, ".octo", code, "screenshot.png"), "png")
  const req = request(tmp.path, ["screenshot.png"])
  const result = await importOctoDesign({ ...req, input: { ...req.input, downloadOnly: true } })
  expect(result?.kind).toBe("image")
  expect(result?.path).toEndWith("/screenshot.png")
  const copy = path.join(tmp.path, ".octo", sessionID, "outputs", result!.path)
  expect(await Bun.file(copy).text()).toBe("png")
  expect(await Bun.file(path.join(path.dirname(copy), "index.html")).exists()).toBe(false)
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
  const poll = { ...req, callID: "poll", input: { task } }
  expect(await importOctoDesign(poll)).toBeUndefined()
  const handoff = "# 任务仍在后台处理中\n\n| taskId | `input:Export` |\n"
  expect(await importOctoDesign({ ...req, input: { ...req.input, saveName: "Export" }, text: handoff })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, text: "# 后台任务状态" })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, sessionID: "ses_different" })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, messageID: "msg_next" })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, scope: "project" })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, input: { task: "input:other" } })).toBeUndefined()
  expect(await importOctoDesign({ ...poll, text: req.text.replaceAll(code, "xxxx1111") })).toBeUndefined()
  expect((await importOctoDesign(poll))?.kind).toBe("html")
})

test("ignores ordinary MCP results and mismatched input, and reports ambiguous or missing entries", async () => {
  await using tmp = await tmpdir()
  const req = request(tmp.path, ["dsl.json"])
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
