import { unwrapMetaTool } from "@opencode-ai/ui/message-part-meta"
import type { OutputCard } from "../components/insight-turn"

export const DESIGN_DATA_TOOL = "octo-d2c_get_design_data"

export type DesignPreview = {
  id: string
  sessionID: string
  name: string
  path: string
  scope: "session" | "project"
  kind: "html"
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function validName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    !!name &&
    name.trim() === name &&
    Array.from(name).length <= 48 &&
    !/^\.|\.$|[\\/:*?"<>|#%\p{Cc}]/u.test(name)
  )
}

const copyNumber = / \((?:[2-9]|[1-9]\d+)\)$/

// 用户可以重命名副本目录。这里仅筛选输出目录的入口，是否为设计稿由服务校验导入标记。
export function isDesignPreviewFile(path?: string): boolean {
  return !!path && /^(?:(?:[a-zA-Z]:)?\/(?:.*\/)?)?(?:output|\.octo\/ses_[\w-]+\/outputs)\/(?!\.)[^/]+\/index\.html$/.test(
    path.replace(/\\/g, "/"),
  )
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
  return parseDesignPreview(state.metadata.octoDesignPreview)
}

// 命令按顺序逐条发送。目录提示只注入一次，尚未发送的命令只放在元数据中。
export function designCommandPart(prefix: string, scope: DesignPreview["scope"], names: readonly string[], index: number) {
  return {
    type: "text" as const,
    text: index === 0 ? prefix : "",
    synthetic: true,
    ignored: index > 0,
    metadata: {
      octoDesignScope: scope,
      ...(index + 1 < names.length ? { octoRemainingSkills: names.slice(index + 1) } : {}),
    },
  }
}

function pendingPreview(parts?: readonly unknown[]) {
  for (const part of parts ?? []) {
    if (!record(part) || part.type !== "text" || !record(part.metadata)) continue
    const octo = part.metadata.octo
    if (!record(octo) || !record(octo.designPending)) continue
    const preview = parseDesignPreview(octo.designPending.preview)
    if (preview) return { ...preview, sources: octo.designPending.sources }
  }
}

export function hasPendingDesign(parts?: readonly unknown[]) {
  return !!pendingPreview(parts)
}

function parseDesignPreview(preview: unknown): DesignPreview | undefined {
  if (!record(preview)) return undefined
  const { id, sessionID, name, path, scope, kind } = preview
  if (typeof id !== "string" || !/^[0-9a-f]{12}$/.test(id)) return undefined
  if (typeof sessionID !== "string" || !/^ses_[\w-]+$/.test(sessionID)) return undefined
  if (!validName(name)) return undefined
  if ((scope !== "session" && scope !== "project") || kind !== "html") return undefined
  if (typeof path !== "string") return undefined
  const pattern = scope === "project" ? /^output\/D2C_([^/]+)\/index\.html$/ : /^D2C_([^/]+)\/index\.html$/
  const page = path.match(pattern)?.[1]
  if (!page || (page !== name && page.replace(copyNumber, "") !== name)) return undefined
  return { id, sessionID, name, path, scope, kind }
}

