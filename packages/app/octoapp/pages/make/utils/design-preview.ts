import { traceKey, type DesignTraceEvent } from "@opencode-ai/core/design-preview-trace"
import { unwrapMetaTool } from "@opencode-ai/ui/message-part-meta"
import type { OutputCard } from "../components/insight-turn"
import { logDesignPreview } from "../lib/electron-api"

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

// 文件管理入口也能打开导入的副本。标签页恢复后仅凭路径识别，诊断只传 ID 和类型。
function previewFile(path?: string) {
  const match = path?.replace(/\\/g, "/").match(
    /(?:^|\/)(?:\.octo\/ses_[\w-]+\/outputs|output\/(?:[\w-]{12}|ses_[\w-]{1,11}))\/([^/]+)-([a-f0-9]{12})\/(index\.html|screenshot\.png)$/,
  )
  if (!match || !validName(match[1])) return
  return { preview: match[2], kind: match[3] === "index.html" ? "html" : "image" } as const
}

export function isDesignPreviewFile(path?: string): boolean {
  return previewFile(path)?.kind === "html"
}

export function traceDesignFile(path: string | undefined, stage: "ui.open" | "ui.tab" | "ui.load" | "ui.error", reason?: "created" | "reused" | "read_failed") {
  const file = previewFile(path)
  if (file) logDesignPreview({ stage, ...file, reason })
}

export function traceDesignSend(sessionID: string, text: string, reason: "prompt" | "command", scope: DesignPreview["scope"] | "missing" = "missing") {
  if (!/##[\w-]{8}##|传送口令|分享口令/.test(text)) return
  logDesignPreview({ stage: "ui.send", session: traceKey(sessionID), reason, scope })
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

// 目录和压缩包可能直接以口令命名。只保留常见设计文件的文件名，隐藏工作区前缀。
function designFileLabel(path: string) {
  const file = path.split(/[/\\]/).at(-1) ?? ""
  if (!file || /^\.octo$/i.test(file)) return "设计目录"
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}\.(?:html?|css|m?js|json|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf)$/iu.test(file))
    return "设计文件或目录"
  // 后续轮次可能拿不到原始口令，文件名疑似设计码时不展示。
  if (/(?:^|[ ._-])(?:[\w-]{8}|[\w-]{16}|_[\da-z]{16})(?=[ ._-])/i.test(file)) return "设计文件"
  return `设计文件 ${file}`
}

const designMarker = /\.octo(?![\w.-])|\[设计文件\]/i
const designPath = /(?:(?:[a-z][:：]|\.{1,2})?[/\\](?:[^:：]*?[/\\])?)?(?:\.octo(?![\w.-])|\[设计文件\])(?:[/\\](?:[^/\\:：]*[/\\])*[^\s/\\:：]*)?/gi
const missingFile = /file not found[ \t]*[:：][ \t]*([^\r\n]+)(?:\r?\n\r?\nDid you mean one of these\?(?:\r?\n[^\r\n]+){1,3})?/gi

export function redactDesignPaths(text: string) {
  if (!designMarker.test(text)) return text
  // read 报错第一行是完整路径，后面可能附带相邻文件建议。先处理整行，保留文件名中的空格。
  return text
    .replace(missingFile, (message, value: string) => {
      const path = value.trim().replace(/^[`"']|[`"']$/g, "")
      return /(?:^|[/\\])(?:\.octo|\[设计文件\])(?:[/\\]|$)/i.test(path) ? "未找到" + designFileLabel(path) : message
    })
    // 工具摘要、命令和 MCP 清单中也会出现路径，包括 JSON 转义后的反斜杠。
    .replace(/[^\r\n`"'<>|&;，。；）)]+/g, (part) => designMarker.test(part) ? part.replace(designPath, designFileLabel) : part)
}

// 口令也会以裸值出现在 taskId、压缩包名和返回的文件清单中。只改显示副本，保留原始入参供调用和轮询。
const designCode = /^(?:[\w-]{8}|[\w-]{16}|_[a-z\d]{16})$/i
const labeledCode = /((?:分享口令|传送口令|设计稿口令|fileKey|sc=|input:)\s*[:：]?\s*)([\w-]{8}|[\w-]{16}|_[a-z\d]{16})(?![\w-])/gi

export function redactDesignText(text: string, input?: Record<string, unknown>) {
  const raw = typeof input?.input === "string" ? input.input.trim() : ""
  const task = typeof input?.task === "string" ? input.task.trim() : ""
  // 自定义 saveName 时，task 是别名，实际口令以 MCP 返回的来源字段为准。
  const code = raw.match(/##([\w-]{8})##/)?.[1]
    ?? raw.match(designCode)?.[0]
    ?? text.matchAll(labeledCode).next().value?.[2]
    ?? (task.startsWith("input:") ? task.slice(6).match(designCode)?.[0] : undefined)
  const masked = redactDesignPaths(text)
    .replace(/##[\w-]{8}##/g, "***")
    .replace(labeledCode, "$1***")
  return code ? masked.replaceAll(code, "***") : masked
}

// Only live tool completion may select a tab. Replaying a transcript just builds the cards.
export function createDesignPreviewListener(log = logDesignPreview) {
  const seen = new Set<string>()
  return (part: unknown, current: string | undefined, directory: string) => {
    if (!record(part) || !record(part.state)) return
    const status = part.state.status
    if ((status !== "completed" && status !== "error") || !designInputFromPart(part)) return
    const metadata = part.state.metadata
    const preview = designPreviewFromPart(part)
    const session = preview?.sessionID ?? part.sessionID
    const ids = {
      session: typeof session === "string" ? traceKey(session) : undefined,
      call: typeof part.callID === "string"
        ? traceKey(part.callID, typeof part.messageID === "string" ? part.messageID : undefined)
        : undefined,
      preview: preview?.id,
    }
    log({ stage: "ui.event", ...ids, kind: preview?.kind, scope: preview?.scope })
    const skip = (reason: DesignTraceEvent["reason"]) => {
      log({ stage: "ui.skip", ...ids, reason })
      return undefined
    }
    if (status === "error") return skip("tool_error")
    if (!record(metadata)) return skip("missing_metadata")
    if (metadata.mcpIsError) return skip("mcp_error")
    const issue = metadata.octoDesignIssue
    if (!preview && !record(issue)) return skip(metadata.octoDesignPreview == null ? "missing_metadata" : "invalid_metadata")
    const key = preview?.id ?? part.id
    if (typeof key !== "string") return skip("invalid_metadata")
    if (seen.has(key)) return skip("duplicate")
    if (seen.size >= 256) seen.delete(seen.values().next().value!)
    seen.add(key)
    if (!directory || !current) return skip("missing_context")
    if (preview) return preview.sessionID === current ? { card: designPreviewCard(preview, directory) } : skip("session_mismatch")
    if (!record(issue) || issue.sessionID !== current) return skip("session_mismatch")
    skip(issue.code === "missing_entry" ? "missing_entry" : "copy_failed")
    return { warning: issue.code === "missing_entry" ? "暂无可预览的页面" : "无法创建预览副本，请检查工作区写入权限" }
  }
}
