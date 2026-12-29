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

test("diagnostics identify silent skips, entry failures and successful imports without leaking the manifest", async () => {
  await using tmp = await tmpdir()
  const req = request(tmp.path, ["页面/index.html"])
  const events: DesignTraceEvent[] = []
  const bus = channel("octo.design-preview")
  const observe = (event: unknown) => events.push(event as DesignTraceEvent)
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
    expect(events.flatMap((e) => e.reason ?? [])).toEqual([
      "root_mismatch", "unknown_task", "title_mismatch", "source_mismatch", "invalid_manifest", "multiple_pages", "created",
    ])
    expect(events.at(-1)).toMatchObject({ stage: "import.ready", preview: result?.id, scope: "session", kind: "html" })
    expect(events.map(sanitizeDesignTrace)).toEqual(events)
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

test("automatic polling requires an explicit share code and the matching task in a pending response", () => {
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