function designPreviewCard(preview: DesignPreview, directory: string): OutputCard {
  const root = directory.replace(/\\/g, "/").replace(/\/+$/, "")
  const folder = preview.scope === "session" ? `${root}/.octo/${preview.sessionID}/outputs` : root
  const filePath = `${folder}/${preview.path}`
  return {
    id: `design-preview-${preview.id}`,
    title: preview.name,
    type: "link",
    content: filePath,
    filePath,
    sessionId: preview.sessionID,
    createdAt: new Date(),
  }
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
const designPath = /(?:(?:[a-z][:：]|\.{1,2})?[/\\](?:[^:：]*?[/\\])?)?(?:\.octo(?![\w.-])|\[设计文件\])(?:[/\\](?:[^/\\:：]*[/\\])*(?:[^/\\:：]*\.\w+|[^\s/\\:：]*))?/gi
const missingFile = /file not found[ \t]*[:：][ \t]*([^\r\n]+)(?:\r?\n\r?\nDid you mean one of these\?(?:\r?\n[^\r\n]+){1,3})?/gi

// 仅在已确认的设计轮次中调用。普通会话的输出、附件也在 .octo 中。
function designPathLabel(path: string) {
  const relative = path.replace(/\\+/g, "/").split(/\.octo\//i).at(-1) ?? ""
  if (/^ses_[\w-]+\//.test(relative) && !/^ses_[\w-]+\/outputs\/D2C_/i.test(relative)) return path
  return designFileLabel(path)
}

export function redactDesignPaths(text: string) {
  if (!designMarker.test(text)) return text
  // read 报错第一行是完整路径，后面可能附带相邻文件建议。先处理整行，保留文件名中的空格。
  return text
    .replace(missingFile, (message, value: string) => {
      const path = value.trim().replace(/^[`"']|[`"']$/g, "")
      if (!/(?:^|[/\\])(?:\.octo|\[设计文件\])(?:[/\\]|$)/i.test(path)) return message
      const label = designPathLabel(path)
      return label === path ? message : "未找到" + label
    })
    // 工具摘要、命令和 MCP 清单中也会出现路径，包括 JSON 转义后的反斜杠。
    .replace(/[^\r\n`"'<>|&;，。；）)]+/g, (part) => (designMarker.test(part) ? part.replace(designPath, designPathLabel) : part))
}

// 口令也会以裸值出现在 taskId、压缩包名和返回的文件清单中。只改显示副本，保留原始入参供调用和轮询。
const designCode = /^(?:[\w-]{8}|[\w-]{16}|_[a-z\d]{16})$/i
const designUrl = /^https?:\/\/[^\s|]+[?&#]uniqueId=[^&#\s|]+[^\s|]*$/i
const labeledCode = /((?:分享口令|传送口令|设计稿口令|设计稿\s*ID|fileKey|sc=)\s*(?:是|为)?\s*[:：]?\s*)([\w-]{8}|[\w-]{16}|_[a-z\d]{16})(?![\w-])/gi

export function redactDesignText(text: string, input?: Record<string, unknown>) {
  const raw = typeof input?.input === "string" ? input.input.trim() : ""
  if (designUrl.test(raw)) {
    text = text.replaceAll(raw, "***")
    if (raw.length > 50) text = text.replaceAll(raw.slice(0, 50) + "...", "***")
  }
  const task = typeof input?.task === "string" ? input.task.trim() : ""
  // 自定义 saveName 时，task 是别名，实际口令以 MCP 返回的来源字段为准。
  const code =
    raw.match(/##([\w-]{8})##/)?.[1] ??
    raw.match(designCode)?.[0] ??
    text.match(/##([\w-]{8})##/)?.[1] ??
    text.matchAll(labeledCode).next().value?.[2] ??
    (task.startsWith("input:") ? task.slice(6).match(designCode)?.[0] : undefined)
  const masked = redactDesignPaths(text)
    .replace(/##[\w-]{8}##/g, "***")
    .replace(labeledCode, "$1***")
  return code ? masked.replace(new RegExp(code, "gi"), "***") : masked
}

function messageCodes(userText: string, includeBare: boolean, sources?: unknown) {
  if (Array.isArray(sources)) {
    const codes = sources.flatMap((item) => {
      if (!record(item) || typeof item.offset !== "number" || typeof item.length !== "number") return []
      const code = userText.trim().slice(-item.offset).slice(0, item.length)
      return designCode.test(code) || designUrl.test(code) ? [code] : []
    })
    if (codes.length) return codes
  }
  const wrapped = Array.from(userText.matchAll(/##([\w-]{8})##/g), (m) => m[1])
  const labeled = Array.from(userText.matchAll(labeledCode), (m) => m[2])
  if (wrapped.length || labeled.length || !includeBare) return [...wrapped, ...labeled]
  return userText.split(/[^\w-]+/).filter((word) => designCode.test(word) && /[A-Z\d_-]/.test(word))
}

function hideCodes(codes: string[], text: string) {
  return codes.reduce((value, code) =>
    value.replaceAll(designUrl.test(code) ? code : new RegExp("##" + code + "##|" + code, "gi"), "***"), text)
}

export function designTurnRedactor(userText: string, parts: readonly unknown[], activeUserParts: readonly unknown[] = []) {
  const inputs = parts.map(designInputFromPart).filter((input) => input !== undefined)
  const pending = pendingPreview(parts)
  // 只在等待工具调用时临时隐藏明确口令。结束后由实际调用或交付记录决定，保留普通文档示例。
  if (!inputs.length && !pending) {
    if (!activeUserParts.some((p) => record(p) && record(p.metadata) && p.metadata.octoDesignScope)) return
    if (!/^\s*##[\w-]{8}##\s*$|传送口令|分享口令|设计稿口令|设计稿\s*ID/i.test(userText)) return
    const codes = messageCodes(userText, false)
    return codes.length ? (text: string) => hideCodes(codes, text) : undefined
  }
  const codes = messageCodes(userText, !inputs.some((input) => input.input), pending?.sources)
  const sources = [...inputs, ...codes.map((input) => ({ input }))]
  return (text: string) => sources.length
    ? sources.reduce((value, input) => redactDesignText(value, input), text)
    : redactDesignText(text)
}

// 续编只沿用已交付副本及其来源，不从新消息猜测口令。
export function designCopyRedactor(parts: readonly unknown[] | undefined, sessionID: string, directory: string, source = "") {
  const preview = pendingPreview(parts)
  if (!preview || preview.sessionID !== sessionID || !directory) return
  const folder = preview.path.slice(0, preview.path.lastIndexOf("/"))
  const relative = preview.scope === "session" ? `.octo/${sessionID}/outputs/${folder}` : folder
  const pattern = (path: string) => path.split(/[/\\]/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(String.raw`[/\\]+`)
  const root = pattern(directory.replace(/[/\\]+$/, ""))
  const prefix = new RegExp(String.raw`(?<![\w./\\-])(?:(?:${root}|\.)[/\\]+)?${pattern(relative)}(?=[/\\]|$)`, "g")
  const codes = messageCodes(source, true, preview.sources)
  return (text: string) => hideCodes(codes, text.replace(prefix, () => folder))
}

export function designToolRedactor(calls: readonly { name: string; input?: Record<string, unknown> }[]) {
  const designs = calls.filter((call) => call.name === DESIGN_DATA_TOOL)
  return (text: string) => designs.reduce((value, call) => redactDesignText(value, call.input), text)
}

// 实时工具事件和本次请求的最终回复共用去重记录，不扫描历史消息。
export function createDesignPreviewListener() {
  const seen = new Set<string>()
  return (part: unknown, current: string | undefined, directory: string, submitted?: string) => {
    const preview = submitted && Array.isArray(part) ? pendingPreview(part) : designPreviewFromPart(part)
    if (!preview || (submitted && submitted !== preview.sessionID) || seen.has(preview.id)) return undefined
    if (seen.size >= 256) seen.delete(seen.values().next().value!)
    seen.add(preview.id)
    if (!directory || preview.sessionID !== current) return undefined
    return designPreviewCard(preview, directory)
  }
}
