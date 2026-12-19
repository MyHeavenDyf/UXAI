import type { Attachment } from "../components/attachment-bar"
import { kindFromMime, mimeFromFilename } from "../components/attachment-bar"
import { parseUploadedFiles } from "../../insight/lib/upload"
import { isElectronDesktop, pathToLocalUrl } from "./artifact-file-api"
import { parseAllArtifactsFromText } from "./artifact-cards"
import { computeArtifactFilePath, SAVEABLE_ARTIFACT_TYPES } from "./artifact-auto-save"
import { lookupDisplayName, type SkillConfig } from "../components/skill-config-types"
// 直取纯模块而非 @opencode-ai/ui/message-part 的 re-export:后者会连带评估
// message-part.tsx 的组件依赖链(kobalte/solid client-only API),bun test 环境直接
// 抛错,本模块的单测无法导入。
import { unwrapMetaTool } from "@opencode-ai/ui/message-part-meta"
import type { WorkspaceKind } from "@/context/server"

export type RevertDraftPart = {
  type: string
  text?: string
  synthetic?: boolean
  metadata?: { displayText?: string; command?: string }
  mime?: string
  filename?: string
  url?: string
  tool?: string
  name?: string
  state?: { status?: string; name?: string; input?: Record<string, unknown>; metadata?: { exists?: boolean } }
}

export type RevertSkill = { name: string; label: string }

export type RevertDraft = {
  docJSON: any
  attachments: Attachment[]
}

type RevertMention = {
  id: string
  name: string
  type: "skill" | "file" | "folder"
  label: string
  path: string
}

let restoreSeq = 0
const nextAttachmentId = () => `revert-${Date.now()}-${restoreSeq++}`

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function includesSkillInvocation(processed: string, name: string): boolean {
  return new RegExp(`(?:^|\\s)\\/${escapeRegExp(name)}(?:\\s|$)`).test(processed)
}

type ToolPathCacheEntry = {
  status?: string
  tool?: string
  name?: string
  stateName?: string
  inputSignature: string
  path: string | null
}

const toolPathCache = new WeakMap<object, ToolPathCacheEntry>()

function writeEditInputSignature(input: unknown): string {
  if (!input || typeof input !== "object") return ""
  const record = input as Record<string, unknown>
  const toolName = typeof record.tool_name === "string" ? record.tool_name : ""
  const params =
    record.params && typeof record.params === "object"
      ? (record.params as Record<string, unknown>)
      : record
  const filePath = params.path ?? params.filepath ?? params.filePath
  return JSON.stringify([toolName, typeof filePath === "string" ? filePath : null])
}

function writeEditPath(part: RevertDraftPart): string | null {
  const state = part.state
  const signature = writeEditInputSignature(state?.input)
  const cached = toolPathCache.get(part as object)
  if (
    cached &&
    cached.status === state?.status &&
    cached.tool === part.tool &&
    cached.name === part.name &&
    cached.stateName === state?.name &&
    cached.inputSignature === signature
  ) {
    return cached.path
  }
  let path: string | null = null
  if (part.type === "tool" && state?.status === "completed") {
    // execute_tool(渐进式披露)包裹的 write/edit 按内层工具名与入参识别
    const unwrapped = part.tool ? unwrapMetaTool(part.tool, state.input) : undefined
    const toolName = (unwrapped?.tool ?? part.tool ?? part.name ?? state.name ?? "").toLowerCase()
    if (toolName.includes("write") || toolName.includes("edit")) {
      const input = unwrapped?.input ?? state.input
      const raw = (input?.path ?? input?.filepath ?? input?.filePath ?? "") as string
      path = raw || null
    }
  }
  toolPathCache.set(part as object, {
    status: state?.status,
    tool: part.tool,
    name: part.name,
    stateName: state?.name,
    inputSignature: signature,
    path,
  })
  return path
}

/** 从消息 parts 收集 write/edit 工具成功写入的文件路径（与 insight-turn producedFiles 同口径） */
export function collectWriteEditFiles(parts: RevertDraftPart[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    const filePath = writeEditPath(part)
    if (!filePath || seen.has(filePath)) continue
    seen.add(filePath)
    result.push(filePath)
  }
  return result
}

