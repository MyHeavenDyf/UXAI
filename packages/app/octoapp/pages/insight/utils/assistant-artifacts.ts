import { getDesktopApi } from "../lib/electron-api"
import { isAssistantArtifact, isSessionOutput } from "./assistant-archive"
import { defaultFilename } from "./local-file"
import { materializedLocalPath, materializeUriCardToOutputs } from "./local-resource"
import { extOf } from "./output-type"
import { findResourceLinks, linkToOutputType, type ResourceLink } from "./resource-link"
import { readTaskInfo } from "./task-detect"
import { findWriteCards } from "./write-output"

// 仅消费本轮 assistant parts。目录中还可能有历史交付件、上传附件和用户自行保存的文件。
export async function resolveAssistantArtifacts(input: {
  directory: string
  sessionID: string
  messageID: string
  parts: readonly unknown[]
  active: () => boolean
}): Promise<string[]> {
  if (!input.active() || !input.directory || !input.sessionID) return []
  const tasks = new Map<string, ResourceLink[]>()
  const direct: unknown[] = []
  for (const part of input.parts) {
    if (!part || typeof part !== "object" || !("type" in part)) continue
    if (part.type === "resource_link" || part.type === "text") direct.push(part)
    if (part.type !== "tool" || !("state" in part) || (part.state as { status?: string } | null)?.status !== "completed") continue
    const task = readTaskInfo(part)
    if (!task) {
      direct.push(part)
      continue
    }
    // 工具返回 completed 不代表异步研究任务完成。readTaskInfo 已过滤处理中和终止指令的结果。
    if (task.resourceLinks.length && !tasks.has(task.taskId)) tasks.set(task.taskId, task.resourceLinks)
  }
  const links = new Map<string, { id: string; link: ResourceLink }>()
  function collect(prefix: string, resources: ResourceLink[]) {
    resources.forEach((link, index) => {
      if (!links.has(link.uri)) links.set(link.uri, { id: `${prefix}-${index}`, link })
    })
  }
  tasks.forEach((resources, taskID) => collect(`task-${taskID}`, resources))
  collect(`assistant-${input.messageID}`, findResourceLinks(direct))

  const allowed = (path: string) => isSessionOutput(input.directory, input.sessionID, path) && isAssistantArtifact(path)
  const remote = await Promise.all([...links.values()].map(async ({ id, link }) => {
    if (!input.active() || !/^https?:\/\//i.test(link.uri)) return
    const card = { id, type: linkToOutputType(link), source: "uri" as const, uri: link.uri, fileName: link.name }
    const name = defaultFilename(card)
    // 无扩展名的 Markdown 和预览卡共用补 .md 的规则。落盘后再按真实路径校验。
    if (!isAssistantArtifact(name) && !(card.type === "markdown" && !extOf(name))) return
    const cached = materializedLocalPath(id)
    if (cached && allowed(cached)) return cached
    const result = await materializeUriCardToOutputs(card, input.directory, input.sessionID)
    if (result.ok) return result.path
  }))
  if (!input.active()) return []
  const paths = new Map<string, string>()
  const local = findWriteCards([...input.parts]).map((card) => card.filePath)
  for (const path of [...local, ...remote]) {
    if (!path || !allowed(path)) continue
    const normalized = path.replace(/\\/g, "/")
    const key = /^(?:[a-z]:\/|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized
    if (!paths.has(key)) paths.set(key, path)
  }
  const api = getDesktopApi()
  const files = await Promise.all([...paths.values()].map(async path =>
    await api?.fileExists?.(path).catch(() => false) ? path : undefined,
  ))
  return input.active() ? files.filter((path) => path !== undefined) : []
}
