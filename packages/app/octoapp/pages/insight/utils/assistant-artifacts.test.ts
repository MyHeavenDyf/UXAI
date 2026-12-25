import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { DesktopApi } from "../lib/electron-api"
import { resolveAssistantArtifacts } from "./assistant-artifacts"
import { materializedLocalPath, materializeUriCardToOutputs } from "./local-resource"

const original = Object.getOwnPropertyDescriptor(window, "api")
const roots: string[] = []
afterEach(async () => {
  if (original) Object.defineProperty(window, "api", original)
  if (!original) Reflect.deleteProperty(window, "api")
  await Promise.all(roots.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "insight-assistant-artifacts-"))
  roots.push(directory)
  const output = (name: string, sid = "s1") => join(directory, ".octo", sid, "outputs", name)
  const calls: string[] = []
  const api: DesktopApi = {
    fileExists: path => Bun.file(path).exists(),
    downloadResourceToTemp: async (uri, namespace, name, dir, sid) => {
      calls.push(uri)
      if (dir !== directory || namespace !== uri) throw new Error("资源键或目录不匹配")
      const path = output(name, sid)
      await Bun.write(path, name)
      return path
    },
  }
  Object.defineProperty(window, "api", { configurable: true, value: api })
  const input = { directory, sessionID: "s1", messageID: crypto.randomUUID(), active: () => true }
  return { output, calls, input, api }
}

function link(name: string) {
  return { type: "resource_link", uri: "https://example.test/" + name, name, mimeType: "text/markdown", business_type: "key_findings" }
}

function task(id: string, status: string, name: string, tool = "get_task_result") {
  const output = JSON.stringify({ structuredContent: { task_id: id, status }, content: [link(name)] })
  return { type: "tool", tool, state: { status: "completed", output } }
}

test("仅取本轮成功写入的 HTML、Markdown，忽略上传文件、历史文件、已删除文件和内联内容", async () => {
  const { input, output } = await setup()
  const upload = join(input.directory, ".octo", "s1", "uploads", "附件.md")
  const other = output("其他会话.md", "s2")
  const paths = [output("报告.HTML"), output("子目录/结论.md"), output("表格.xlsx"), upload, other]
  await Promise.all([...paths, output("历史.md"), output("失败.md")].map(path => Bun.write(path, "content")))
  const parts = [
    ...paths.map(filepath => ({ type: "tool", tool: "write", state: { status: "completed", metadata: { filepath } } })),
    { type: "tool", tool: "edit", state: { status: "completed", input: { filePath: paths[1] } } },
    { type: "tool", tool: "write", state: { status: "completed", input: { filePath: output("已删除.md") } } },
    { type: "tool", tool: "write", state: { status: "error", input: { filePath: output("失败.md") } } },
    { type: "text", text: "<html>内联预览</html>" },
  ]
  expect(await resolveAssistantArtifacts({ ...input, parts })).toEqual(paths.slice(0, 2))
})

test("只下载允许的远程产物，重复查询按首次完成结果及 URI 去重", async () => {
  const { input, output, calls } = await setup()
  const parts = [
    task("a", "processing", "处理中.md"),
    task("a", "completed", "完成.md"),
    task("a", "completed", "重复查询.md"),
    task("b", "failed", "失败.md"),
    task("c", "completed", "停止.md", "stop_task"),
    link("完成.md"), link("图表.htm"), link("图表.htm"), link("报告"), link("表格.xlsx"), link("图片.png"),
    { ...link("本地.md"), uri: "file:///tmp/private.md" },
  ]
  expect(await resolveAssistantArtifacts({ ...input, parts })).toEqual([output("完成.md"), output("图表.htm"), output("报告.md")])
  expect(calls).toEqual(["完成.md", "图表.htm", "报告"].map(name => link(name).uri))
})

test("普通网页、正文中的 Markdown 链接与文件附件不作为交付件下载", async () => {
  const { input, calls } = await setup()
  const parts = [
    { type: "text", text: "https://example.test/report.html\n[报告](https://example.test/report.md)" },
    { type: "text", text: JSON.stringify(link("正文中的示例.md")) },
    { type: "file", url: "https://example.test/input.md", filename: "input.md", mime: "text/markdown" },
    { type: "tool", state: { status: "running" }, metadata: { resource_link: link("未完成.md") } },
  ]
  expect(await resolveAssistantArtifacts({ ...input, parts })).toEqual([])
  expect(calls).toEqual([])
})

test("助手与卡片复用同会话的在途下载，不跨会话共用文件", async () => {
  const { input, output, calls } = await setup()
  const resource = link("并发.md")
  const card = { id: "ui", type: "markdown", source: "uri" as const, uri: resource.uri, fileName: resource.name }
  const [files] = await Promise.all([
    resolveAssistantArtifacts({ ...input, parts: [resource] }),
    materializeUriCardToOutputs(card, input.directory, "s1"),
    materializeUriCardToOutputs({ ...card, id: "other" }, input.directory, "s2"),
  ])
  expect(calls).toHaveLength(2)
  expect(files).toEqual([output(resource.name)])
  expect(materializedLocalPath("ui")).toBe(output(resource.name))
  expect(materializedLocalPath("other")).toBe(output(resource.name, "s2"))
})

test("同一目录中不同 URI 的同名文件依次分配落点，不互相覆盖", async () => {
  const { input, api, output } = await setup()
  api.downloadResourceToTemp = async uri => {
    const path = await Bun.file(output("报告.md")).exists() ? output("报告 (2).md") : output("报告.md")
    await Bun.sleep(5)
    await Bun.write(path, uri)
    return path
  }
  const parts = ["first", "second"].map(id => ({ ...link("报告.md"), uri: "https://example.test/" + id }))
  const paths = await resolveAssistantArtifacts({ ...input, parts })
  expect(paths).toEqual([output("报告.md"), output("报告 (2).md")])
  expect(await Promise.all(paths.map(path => Bun.file(path).text()))).toEqual(parts.map(part => part.uri))
})

test("失败下载释放在途记录，后续重试可正常落盘", async () => {
  const { input, api, output } = await setup()
  const parts = [link("重试.md")]
  const download = api.downloadResourceToTemp
  api.downloadResourceToTemp = async () => { throw new Error("下载中断") }
  expect(await resolveAssistantArtifacts({ ...input, parts })).toEqual([])
  api.downloadResourceToTemp = download
  expect(await resolveAssistantArtifacts({ ...input, parts })).toEqual([output("重试.md")])
})

test("下载期间关闭推送则丢弃结果，落盘到其他目录的文件也不外发", async () => {
  const { input, api, output } = await setup()
  const upload = join(input.directory, ".octo", "s1", "uploads", "越界.md")
  await Bun.write(upload, "private")
  api.downloadResourceToTemp = async () => upload
  expect(await resolveAssistantArtifacts({ ...input, parts: [link("越界.md")] })).toEqual([])
  const enabled = { value: true }
  api.downloadResourceToTemp = async () => {
    await Bun.write(output("关闭.md"), "完成")
    enabled.value = false
    return output("关闭.md")
  }
  expect(await resolveAssistantArtifacts({ ...input, active: () => enabled.value, parts: [link("关闭.md")] })).toEqual([])
  expect(enabled.value).toBe(false)
})
