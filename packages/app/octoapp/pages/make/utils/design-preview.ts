import { unwrapMetaTool } from "@opencode-ai/ui/message-part-meta"
import type { OutputCard } from "../components/insight-turn"

export const DESIGN_DATA_TOOL = "octo-d2c_get_design_data"

export type DesignPreview = {
  id: string
  sessionID: string
  name: string
  path: string
  scope: "session" | "project"
  kind: "html" | "image"
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function validName(name: unknown): name is string {
  return typeof name === "string" && !!name && name.trim() === name && Array.from(name).length <= 48
    && !/^\.|\.$|[\\/:*?"<>|#%\p{Cc}]/u.test(name)
}

// 文件管理入口也能打开导入的 HTML；标签页恢复后仅凭文件路径即可识别。
export function isDesignPreviewFile(path?: string): boolean {
  const match = path?.replace(/\\/g, "/").match(
    /(?:^|\/)(?:\.octo\/ses_[\w-]+\/outputs|output\/(?:[\w-]{12}|ses_[\w-]{1,11}))\/([^/]+)-[a-f0-9]{12}\/index\.html$/,
  )
  return validName(match?.[1])
}

export function designInputFromPart(part: unknown): Record<string, unknown> | undefined {
  if (!record(part) || part.type !== "tool" || typeof part.tool !== "string") return undefined
  if (!record(part.state)) return undefined
  const inner = unwrapMetaTool(part.tool, part.state.input)
  if ((inner?.tool ?? part.tool) !== DESIGN_DATA_TOOL) return undefined
  const input = inner?.input ?? part.state.input
  return record(input) ? input : {}
}

// 只接受后端落盘成功的副本描述。工具返回的路径、模型输出和未结束的轮询都不能作为预览入口。
export function designPreviewFromPart(part: unknown): DesignPreview | undefined {
  if (!record(part) || !designInputFromPart(part)) return undefined
  const state = part.state
  if (!record(state) || state.status !== "completed" || !record(state.metadata) || state.metadata.mcpIsError) return undefined
  const preview = state.metadata.octoDesignPreview
  if (!record(preview)) return undefined
  const { id, sessionID, name, path, scope, kind } = preview
  if (typeof id !== "string" || !/^[0-9a-f]{12}$/.test(id)) return undefined
  if (typeof sessionID !== "string" || !/^ses_[\w-]+$/.test(sessionID)) return undefined
  if (!validName(name)) return undefined
  if ((scope !== "session" && scope !== "project") || (kind !== "html" && kind !== "image")) return undefined
  const prefix = sessionID.length >= 16 ? sessionID.slice(4, 16) : sessionID
  const folder = scope === "project" ? `output/${prefix}/` : ""
  const file = kind === "html" ? "index.html" : "screenshot.png"
  if (typeof path !== "string" || path !== `${folder}${name}-${id}/${file}`) return undefined
  return { id, sessionID, name, path, scope, kind }
}

export function designPreviewPath(preview: DesignPreview, directory: string) {
  const root = directory.replace(/\\/g, "/").replace(/\/+$/, "")
  const base = preview.scope === "session" ? `${root}/.octo/${preview.sessionID}/outputs` : root
  return `${base}/${preview.path}`
}

export function designPreviewCard(preview: DesignPreview, directory: string, createdAt = new Date()): OutputCard {
  const filePath = designPreviewPath(preview, directory)
  return {
    id: `design-preview-${preview.id}`,
    title: preview.name,
    type: "link",
    artifactKind: "octoDesignPreview",
    content: filePath,
    filePath,
    sessionId: preview.sessionID,
    createdAt,
  }
}

/** 以已保存的工具 part 重建该轮卡片。工具可以由子会话调用，文件始终归主会话。 */
export function designPreviewCards(parts: readonly unknown[], root: string, directory: string) {
  const cards = new Map<string, OutputCard>()
  for (const part of parts) {
    const preview = designPreviewFromPart(part)
    if (!preview || preview.sessionID !== root || cards.has(preview.id)) continue
    const time = record(part) && record(part.state) && record(part.state.time) ? part.state.time.end : undefined
    cards.set(preview.id, designPreviewCard(preview, directory, typeof time === "number" ? new Date(time) : undefined))
  }
  return [...cards.values()]
}

export function isDesignSourceLink(link: string) {
  const path = link.trim()
  if (/[<>\r\n]/.test(path)) return false
  return /(?:^|[/\\])\.octo[/\\](?!ses_[\w-]+[/\\]outputs[/\\])[\w-]{8}(?:[/\\]|$)/i.test(path)
}

// 口令也会以裸值出现在 taskId、压缩包名和返回的文件清单中。只改显示副本，保留原始入参供调用和轮询。
export function redactDesignText(text: string, input?: Record<string, unknown>) {
  const raw = typeof input?.input === "string" ? input.input.trim() : ""
  const task = typeof input?.task === "string" ? input.task.trim() : ""
  // 自定义 saveName 时，task 是别名，实际口令以 MCP 返回的来源字段为准。
  const code = raw.match(/##([\w-]{8})##/)?.[1]
    ?? raw.match(/^[\w-]{8}$/)?.[0]
    ?? text.match(/分享口令\s*[:：]?\s*([\w-]{8})(?![\w-])/)?.[1]
    ?? task.match(/^input:([\w-]{8})$/)?.[1]
  const masked = text
    .replace(/##[\w-]{8}##/g, "***")
    .replace(/((?:分享口令|设计稿口令|input:)\s*[:：]?\s*)[\w-]{8}(?![\w-])/gi, "$1***")
    .replace(/\.octo\b(?:[/\\]+[^\s`"'<>|，。；）)\]]*)?/gi, "[设计文件]")
  return code ? masked.replaceAll(code, "***") : masked
}

// Only live tool completion may select a tab. Replaying a transcript just builds the cards.
export function createDesignPreviewListener() {
  const seen = new Set<string>()
  return (part: unknown, current: string | undefined, directory: string) => {
    if (!record(part) || !record(part.state) || part.state.status !== "completed") return undefined
    const metadata = part.state.metadata
    if (!record(metadata) || metadata.mcpIsError) return undefined
    const preview = designPreviewFromPart(part)
    const issue = metadata.octoDesignIssue
    if (!preview && (!record(issue) || !designInputFromPart(part))) return undefined
    const key = preview?.id ?? part.id
    if (typeof key !== "string" || seen.has(key)) return undefined
    if (seen.size >= 256) seen.delete(seen.values().next().value!)
    seen.add(key)
    if (!directory || !current) return undefined
    if (preview) return preview.sessionID === current ? { card: designPreviewCard(preview, directory) } : undefined
    if (!record(issue) || issue.sessionID !== current) return undefined
    return { warning: issue.code === "missing_entry" ? "暂无可预览的页面" : "无法创建预览副本，请检查工作区写入权限" }
  }
}