type ArtifactFilesCacheEntry = {
  type?: string
  text?: string
  sessionId: string
  projectDir?: string
  kind?: WorkspaceKind
  files: string[]
}
const artifactFilesCache = new WeakMap<object, ArtifactFilesCacheEntry>()

function artifactFilesForPart(
  part: RevertDraftPart,
  opts: { sessionId: string; projectDir?: string; kind?: WorkspaceKind },
): string[] {
  const cached = artifactFilesCache.get(part as object)
  if (
    cached &&
    cached.type === part.type &&
    cached.text === part.text &&
    cached.sessionId === opts.sessionId &&
    cached.projectDir === opts.projectDir &&
    cached.kind === opts.kind
  ) {
    return cached.files
  }
  const files: string[] = []
  if (part.type === "text" && part.text && part.text.includes("<artifact") && opts.projectDir) {
    for (const card of parseAllArtifactsFromText(part.text)) {
      if (!SAVEABLE_ARTIFACT_TYPES.includes(card.type)) continue
      const filePath = computeArtifactFilePath(card.title, card.type, opts.sessionId, opts.projectDir, opts.kind)
      if (!files.includes(filePath)) files.push(filePath)
    }
  }
  artifactFilesCache.set(part as object, {
    type: part.type,
    text: part.text,
    sessionId: opts.sessionId,
    projectDir: opts.projectDir,
    kind: opts.kind,
    files,
  })
  return files
}

/** 收集回退需要清理的文件：write/edit 工具路径 + <artifact> 标签落盘产物（路径推导与 autoSaveArtifact 一致——
 *  normal: {projectDir}/.octo/{sessionId}/outputs/，code（项目模式）: {projectDir}/ 项目根，所有 session 共享）。
 *  Make 主流产出走 artifact 标签而非 write 工具，只认工具会漏掉大部分页面。 */
export function collectRevertedFiles(
  parts: RevertDraftPart[],
  opts: { sessionId: string; projectDir?: string; kind?: WorkspaceKind },
): string[] {
  const result = collectWriteEditFiles(parts)
  if (!opts.projectDir) return result
  const seen = new Set(result)
  for (const part of parts) {
    for (const filePath of artifactFilesForPart(part, opts)) {
      if (seen.has(filePath)) continue
      seen.add(filePath)
      result.push(filePath)
    }
  }
  return result
}

export type WriteEvidence = { msgId: string; existed: boolean | undefined }

/** write 工具在 part state.metadata.exists 记录写入时文件是否已存在（edit 必然是已存在）。
 *  按「路径 → 最早一次写」聚合（多消息按时间正序调用，或靠 msgId 比较保最早项），
 *  键统一反斜杠转正斜杠，与回退 involved 集合同口径。exists===false 且最早写
 *  在回退点之后 → 文件是回退轮次新建的，回退时可直接删除。 */
export function recordWriteEvidence(parts: RevertDraftPart[], msgId: string, target: Map<string, WriteEvidence>): void {
  for (const part of parts) {
    if (part.type !== "tool") continue
    if (part.state?.status !== "completed") continue
    // execute_tool(渐进式披露)包裹的 write/edit:按内层工具名与入参识别
    // (metadata.exists 由内层 write 工具写同一 part,不受信封影响)
    const unwrapped = part.tool ? unwrapMetaTool(part.tool, part.state?.input) : undefined
    const toolName = (unwrapped?.tool ?? part.tool ?? part.name ?? part.state?.name ?? "").toLowerCase()
    if (!toolName.includes("write") && !toolName.includes("edit")) continue
    const input = unwrapped?.input ?? part.state?.input
    const raw = ((input?.filePath ?? input?.filepath ?? input?.path ?? "") as string).replace(/\\/g, "/")
    if (!raw) continue
    const prev = target.get(raw)
    if (prev && prev.msgId <= msgId) continue
    target.set(raw, {
      msgId,
      existed: toolName.includes("write") ? part.state?.metadata?.exists : true,
    })
  }
}

