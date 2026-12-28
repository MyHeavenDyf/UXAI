import { randomUUID } from "node:crypto"
import { record } from "@/tracking/facts"
import { resolveOutputType } from "@/tracking/output-type"

// 只登记 worker 正在执行的 Insight 会话。仅消费 MCP 返回的协议字段，不扫描普通工具或模型文本里的 URL。
export const scheduledResources = new Map<string, { files: Map<string, string>; tasks: Set<string> }>()

export function captureScheduledResources(sessionID: string, tool: string, result: unknown) {
  const run = scheduledResources.get(sessionID)
  if (!run || /(?:^|[_:])stop_task$/.test(tool)) return
  const response = record(result)
  const status = record(response.structuredContent)
  if (response.isError || (status.task_id && status.status !== "completed")) return
  if (!Array.isArray(response.content)) return
  // 一些 MCP 网关把 CallToolResult 包进一个 text 块，前端从 state.output 的 JSON 读取这些卡片。
  const content = response.content
  const text = content.length === 1 ? record(content[0]).text : undefined
  const envelope = typeof text === "string" && text.trimStart().startsWith("{") ? parseEnvelope(text) : undefined
  const nested = record(envelope?.structuredContent)
  if (envelope?.isError || (nested.task_id && nested.status !== "completed")) return
  // 与 task-detect 的 firstWithLinks 一致，重复查询可能返回不同签名的同一批文件。
  const task = String(status.task_id ?? nested.task_id ?? "")
  if (task && run.tasks.has(task)) return
  for (const item of Array.isArray(envelope?.content) ? envelope.content : content) {
    const link = record(item)
    if (link.type !== "resource_link" || typeof link.uri !== "string" || typeof link.mimeType !== "string") continue
    if (!URL.canParse(link.uri)) continue
    const url = new URL(link.uri)
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) continue
    if (/^(localhost\.?|127\.|0\.|169\.254\.|\[::)/i.test(url.hostname)) continue
    const name = typeof link.name === "string" && link.name ? link.name : url.pathname.split("/").pop() || "download"
    if (name.startsWith(".") || /[/\\\0]/.test(name)) continue
    const markdown = resolveOutputType(name, link.mimeType) === "markdown" && !/\.(md|markdown|mdown|mkd)$/i.test(name)
    if (task) run.tasks.add(task)
    if (!run.files.has(link.uri)) run.files.set(link.uri, markdown ? name + ".md" : name)
  }
}

function parseEnvelope(text: string) {
  try {
    return record(JSON.parse(text))
  } catch {
    return undefined
  }
}

type ParentPort = {
  postMessage(message: unknown): void
  on(event: "message", listener: (event: { data: unknown }) => void): void
  off(event: "message", listener: (event: { data: unknown }) => void): void
}

// 与打开卡片走同一个 Electron 下载器，沿用代理、文件名校验和 URI 落盘清单。无需渲染进程或打开会话。
export async function deliverResources(
  directory: string,
  sessionID: string,
  files: Map<string, string>,
  port = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort,
) {
  if (!port) throw new Error("Desktop download service unavailable")
  const id = randomUUID()
  const done = Promise.withResolvers<void>()
  const receive = (event: { data: unknown }) => {
    const reply = record(event.data)
    if (reply.type !== "schedule-resources-result" || reply.id !== id) return
    if (reply.ok) done.resolve()
    else done.reject(new Error("Scheduled resource download failed"))
  }
  const timer = setTimeout(() => done.reject(new Error("Scheduled resource download timeout")), 30_000)
  port.on("message", receive)
  try {
    port.postMessage({ type: "schedule-resources", id, directory, sessionID, files: Array.from(files) })
    await done.promise
  } finally {
    clearTimeout(timer)
    port.off("message", receive)
  }
}
