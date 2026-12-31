import { createHash } from "node:crypto"
import { constants } from "node:fs"
import * as fs from "node:fs/promises"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"
import { designMarker } from "@opencode-ai/core/util/design-import"

export const DESIGN_TOOL = "octo-d2c_get_design_data"
export const isDesignAgent = (name: string) => name === "octo_make" || name === "octo_design"

export const SUMMARY_SYSTEM_PROMPT = [
  "本轮设计稿已通过 octo-mcp 下载并导入为 HTML 预览，当前任务到此结束，禁止再执行任何工具或修改操作。",
  "请用简短中文回复用户：",
  "1. 说明设计稿已导入，右侧可以查看原始页面。",
  "2. 对照本轮原始需求和工具执行记录，逐条列出尚未执行的修改或任务，提示用户确认预览后回复「继续」。已完成的操作不再列为待办，执行结果不明确时注明需要核对。",
  "3. 如果用户没有其他需求，只需告知设计稿已导入、预览已就绪即可，不要编造未提及的需求，也不要输出任何 .octo 内部路径或设计口令。",
].join("\n")

// 仅以下动作可由未修改的原样 HTML 预览直接满足（用于纯预览 0 额外请求直停与跳过未选资源库）。
const download = /^(?:获取|下载|拉取|导入)(?:一下|下)?(?:这个|这份)?设计(?:稿(?:数据)?|数据)/
const convert = /^(?:并且|并|然后|再)?(?:直接)?(?:按(?:照)?(?:原稿|设计稿|原图))?(?:原样)?(?:生成|转为|转成|转换为|转换成|还原为|还原成)(?:一个|一份)?html5?(?:页面|文件)?/i
const preview = /^(?:并且|并|然后|再|和)?(?:直接|仅需|只要)?(?:在?右侧)?(?:打开)?预览(?:一下)?(?:设计稿|原稿|页面|html5?(?:页面|文件)?)?(?:即可)?/i
const separators = /[\s，,。！!：:、;；]/g

export type DesignRequest = { input: string; pure: boolean }
export type DesignTransfer = { input: string; direct: boolean; bound: boolean }

export type OctoDesignPreview = {
  id: string
  sessionID: string
  name: string
  path: string
  scope: "session" | "project"
  kind: "html"
  incomplete?: boolean
}

export type DesignHandoff = {
  file: string
  childSessionID?: string
}

export type Context = {
  directory: string
  sessionID: string
  messageID: string
  scope: OctoDesignPreview["scope"]
  remainingSkills?: string[]
  commandText?: string
  requestedSources?: Set<string>
  pending: Map<string, string>
}

export type DesignTurn = {
  preview?: Context & { completed: Set<string> }
  transfer?: DesignTransfer
  delivered?: OctoDesignPreview
  sourceCodes?: Set<string>
  completedChildSessionID?: string
  handoff?: DesignHandoff | null
}

export type Request = Context & {
  input: Record<string, unknown>
  text: string
}

type PromptPartLike = {
  type: string
  text?: string
  filename?: string
  synthetic?: boolean
  ignored?: boolean
  metadata?: Record<string, unknown>
}

type MessageLike = {
  info: {
    id: string
    parentID?: string
    role: string
  }
  parts: readonly PromptPartLike[]
}

export class OctoDesignImportError extends Error {
  constructor(readonly code: "missing_entry" | "copy_failed") {
    super(code === "missing_entry" ? "未找到唯一可预览的设计页面" : "无法创建本次设计的预览副本")
    this.name = "OctoDesignImportError"
  }
}

const invalid = () => new OctoDesignImportError("copy_failed")
const missing = () => new OctoDesignImportError("missing_entry")
export const marker = designMarker
export const htmlEntry = "index.html"
export const isResource = (file: string) =>
  /\.(?:css|m?js|png|jpe?g|svg|webp|gif|avif|ico|bmp|ttf|woff2?|otf|eot|mp[34]|webm|ogg|wav)$/i.test(file)