/** 恢复用户可见文本：优先 metadata.displayText（含 ​@name​ chip 标记），否则取第一个 text part 按 \n---\n 截断（与 insight-turn userText 同口径）。
 */
function extractVisibleText(parts: RevertDraftPart[]): { visible: string; processed: string; metadataCommand?: string } {
  const displayPart = parts.find((p) => p.type === "text" && p.metadata?.displayText)
  if (displayPart) {
    return {
      visible: displayPart.metadata!.displayText!,
      processed: displayPart.text ?? "",
      metadataCommand: displayPart.metadata?.command,
    }
  }
  const textPart = parts.find((p) => p.type === "text")
  const raw = textPart?.text ?? ""
  const sepIdx = raw.lastIndexOf("\n---\n")
  return {
    visible: (sepIdx !== -1 ? raw.slice(sepIdx + 5) : raw).trim(),
    processed: raw,
  }
}

function resolveMention(
  name: string,
  fileMatches: Array<{ path: string; type: "file" | "folder" }>,
  usedMatches: Set<number>,
  skills: RevertSkill[],
  processed: string,
  metadataCommand?: string,
): RevertMention | null {
  for (let i = 0; i < fileMatches.length; i++) {
    if (usedMatches.has(i)) continue
    const match = fileMatches[i]
    if (match.path === name || match.path.split(/[/\\]/).pop() === name) {
      usedMatches.add(i)
      return { id: match.path, name, type: match.type, label: name, path: match.path }
    }
  }
  
  if (metadataCommand && (name === metadataCommand || skills.some((s) => s.name === metadataCommand && s.label === name))) {
    return { id: metadataCommand, name: metadataCommand, type: "skill", label: name, path: "" }
  }
  if (includesSkillInvocation(processed, name)) {
    return { id: name, name, type: "skill", label: name, path: "" }
  }
  const skill = skills.find((s) => s.label === name && includesSkillInvocation(processed, s.name))
  if (skill) {
    return { id: skill.name, name: skill.name, type: "skill", label: name, path: "" }
  }
  return null
}

/** 把用户可见文本还原为 ProseMirror doc JSON：@token 尽量还原为 mention chip（attrs 由 processedText 顺序配对重建），配不上的保持纯文本 */
function buildDocJSON(visible: string, processed: string, skills: RevertSkill[], metadataCommand?: string): any {
  // 注意 alternation 必须文件夹在前：非贪婪 .+? + 「文件」会先命中「文件夹」的前两个字
  const fileMatches = [...processed.matchAll(/读取(.+?) 这个(文件夹|文件)/g)].map((m) => ({
    path: m[1],
    type: m[2] === "文件夹" ? ("folder" as const) : ("file" as const),
  }))
  const usedMatches = new Set<number>()

  const paragraphs = visible.split("\n").map((line) => {
    if (!line) return { type: "paragraph" }
    const content: Array<Record<string, unknown>> = []
    const pushText = (text: string) => {
      const last = content[content.length - 1]
      if (last?.type === "text") last.text += text
      else content.push({ type: "text", text })
    }
    for (const seg of line.split(/(@[^​@]+)/g)) {
      if (!seg) continue
      if (seg.startsWith("@") && seg.length > 1) {
        const mention = resolveMention(seg.slice(1), fileMatches, usedMatches, skills, processed, metadataCommand)
        if (mention) {
          content.push({ type: "mention", attrs: mention })
          continue
        }
      }
      const text = seg.replace(/​/g, "")
      if (text) pushText(text)
    }
    return content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" }
  })
  return { type: "doc", content: paragraphs }
}

/** 图片 file part 服务端落库后是 data: URL，原始本地路径存在其前面那段 "Called the Read tool ... {"filePath":"..."}" synthetic part 里 */
function filePathFromReadHint(parts: RevertDraftPart[], index: number): string | undefined {
  for (let j = index - 1; j >= 0 && index - j <= 3; j--) {
    const prev = parts[j]
    if (prev?.type === "file") return undefined
    if (prev?.type !== "text" || !prev.synthetic) continue
    const match = /"filePath":"((?:[^"\\]|\\.)*)"/.exec(prev.text ?? "")
    if (match) return match[1]
  }
  return undefined
}

function imagePreviewUrl(path: string): { previewUrl?: string } {
  // local:// 协议仅 Electron 可用（与 insight-turn userAttachments 的 desktop 守卫一致）
  return isElectronDesktop() ? { previewUrl: pathToLocalUrl(path) } : {}
}

function buildAttachments(parts: RevertDraftPart[]): Attachment[] {
  const result: Attachment[] = []

  const manifest = parts.find((p) => p.type === "text" && p.synthetic && p.text?.startsWith("[附件]"))
  for (const file of manifest ? parseUploadedFiles(manifest.text!) : []) {
    const mime = mimeFromFilename(file.filename)
    result.push({
      id: nextAttachmentId(),
      filename: file.filename,
      mime,
      size: 0,
      status: "done",
      source: "local",
      path: file.path,
      kind: kindFromMime(mime),
      ...(mime.startsWith("image/") ? imagePreviewUrl(file.path) : {}),
    })
  }

  parts.forEach((part, index) => {
    if (part.type !== "file" || !part.filename) return
    const url = part.url ?? ""
    let path: string | undefined
    if (/^file:/i.test(url)) {
      path = decodeURIComponent(url.replace(/^file:\/\//i, ""))
    } else if (/^data:/i.test(url)) {
      path = filePathFromReadHint(parts, index)
    }
    if (!path) return
    const mime = part.mime || mimeFromFilename(part.filename)
    result.push({
      id: nextAttachmentId(),
      filename: part.filename,
      mime,
      size: 0,
      status: "done",
      source: "local",
      path,
      kind: kindFromMime(mime),
      ...(mime.startsWith("image/") ? imagePreviewUrl(path) : {}),
    })
  })

  return result
}


export function buildRevertDraft(parts: RevertDraftPart[], skills: RevertSkill[] = []): RevertDraft {
  const { visible, processed, metadataCommand } = extractVisibleText(parts)
  return {
    docJSON: buildDocJSON(visible, processed, skills, metadataCommand),
    attachments: buildAttachments(parts),
  }
}


export function revertSkillsFromConfig(config: SkillConfig | undefined): RevertSkill[] {
  return (config?.panel?.octo_make ?? [])
    .filter((skill) => skill.enable !== false)
    .map((skill) => ({
      name: skill.label,
      label: lookupDisplayName(config?.skill, skill.label) ?? skill.label,
    }))
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}


export function revertDocToClipboard(docJSON: any): { html: string; text: string } {
  const htmlParas: string[] = []
  const textLines: string[] = []
  for (const paragraph of docJSON?.content ?? []) {
    const htmlParts: string[] = []
    const textParts: string[] = []
    for (const node of paragraph.content ?? []) {
      if (node.type === "mention") {
        const attrs = node.attrs as RevertMention
        const label = attrs.label || attrs.name
        htmlParts.push(
          `<span class="pm-mention pm-mention--${attrs.type}" contenteditable="false" data-mention="true"` +
            ` data-id="${escapeHtml(attrs.id ?? "")}" data-name="${escapeHtml(attrs.name)}"` +
            ` data-type="${attrs.type}" data-label="${escapeHtml(attrs.label)}" data-path="${escapeHtml(attrs.path ?? "")}"` +
            ` title="@${escapeHtml(label)}">   @${escapeHtml(label)}   </span>`,
        )
        textParts.push(`@${label}`)
      } else {
        htmlParts.push(escapeHtml(node.text ?? ""))
        textParts.push(node.text ?? "")
      }
    }
    htmlParas.push(`<p>${htmlParts.join("")}</p>`)
    textLines.push(textParts.join(""))
  }
  return { html: htmlParas.join(""), text: textLines.join("\n") }
}

export async function writeRichClipboard(html: string, text: string): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
      }),
    ])
    return
  }
  await navigator.clipboard.writeText(text)
}