const excluded = (part: string) => part.startsWith(".") || part === "skills" || part === "node_modules"
const excludedPage = (part: string) => part === "assets" || excluded(part)
const digest = (values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex")
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const codeLabel = /(?:传送口令|分享口令|设计稿口令|设计稿\s*ID)\s*(?:是|为)?/gi
const labeledSource = /((?:分享口令|传送口令|设计稿口令|设计稿\s*ID|fileKey|sc=)\s*(?:是|为)?\s*[:：]?\s*)([\w-]{8}|[\w-]{16}|_[a-z\d]{16})(?![\w-])/gi

// Only the value next to a label is explicit. Unrelated words of the same length are not design sources.
function designKeys(text: string) {
  if (/https?:\/\/[^\s|]+[?&#]uniqueId=/i.test(text)) return
  const named = new Set(Array.from(text.matchAll(labeledSource), (m) => m[2]))
  const tokens = text.replace(codeLabel, " ").match(/(?<![\w#/\\-])(?:##[\w-]{8}##|[\w-]{8}|[\w-]{16}|_[a-z\d]{16})(?![\w#/\\-]|\.\w)/gi)
  if (!tokens) return
  const explicit = (key: string) => key.startsWith("##") || named.has(key)
  const keys = new Set(tokens.filter((key) => explicit(key) || (/[a-z]/i.test(key) && /\d/.test(key))))
  return { keys, explicit: tokens.some(explicit) }
}

// 只匹配用户原文中唯一的设计码，保留原始格式（## 分享口令与裸 fileKey 在 MCP 语义不同）。
export function detectDesignInput(text: string): DesignRequest | undefined {
  const sources = designKeys(text)
  if (sources?.keys.size !== 1) return
  const [input] = sources.keys
  const explicit = sources.explicit
  const message = text.replace(codeLabel, " ")
  if (!explicit && !/设计|原稿/.test(message)) return
  const request = message.replaceAll(input, "").trim().replace(/\.$/, "")
    .replace(separators, "")
    .replace(/^(?:请|麻烦)?(?:帮我|帮忙|给我)?(?:先)?(?:通过|使用|根据|用)?(?:这个|这份)?/, "")
  const action = request.replace(download, "").replace(/^(?:下载|获取)(?=$|并|然后|再)/, "")
  const tail = action.replace(convert, "").replace(preview, "")
  const known = explicit || download.test(request) || /^预览(?:一下)?设计稿$/.test(request)
  return { input, pure: known && !tail }
}

export function isResourceLibrary(value: unknown) {
  if (typeof value !== "string") return false
  const name = value.toLowerCase().replace(/[-_\s]/g, "")
  return name === "octoagentdesignresourcelibrary" || name === "resourcelibrary"
}

export function designScope(parts: readonly PromptPartLike[] = [], commandText?: string) {
  for (const part of parts) {
    if (part.type !== "text") continue
    const scope = part.metadata?.octoDesignScope
    if (scope !== "session" && scope !== "project") continue
    const skills = part.metadata?.octoRemainingSkills
    const sources = designKeys(commandText ?? requestText(undefined, parts, true))
    const requestedSources = sources?.explicit ? sources.keys : undefined
    return { scope, commandText, requestedSources, remainingSkills: Array.isArray(skills) ? skills.filter((s) => typeof s === "string") : undefined } as const
  }
  return undefined
}

const folderPrefix = /^\[(?:Workspace|Artifact Folder)\]:[^\n]*\n(?:[\s\S]*?\n)?---[ \t]*\r?\n/

// 仅从真实用户输入推导本轮设计码，不从代理任务描述、历史轮次或工作区目录推断。
export function detectTransfer(
  parts: readonly PromptPartLike[],
  skills: readonly string[],
  formatType?: string,
): DesignTransfer | undefined {
  const clean = (value: string) => value.replace(/[\u200b\ufeff]/g, "").replace(/\r\n/g, "\n").replace(/  +/g, " ").trim()
  const messages = parts.filter((part) => part.type === "text" && !part.synthetic && !part.ignored)
  const part = messages[0]
  if (messages.length !== 1 || part?.type !== "text" || typeof part.text !== "string") return undefined
  const text = clean(part.text).replace(folderPrefix, "").trim()
  const visible = part.metadata?.displayText
  if (typeof visible === "string" && visible.trim() && clean(visible) !== text) return undefined
  const detected = detectDesignInput(text)
  if (!detected) return undefined
  const direct =
    detected.pure &&
    parts.length === 1 &&
    !skills.length &&
    formatType !== "json_schema" &&
    !part.metadata?.command &&
    !part.metadata?.designSystem
  return { input: detected.input, direct, bound: false }
}

// 仅当明确为纯下载/原样预览且无附加指令/技能/附件时跳过总结直停；其余情况走一次无工具总结。
export function canStopDirectly(turn: DesignTurn | undefined) {
  return !!turn?.transfer?.direct && turn.transfer.bound
}

// Paths in prose may have unquoted spaces. Stop at the file extension before the following instructions.
const internalPath = /(?:(?:[a-z]:|\.{1,2}|~)?[/\\](?:[^\r\n，。；、"'\x60]*?[/\\])?)?\.octo\b(?:[/\\](?:[^\r\n，。；、"'\x60]*?\.[a-z0-9]{1,12}(?=$|[^\w./\\-])|[^\s，。；、"'\x60]*))?/gi

// Keep the actual MCP source in memory only. Commands and delegated downloads may have no detected transfer.
function redact(turn: DesignTurn, text: string, replacement = "设计稿") {
  let masked = text.replace(/##[\w-]{8}##/g, replacement)
  if (/\.octo\b/i.test(masked)) {
    masked = masked.replace(internalPath, (file) =>
      /\.octo[/\\][\w-]+[/\\](?:uploads|outputs)[/\\]/i.test(file) ? path.win32.basename(file) : "设计稿")
  }
  for (const code of turn.sourceCodes ?? []) masked = masked.replaceAll(sourcePattern(code), replacement)
  return masked.replace(labeledSource, "$1" + replacement)
}

function requestText(turn: DesignTurn | undefined, parts: readonly PromptPartLike[], summary = false) {
  return turn?.preview?.commandText ?? parts
    .filter((p) => p.type === "text" && !p.synthetic && !p.ignored)
    .map((p) => {
      // Make appends the confirmed plan after the workspace and command. Only the summary needs it.
      const length = p.metadata?.octoPlanLength
      if (summary && typeof length === "number" && length > 0 && p.text) return p.text.slice(-length)
      const label = p.metadata?.displayText
      return typeof label === "string" && label.trim() ? label : p.text?.replace(folderPrefix, "")
    })
    .join("\n")
}

// A possible key only delays the title decision. The actual tool input determines what to hide.
export function mayContainCode(turn: DesignTurn, parts: readonly PromptPartLike[]) {
  if (turn.transfer) return true
  const text = requestText(turn, parts)
  if (inputCode(text.trim())) return true
  const message = text.replace(codeLabel, " ")
  const design = message !== text || /设计|原稿|\b(?:design|filekey|octo)\b/i.test(text)
  return /##[\w-]{8}##|https?:\/\/[^\s|]+[?&#]uniqueId=/i.test(text) ||
    message.split(/[^\w-]+/).some((word) => !!inputCode(word) && (design || /[^a-z]/.test(word)))
}

export function localTitle(turn: DesignTurn | undefined, parts: readonly PromptPartLike[]) {
  const text = requestText(turn, parts)
  const code = inputCode(detectDesignInput(text)?.input ?? "")
  const sourceCodes = turn?.sourceCodes ?? new Set(code ? [code] : [])
  if (!sourceCodes.size && !/##[\w-]{8}##/.test(text) && !text.match(labeledSource)) return
  const title = redact({ sourceCodes }, text, "")
  return title.replace(/\s+/g, " ").trim() || "设计稿预览"
}

export function summaryRequest(turn: DesignTurn, parts: readonly PromptPartLike[]) {
  const text = requestText(turn, parts, true)
  const files = parts.flatMap((part) => {
    if (part.type === "file" && part.filename) return [path.win32.basename(part.filename)]
    if (!part.synthetic || !part.text || !/^\[(附件|引用文件)\]/.test(part.text)) return []
    return Array.from(part.text.matchAll(/^- (.+?): /gm), (m) => path.win32.basename(m[1]))
  })
  const attachments = files.length ? "\n附件：" + [...new Set(files)].join("、") : ""
  // A tool title can be an unquoted path containing spaces. Keep just the tool name for internal files.
  const completed = Array.from(turn.preview?.completed ?? [], (entry) =>
    /\.octo(?:[/\\]|$)/i.test(entry) ? entry.split(" ", 1)[0] : entry)
  const facts = completed.length ? "\n\n本轮已执行的工具操作\n- " + completed.join("\n- ") : ""
  return redact(turn, text.trim() + attachments + facts)
}

const missingResources = "部分资源未下载成功，预览可能缺少图片。"
export function deliveryText(turn: DesignTurn, request: string, summary: string | undefined, child: boolean) {
  // Never publish a partial or unsafe completion. Keep the original request available on “继续”.
  const ready = "设计稿已导入，HTML 预览已就绪。"
  const text = summary && redact(turn, summary) === summary ? summary
    : request ? ready + "\n\n未能生成待办清单。回复「继续」后，我会核对以下记录，只处理未完成的需求。\n\n> " + request.replaceAll("\n", "\n> ")
    : ready
  const skills = !child && turn.preview?.remainingSkills
  const message = turn.delivered?.incomplete ? text + "\n\n" + missingResources : text
  const reply = skills && skills.length ? message + "\n\n尚未执行的 Skill：" + skills.map((name) => "/" + redact(turn, name)).join("、") : message
  // A quoted request or summary is prose. Make parses raw tags before Markdown and auto-saves artifacts.
  return reply.replaceAll("<", "&lt;")
}

// 首次调用未传 input（仅传 projectRoot）时绑定本轮用户口令；不改动后续轮询或本地文件读取。
export function prepareToolArgs(
  transfer: DesignTransfer | undefined,
  requestedArgs: unknown,
  directory: string,
): Record<string, unknown> {
  const args = structuredClone(record(requestedArgs))
  if (!transfer?.direct || transfer.bound || args.file || args.task) return args
  if (args.input !== undefined && args.input !== transfer.input) return args
  transfer.bound = true
  return { ...args, input: transfer.input, projectRoot: directory }
}

export function replyText(content: ReadonlyArray<{ type: string; text?: string }>) {
  return content
    .filter((item): item is { type: string; text: string } => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n\n")
}

export function previewFilePath(preview: Pick<OctoDesignPreview, "scope" | "path" | "sessionID">, directory: string) {
  return preview.scope === "project"
    ? path.join(directory, preview.path)
    : path.join(directory, ".octo", preview.sessionID, "outputs", preview.path)
}

export function designPendingMetadata(preview: OctoDesignPreview, childSessionID?: string, turn?: DesignTurn, parts: readonly PromptPartLike[] = []) {
  // Identify the actual sources in the prior message without persisting the codes again.
  // Offsets from the end also work when the client prefixes the text with a Skill name.
  const text = requestText(turn, parts).trim()
  const sources = Array.from(turn?.sourceCodes ?? []).flatMap((code) => {
    const index = text.toLowerCase().lastIndexOf(code.toLowerCase())
    return index < 0 ? [] : [{ offset: text.length - index, length: code.length }]
  })
  return { octo: { designPending: { preview, childSessionID, ...(sources.length && { sources }) } } }
}

// 从紧邻上一轮的主会话助手消息中读取未完待续的设计稿副本上下文，供用户回复「继续」时定位副本。
export function extractDesignPending(
  messages: readonly MessageLike[],
  currentUserID: string,
  sessionID: string,
  directory: string,
  input?: string,
): DesignHandoff | null {
  const currentIndex = messages.findLastIndex((msg) => msg.info.id === currentUserID)
  if (currentIndex <= 0) return null
  const previous = messages.slice(0, currentIndex).findLast((msg) => msg.info.role === "assistant")
  if (!previous) return null
  for (const part of previous.parts) {
    if (part.type !== "text") continue
    const pending = record(record(part.metadata?.octo).designPending)
    const item = record(pending.preview)
    // 相同口令可指回上次交付的副本，无需再存一份口令。不同来源不能串用。
    if (input && (!previous.info.parentID || item.id !== digest([sessionID, previous.info.parentID, inputCode(input) ?? ""]).slice(0, 12))) continue
    const scope = item.scope
    const rel = item.path
    if (
      item.kind !== "html" ||
      item.sessionID !== sessionID ||
      (scope !== "project" && scope !== "session") ||
      typeof rel !== "string" ||
      rel.includes("..")
    ) {
      continue
    }
    const pattern = scope === "project" ? /^output\/D2C_[^/]+\/index\.html$/ : /^D2C_[^/]+\/index\.html$/
    if (!pattern.test(rel)) continue
    const childSessionID = typeof pending.childSessionID === "string" && /^ses_[\w-]+$/.test(pending.childSessionID)
      ? pending.childSessionID
      : undefined
    return { file: previewFilePath({ sessionID, path: rel, scope }, directory), childSessionID }
  }
  return null
}

export function handoffSystemPrompt(handoff: DesignHandoff) {
  const taskHint = handoff.childSessionID ? `（对应子会话 task_id：${handoff.childSessionID}）` : ""
  return `上一轮已通过 octo-mcp 导入设计稿 HTML 预览副本：${handoff.file}${taskHint}。仅当用户本轮要求继续处理上一轮未完成的设计稿需求或修改该页面时，请直接读取并基于该副本使用 edit 完成修改并保留相对资源路径，不要重新调用 octo-d2c_get_design_data 重新下载；派发子代理时请原样传递该副本路径。若用户本轮提出与该设计稿无关的其他需求，请忽略此副本正常处理。`
}

// delivered 只由本轮真实导入成功写入，不能从模型返回的工具名、元数据或历史消息推断。
export function hasDeliveredPreview(turn: DesignTurn, parts: readonly { type: string; state?: { status: string } }[]) {
  return !!turn.delivered && !parts.some(
    (part) => part.type === "tool" && (part.state?.status === "running" || part.state?.status === "pending"),
  )
}

// MCP 会复用 taskId。移交记录随发起本轮的上下文释放，保留原始口令格式供完成时核对。
const taskKey = (req: Context, task: string) => JSON.stringify([req.directory, req.scope, req.sessionID, req.messageID, task])

function matchTask(input: Record<string, unknown>, code: string, text: string) {
  if (!/^# (?:任务仍在后台处理中|后台任务状态)[ \t]*\r?(?:\n|$)/.test(text.trimStart())) return undefined
  const id = /^\|[ \t]*taskId[ \t]*\|[ \t]*`(input:[\w-]+)`[ \t]*\|/m.exec(text)?.[1]
  const label = /^\|[ \t]*任务[ \t]*\|[ \t]*处理设计稿:[ \t]*([^|\r\n]+)\|/m.exec(text)?.[1]
  const raw = String(input.input).trim()
  if (label && label.trim() !== raw && !(raw.length > 50 && label.trim() === raw.slice(0, 50) + "...")) return undefined
  const alias = typeof input.saveName === "string" ? input.saveName.trim() : ""
  const key = designUrl.test(code) ? /[?&#]pageId=([\w-]+)(?:[&#]|$)/.exec(code)?.[1] : code
  return (alias || key) && id === `input:${alias || key}` ? id : undefined
}

// MCP 回显完整原始链接。pageId 只用于跟随后台任务，不能作为导入来源或 fileKey。
const designUrl = /^https?:\/\/[^\s|]+[?&#]uniqueId=[^&#\s|]+[^\s|]*$/i
const sourcePattern = (code: string) => designUrl.test(code) ? code : new RegExp(code, "gi")

export function inputCode(input: string) {
  if (designUrl.test(input) && URL.canParse(input)) return input
  return /^##([\w-]{8})##$/.exec(input)?.[1] ?? /^(?:[\w-]{8}|[\w-]{16}|_[a-zA-Z0-9]{16})$/.exec(input)?.[0]
}

function matchesWorkspace(directory: string, root: unknown) {
  return root === undefined || (typeof root === "string" && path.isAbsolute(root) && !path.relative(directory, root.trim()))
}

export function getOctoDesignTask(input: Record<string, unknown>, text: string, directory?: string): string | undefined {
  if (directory && !matchesWorkspace(directory, input.projectRoot)) return undefined
  if (input.file || input.task || typeof input.input !== "string") return undefined
  const code = inputCode(input.input.trim())
  return code && matchTask(input, code, text)
}

export function source(req: Request) {
  const input = typeof req.input.input === "string" ? req.input.input.trim() : ""
  const task = typeof req.input.task === "string" ? req.input.task.trim() : ""
  if (req.input.file || (task && input)) return undefined
  return task ? req.pending.get(taskKey(req, task)) : input
}

function relativeFile(root: string, file: string) {
  if (!path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) throw invalid()
  const rel = path.relative(root, file)
  if (!rel || path.isAbsolute(rel) || rel.split(path.sep).some((part) => part === ".." || /[\\:\0]/.test(part))) {
    throw invalid()
  }
  return rel
}

// 只认本次返回的文件清单，不能扫描上一次解压后残留的页面，也不把鸿蒙注入等后续路径当作入口。
function manifest(text: string, root: string) {
  const count = Number(/^\|\s*文件数\s*\|\s*(\d+)\s*\|/m.exec(text)?.[1])
  const list = text.split(/^保存的文件：[ \t]*\n/m, 2)[1]?.split("\n", count)
  if (!count || list?.length !== count) throw missing()
  return [...new Set(list.map((line) => relativeFile(root, /^- `([^`]+)`\s*$/.exec(line)?.[1] ?? "")))]
}

async function stat(file: string) {
  const info = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (info && !info.isDirectory() && (!info.isFile() || info.nlink !== 1)) throw invalid()
  return info
}

// 逐层检查，防止借 .octo、产物目录或 ZIP 中的符号链接跨出工作区。
async function directory(root: string, segments: string[], create = false) {
  let dir = root
  for (const segment of segments) {
    dir = path.join(dir, segment)
    if (create) await fs.mkdir(dir, { recursive: true })
    if (!(await stat(dir))?.isDirectory()) throw missing()
  }
  return dir
}

// formatResult 列出的是本页的相对文件名。源文件是实际页面目录，通常与 fileKey 不同。
function convertedFiles(text: string, root: string) {
  const name = /^\|[ \t]*源文件[ \t]*\|[ \t]*`([^`\n]+)`[ \t]*\|/m.exec(text)?.[1]
  const written = /^> 文件已写入 \.octo\/([^\n]+)\/ 目录/m.exec(text)?.[1]
  if (name && written && name !== written) return undefined
  const folder = written ?? name
  if (!folder) return undefined
  if (excludedPage(folder) || /[\\/:\0]/.test(folder)) throw invalid()
  const output = text.split(/^输出文件(?:（最多显示 \d+ 条）)?[：:]?[ \t]*\n/m, 2)[1]?.split("\n\n", 1)[0]
  if (!output) return undefined
  const assets = text.split(/^资源文件 \(assets\/, 最多显示 \d+ 条\)[ \t]*\n/m, 2)[1]?.split("\n\n", 1)[0] ?? ""
  const incomplete = /^(?:失败资源：|> 设计稿截图和部分图片资源未下载成功)/m.test(text)
  const files = new Set<string>()
  const page = path.join(root, folder)
  for (const line of [...output.split("\n"), ...assets.split("\n")]) {
    const file = /^- `([^`]+)`(?: \([^()]*\))?[ \t]*$/.exec(line)?.[1]
    if (!file) continue
    const rel = relativeFile(page, path.isAbsolute(file) ? file : page + path.sep + file)
    files.add(path.join(folder, rel))
  }
  if (!files.has(path.join(folder, htmlEntry))) throw missing()
  // 只有成功且明确截断的资源清单需要补全。失败时不能混入上次转换留下的图片。
  const assetCount = incomplete ? 0 : Number(/^- \.\.\. 共 (\d+) 个$/m.exec(assets)?.[1] ?? 0)
  return { files: [...files], incomplete, assetCount }
}

// 不以标题或正文中任意出现的 index.html 作为下载证据。先绑定返回来源，再按该格式读取本次文件清单。
function resultFiles(req: Request, code: string) {
  const text = req.text.trimStart().replaceAll("\r\n", "\n").split(/\n# /, 1)[0]
  if (Number(/^\|[ \t]*页面数[ \t]*\|[ \t]*(\d+)[ \t]*\|/m.exec(text)?.[1]) > 1) return undefined
  const title = text.split("\n", 1)[0].trimEnd()
  const origin = /^\|[ \t]*来源[ \t]*\|[ \t]*([^|\n]+)\|/m.exec(text)?.[1].trim()
  if (!origin) return undefined
  const root = path.join(req.directory, ".octo")
  if (designUrl.test(code))
    return title === "# 设计稿处理完成" && origin === "URL " + code ? convertedFiles(text, root) : undefined
  const share = title === "# 设计稿下载完成（分享口令模式）"
  const designGit = /^DesignGit 分享码 \(sc=(_[a-zA-Z0-9]{16})\)$/.exec(origin)?.[1]
  if (share || title === "# 设计稿下载完成（DesignGit 分享链接）") {
    const key = share ? /^分享口令\s+([\w-]{8})(?=[（(\s]|$)/.exec(origin)?.[1] : designGit
    if (key !== code) return undefined
    return { files: manifest(text, path.join(root, code)).map((file) => path.join(code, file)), assetCount: 0 }
  }
  if ((/^fileKey[：:]?\s+([\w-]+)$/.exec(origin)?.[1] ?? designGit) !== code) return undefined
  if (title === "# 设计稿处理完成") return convertedFiles(text, root)
  if (title !== "# 设计稿下载完成" && title !== "# 下载完成") return undefined
  if (/^保存的文件：/m.test(text)) return { files: manifest(text, root), assetCount: 0 }
  const saved = /^\|[ \t]*保存路径[ \t]*\|[ \t]*`([^`\n]+)`[ \t]*\|/m.exec(text)?.[1]
  if (saved && path.basename(saved) === htmlEntry) return { files: [relativeFile(root, saved)], assetCount: Infinity }
  return undefined
}

async function copyPage(page: string, files: string[], stage: string, assetCount: number) {
  const bytes = await fs.readFile(path.join(page, htmlEntry))
  const shared = new Set<string>()
  function requireShared(value: string) {
    // 只复制下载清单内同级 assets 中的资源，单独存放以免覆盖页面自己的 assets。
    if (!shared.size) {
      for (const file of files) {
        const [parent, folder, ...parts] = file.split(path.sep)
        if (parent === ".." && folder === "assets" && !parts.some(excluded) && isResource(file)) shared.add(file)
      }
    }
    const url = value.split(/[?#]/, 1)[0]
    if (/%2f|%5c/i.test(url) || !shared.has(decodeURIComponent(url).split("/").join(path.sep))) throw invalid()
  }
  const cssReferences = /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\burl\(\s*(["']?)([^"')]+?)\1\s*\)|@import\s*(["'])([^"']+)\3/gi
  let html: string | Buffer = bytes
  if (bytes.includes(assetCount ? "assets/" : "../assets/")) {
    const { Parser } = await import("htmlparser2")
    const local = new Set(files.filter((file) => file.startsWith("assets" + path.sep)))
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    const chunks: string[] = []
    let offset = 0
    let style = false
    // 只跳过解析器识别的 HTML 注释，脚本、复杂样式等未迁移的引用仍需回退到 MCP 原结果。
    function checkedSlice(end: number) {
      const chunk = source.slice(offset, end)
      if (chunk.includes("../assets/")) throw invalid()
      return chunk
    }
    function rewrite(url: string) {
      // 只补全这份 HTML 实际引用的资源，不遍历可能复用的历史目录。
      if (assetCount && /^(?:\.\/)?assets\//.test(url)) {
        const file = url.replace(/^\.\//, "").split(/[?#]/, 1)[0]
        if (/%2f|%5c/i.test(file)) throw invalid()
        const parts = decodeURIComponent(file).split("/")
        if (parts.some((part) => !part || excluded(part) || /[\\:\0]/.test(part))) throw invalid()
        const relative = parts.join(path.sep)
        if (isResource(relative) && !local.has(relative)) {
          local.add(relative)
          if (local.size > assetCount) throw invalid()
          files.push(relative)
        }
      }
      if (!url.startsWith("../assets/")) return
      requireShared(url)
      const start = source.indexOf("../assets/", Math.max(offset, parser.startIndex))
      if (start < 0 || start > parser.endIndex) throw invalid()
      chunks.push(checkedSlice(start), "shared")
      offset = start + 2
    }
    function inline(css: string) {
      for (const match of css.matchAll(cssReferences)) {
        const url = match[2] ?? match[4]
        if (url) rewrite(url)
      }
    }
    const parser = new Parser({
      onopentagname(name) {
        if (name === "base") throw invalid()
        style = name === "style"
      },
      onclosetag(name) {
        if (name === "style") style = false
      },
      ontext(value) {
        if (style && value.includes("assets/")) inline(value)
      },
      oncomment(value) {
        if (!value.includes("../assets/") || !source.startsWith("<!--", parser.startIndex)) return
        chunks.push(checkedSlice(parser.startIndex), source.slice(parser.startIndex, parser.endIndex + 1))
        offset = parser.endIndex + 1
      },
      onattribute(name, value) {
        if (!value.includes("assets/")) return
        // flex-tailwind 导出也会将 background-image:url(...) 放在 class 的任意值中。
        if (name === "style" || name === "class") return inline(value)
        if (name === "srcset" || name === "imagesrcset") {
          for (const candidate of value.split(",")) rewrite(candidate.trim().split(/\s+/, 1)[0])
        } else if (["src", "href", "xlink:href", "poster"].includes(name)) rewrite(value.trim())
      },
    })
    parser.end(source)
    html = chunks.join("") + checkedSlice(source.length)
  }
  await fs.writeFile(path.join(stage, htmlEntry), html, { flag: "wx" })
  async function copy(file: string, target: string) {
    if (!/\.css$/i.test(file)) return fs.copyFile(file, target, constants.COPYFILE_EXCL)
    const bytes = await fs.readFile(file)
    // 相对于样式表回到页面根目录，再多退一级才是共享资源。页面自己的 ../assets/ 不变。
    const up = "../".repeat(path.relative(page, file).split(path.sep).length - 1)
    const prefix = up + "../assets/"
    if (!bytes.includes(prefix)) return fs.writeFile(target, bytes, { flag: "wx" })
    const css = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
    const result = css.replace(
      cssReferences,
      (match, _, url: string, _quote, imported: string) => {
        const value = url ?? imported
        if (!value?.startsWith(prefix)) return match
        requireShared(value.slice(up.length))
        return match.replace(prefix, up + "shared/assets/")
      },
    )
    if (result.includes(prefix)) throw invalid()
    await fs.writeFile(target, result, { flag: "wx" })
  }
  await stat(path.join(page, "assets"))
  // 先处理页面内的所有样式表，再复制它们和 HTML 需要的共享资源，避免依赖清单顺序。
  for (const common of [false, true]) {
    for (const file of common ? shared : files) {
      const parts = file.split(path.sep).slice(common ? 1 : 0)
      if (parts.some(excluded)) continue
      if (!isResource(file)) continue
      const dirs = parts.slice(0, -1)
      await directory(common ? path.dirname(page) : page, dirs)
      if (!(await stat(path.join(page, file)))?.isFile()) throw invalid()
      const target = await directory(stage, common ? ["shared", ...dirs] : dirs, true)
      const dest = path.join(target, path.basename(file))
      if (common) await fs.copyFile(path.join(page, file), dest, constants.COPYFILE_EXCL)
      else await copy(path.join(page, file), dest)
    }
  }
}

export const workspaceKey = (root: string) => createHash("sha256").update(root).digest("hex")
export const workspaceRegistration = (root: string) => path.join(Global.Path.data, "d2c-workspaces", workspaceKey(root))

async function publishPreview(req: Request, code: string) {
  const source = resultFiles(req, code)
  if (!source) return undefined
  const { files, assetCount } = source
  const entries = files.filter((file) => path.basename(file) === htmlEntry && !file.split(path.sep).some(excludedPage))
  if (entries.length !== 1) throw missing()
  const root = await fs.realpath(req.directory)
  const page = await directory(root, [".octo", ...entries[0].split(path.sep).slice(0, -1)])
  const info = await stat(path.join(page, htmlEntry))
  if (!info?.isFile() || !info.size) throw missing()
  const id = digest([req.sessionID, req.messageID, code]).slice(0, 12)
  const title = path
    .basename(page)
    .replaceAll(sourcePattern(code), "")
    .replace(/[\\/:*?"<>|#%\p{Cc}]/gu, "_")
  const original = Array.from(title).slice(0, 48).join("").replace(/^[.\s]+|[.\s]+$/g, "") || "设计预览"
  // 文件面板的 sanitizePath 会拒绝包含 ~ 或连续点的路径，项目和会话工作区统一使用 D2C_页面名。
  const name = original.replace(/^(?:D2C_[.\s]*)+/i, "").replace(/~|\.{2,}/g, "_") || "设计预览"
  const base = `D2C_${name}`
  const sid = req.sessionID
  const project = req.scope === "project"
  const output = await directory(root, project ? ["output"] : [".octo", sid, "outputs"], true)
  const result = async (folder: string): Promise<OctoDesignPreview> => {
    // Register only a published project, without storing an absolute path or user input.
    if (project) await fs.mkdir(workspaceRegistration(root), { recursive: true, mode: 0o700 })
    return {
      id, name, sessionID: sid, scope: req.scope, kind: "html",
      ...("incomplete" in source && source.incomplete ? { incomplete: true } : {}),
      path: project ? `output/${folder}/${htmlEntry}` : `${folder}/${htmlEntry}`,
    }
  }
  const tag = JSON.stringify({ sessionID: sid, id, kind: "html", workspace: project ? workspaceKey(root) : undefined })
  const matches = async (folder: string) => {
    const target = path.join(output, folder)
    if (!(await stat(target))?.isDirectory()) return false
    const file = path.join(target, marker)
    const meta = await stat(file)
    if (!meta?.isFile() || meta.size !== tag.length || (await fs.readFile(file, "utf8")) !== tag) return false
    if (!(await stat(path.join(target, htmlEntry)))?.isFile()) throw invalid()
    return true
  }
  const occupied = new Set<string>()
  // 前一个版本可能已经被删掉，先扫描已存在的同名副本再选空位。
  for (const entry of await fs.readdir(output, { withFileTypes: true })) {
    if (!entry.name.startsWith(base)) continue
    const suffix = entry.name.slice(base.length)
    if (suffix && !/^ \((?:[2-9]|[1-9]\d+)\)$/.test(suffix)) continue
    occupied.add(entry.name)
    if (entry.isDirectory() && (await matches(entry.name))) return result(entry.name)
  }
  // 同一轮的重试、重复轮询甚至并发返回都只发布一个副本。先在同一文件系统内完成复制再原子改名。
  const stage = await fs.mkdtemp(path.join(output, ".octo-import-"))
  try {
    const relative = path.dirname(entries[0])
    const pageFiles = files.map((file) => path.relative(relative, file))
    await copyPage(page, pageFiles, stage, assetCount)
    await fs.writeFile(path.join(stage, marker), tag, { flag: "wx" })
    for (let n = 1; ; n++) {
      const folder = n === 1 ? base : `${base} (${n})`
      if (occupied.has(folder)) continue
      const target = path.join(output, folder)
      // 不替换用户已有的文件或空目录。并发发布撞名时，只有同一轮才复用。
      if (!(await stat(target))) {
        try {
          await fs.rename(stage, target)
          return result(folder)
        } catch (error) {
          if (!(await stat(target))) throw error
        }
      }
      if (await matches(folder)) return result(folder)
    }
  } finally {
    await fs.rm(stage, { force: true, recursive: true })
  }
}

export async function importOctoDesign(req: Request): Promise<OctoDesignPreview | undefined> {
  if (!path.isAbsolute(req.directory) || !/^ses_[\w-]+$/.test(req.sessionID) || !req.messageID) return undefined
  if (!matchesWorkspace(req.directory, req.input.projectRoot)) return undefined
  const input = source(req)
  if (!input) return undefined
  const code = inputCode(input)
  if (!code) return undefined
  const task = !req.input.task && matchTask(req.input, code, req.text)
  if (task) {
    req.pending.set(taskKey(req, task), input)
    return undefined
  }
  return publishPreview(req, code).catch((error) => {
    throw error instanceof OctoDesignImportError ? error : invalid()
  })
}

export async function previewResult(request: Request) {
  try {
    const preview = await importOctoDesign(request)
    if (!preview) return undefined
    return {
      preview,
      code: inputCode(source(request) ?? ""),
      text: preview.incomplete ? "已导入 HTML 预览。" + missingResources : "设计稿已下载并导入，HTML 预览已就绪，无需重复生成或输出文件链接。",
    }
  } catch {
    // 仅有截图/缺少 HTML 或复制失败时不覆盖原始 MCP 返回，交由模型按原流程继续处理。
    return undefined
  }
}

export * as OctoDesignImport from "./octo-design-import"
