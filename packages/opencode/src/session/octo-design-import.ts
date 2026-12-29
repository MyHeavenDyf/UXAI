import { createHash } from "node:crypto"
import { constants } from "node:fs"
import * as fs from "node:fs/promises"
import path from "node:path"
import { traceErrno, type DesignTraceEvent } from "@opencode-ai/core/design-preview-trace"
import { DesignTrace } from "./design-trace"

export type OctoDesignPreview = {
  id: string
  sessionID: string
  name: string
  path: string
  scope: "session" | "project"
  kind: "html" | "image"
}

type Request = {
  directory: string
  sessionID: string
  messageID: string
  callID: string
  assistantID?: string
  scope: OctoDesignPreview["scope"]
  input: Record<string, unknown>
  text: string
}

export class OctoDesignImportError extends Error {
  constructor(readonly code: "missing_entry" | "copy_failed", readonly reason: DesignTraceEvent["reason"] = code) {
    super(code === "missing_entry" ? "未找到唯一可预览的设计页面" : "无法创建本次设计的预览副本")
    this.name = "OctoDesignImportError"
  }
}

const invalid = (reason?: DesignTraceEvent["reason"]) => new OctoDesignImportError("copy_failed", reason)
const missing = (reason?: DesignTraceEvent["reason"]) => new OctoDesignImportError("missing_entry", reason)
const marker = ".octo-d2c.json"
const digest = (values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex")

// MCP 的 taskId 是 input:<saveName>，会跨会话复用。仅在当前用户轮收到过移交响应时接受轮询。
const pending = new Map<string, { code: string; expires: number }>()

function matchTask(input: Record<string, unknown>, code: string, text: string) {
  if (!/^# (?:任务仍在后台处理中|后台任务状态)[ \t]*\r?(?:\n|$)/.test(text.trimStart())) return undefined
  const id = /^\|[ \t]*taskId[ \t]*\|[ \t]*`(input:[\w-]+)`[ \t]*\|/m.exec(text)?.[1]
  const label = /^\|[ \t]*任务[ \t]*\|[ \t]*处理设计稿:[ \t]*([^|\r\n]+)\|/m.exec(text)?.[1]
  if (label && label.trim() !== String(input.input).trim()) return undefined
  const alias = typeof input.saveName === "string" ? input.saveName.trim() : ""
  return id === `input:${alias || code}` ? id : undefined
}

// 分享口令、fileKey 和 DesignGit 分享码都可能移交后台。只跟随原任务，绝不重新提交 input。
function inputCode(input: string) {
  return /^##([\w-]{8})##$/.exec(input)?.[1] ?? /^(?:[\w-]{8}|[\w-]{16}|_[a-zA-Z0-9]{16})$/.exec(input)?.[0]
}

export function getOctoDesignTask(input: Record<string, unknown>, text: string): string | undefined {
  if (input.file || input.task || typeof input.input !== "string") return undefined
  const code = inputCode(input.input.trim())
  return code && matchTask(input, code, text)
}

type Skip = (reason: DesignTraceEvent["reason"]) => undefined

function requestCode(req: Request, skip: Skip) {
  const input = typeof req.input.input === "string" ? req.input.input.trim() : ""
  const task = typeof req.input.task === "string" ? req.input.task.trim() : ""
  if (req.input.file || (task && input)) return skip("unsupported_input")
  const key = (id: string) => digest([req.directory, req.scope, req.sessionID, req.messageID, id])
  const now = Date.now()
  for (const [id, entry] of pending) if (entry.expires < now) pending.delete(id)
  if (task) return pending.get(key(task))?.code ?? skip("unknown_task")
  const code = inputCode(input)
  if (!code) return skip("unsupported_input")
  const id = matchTask(req.input, code, req.text)
  if (!id) return code
  if (pending.size >= 256) pending.delete(pending.keys().next().value!)
  pending.set(key(id), { code, expires: now + 30 * 60_000 })
  return skip("pending")
}

function relativeFile(source: string, file: string) {
  if (!file || !path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) throw invalid("invalid_manifest")
  const rel = path.relative(source, file)
  if (!rel || path.isAbsolute(rel) || rel.split(path.sep).some((part) => part === ".." || /[\\:\0]/.test(part))) {
    throw invalid("outside_source")
  }
  return rel
}

// 只认本次返回的文件清单，不能扫描上一次解压后残留的页面，也不把鸿蒙注入等后续路径当作入口。
function manifest(text: string, source: string) {
  const count = Number(/^\|\s*文件数\s*\|\s*(\d+)\s*\|/m.exec(text)?.[1])
  const list = text
    .split(/^保存的文件：[ \t]*\r?\n/m, 2)[1]
    ?.split(/\r?\n/)
    .slice(0, count)
  if (!count || !list || list.length !== count) throw missing("invalid_manifest")
  return [...new Set(list.map((line) => relativeFile(source, /^- `([^`]+)`\s*$/.exec(line)?.[1] ?? "")))]
}

async function stat(file: string) {
  const info = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!info) return undefined
  if (!info.isDirectory() && !(info.isFile() && info.nlink === 1)) throw invalid("unsafe_path")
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

async function copyAssets(src: string, dest: string) {
  await fs.mkdir(dest)
  for (const entry of await fs.readdir(src)) {
    if (entry.startsWith(".")) continue
    if (/[\\:]/.test(entry)) throw invalid()
    const file = path.join(src, entry)
    const target = path.join(dest, entry)
    const info = await stat(file)
    if (!info) throw invalid()
    if (info.isDirectory()) {
      await copyAssets(file, target)
      continue
    }
    await fs.copyFile(file, target, constants.COPYFILE_EXCL)
  }
}

const resource = /\.(css|m?js|png|jpe?g|svg|webp|gif|avif|ico|bmp|ttf|woff2?|otf|eot|mp[34]|webm|ogg|wav)$/i
const excluded = (part: string) => part.startsWith(".") || part === "skills" || part === "node_modules"

// formatResult 列出的是本页的相对文件名。源文件是实际页面目录，通常与 fileKey 不同。
// 图片下载不全时没有“文件已写入”提示；输出清单和源文件仍可准确定位 HTML。
function convertedFiles(text: string, source: string, skip: Skip) {
  const name = /^\|[ \t]*源文件[ \t]*\|[ \t]*`([^`\n]+)`[ \t]*\|/m.exec(text)?.[1]
  const written = /^> 文件已写入 \.octo\/([^\n]+)\/ 目录/m.exec(text)?.[1]
  if (name && written && name !== written) return skip("source_mismatch")
  const folder = written ?? name
  if (!folder) return skip("source_missing")
  if (excluded(folder) || folder === "assets" || /[\\/:\0]/.test(folder)) throw invalid("unsafe_path")
  const output = text.split(/^输出文件(?:（最多显示 \d+ 条）)?[：:]?[ \t]*\n/m, 2)[1]?.split("\n\n", 1)[0]
  if (!output) return skip("missing_entry")
  const files = new Set<string>()
  const page = path.join(source, folder)
  for (const line of output.split("\n")) {
    const file = /^- `([^`]+)`(?: \([^()]*\))?[ \t]*$/.exec(line)?.[1]
    if (!file) break
    const rel = relativeFile(page, path.isAbsolute(file) ? file : page + path.sep + file)
    files.add(path.join(folder, rel))
  }
  if (!files.has(path.join(folder, "index.html"))) return skip("missing_entry")
  return [...files]
}

export function designResultKind(text: string) {
  const title = text.trimStart().split("\n", 1)[0].trimEnd()
  if (title === "# 设计稿下载完成（分享口令模式）") return "share"
  if (title === "# 设计稿下载完成（DesignGit 分享链接）") return "designgit"
  if (title === "# 设计稿处理完成") return "converted"
  if (title === "# 设计稿下载完成" || title === "# 下载完成") return "download"
  if (title === "# .octo/ 本地设计稿文件") return "inventory"
  return "other"
}

// 不以标题或正文中任意出现的 index.html 作为下载证据。先绑定返回来源，再按该格式读取本次文件清单。
function resultFiles(req: Request, code: string, skip: Skip) {
  const text = req.text.trimStart().replaceAll("\r\n", "\n").split(/\n# /, 1)[0]
  const pages = Number(/^总页面数：(\d+)/.exec(text)?.[1] ?? /^\|[ \t]*页面数[ \t]*\|[ \t]*(\d+)[ \t]*\|/m.exec(text)?.[1])
  if (pages > 1) return skip("multiple_pages")
  const kind = designResultKind(text)
  if (kind === "other" || kind === "inventory") return skip("title_mismatch")
  const origin = /^\|[ \t]*来源[ \t]*\|[ \t]*([^|\n]+)\|/m.exec(text)?.[1].trim()
  if (!origin) return skip("source_missing")
  const source = path.join(req.directory, ".octo")
  const shareCode = /^分享口令\s+([\w-]{8})(?=[（(\s]|$)/.exec(origin)?.[1]
  const designGit = /^DesignGit 分享码 \(sc=(_[a-zA-Z0-9]{16})\)$/.exec(origin)?.[1]
  if (kind === "share" || kind === "designgit") {
    if ((kind === "share" ? shareCode : designGit) !== code) return skip("source_mismatch")
    return manifest(text, path.join(source, code)).map((file) => path.join(code, file))
  }
  if ((/^fileKey[：:]?\s+([\w-]+)$/.exec(origin)?.[1] ?? designGit) !== code) return skip("source_mismatch")
  if (kind === "converted") return convertedFiles(text, source, skip)

  // 仅下载 DSL 的结果，以及列出整个 .octo 的“目录中的文件”，均不能证明同目录的旧 HTML 属于本次请求。
  const saved = /^\|[ \t]*保存路径[ \t]*\|[ \t]*`([^`\n]+)`[ \t]*\|/m.exec(text)?.[1]
  if (/^保存的文件：/m.test(text)) return manifest(text, source)
  if (saved && path.basename(saved) === "index.html") return [relativeFile(source, saved)]
  return skip("missing_entry")
}

async function copyPage(page: string, files: string[], entry: string, stage: string) {
  await fs.copyFile(path.join(page, entry), path.join(stage, entry), constants.COPYFILE_EXCL)
  if (entry !== "index.html") return
  const assets = path.join(page, "assets")
  if ((await stat(assets))?.isDirectory()) await copyAssets(assets, path.join(stage, "assets"))
  for (const file of files) {
    const parts = file.split(path.sep)
    if (parts.some(excluded)) continue
    if (parts[0] === "assets") {
      if (!(await stat(path.join(stage, file)))) throw invalid()
      continue
    }
    if (!resource.test(file)) continue
    const dirs = parts.slice(0, -1)
    await directory(page, dirs)
    if (!(await stat(path.join(page, file)))?.isFile()) throw invalid()
    await directory(stage, dirs, true)
    await fs.copyFile(path.join(page, file), path.join(stage, file), constants.COPYFILE_EXCL)
  }
}

async function preview(req: Request, code: string, trace: ReturnType<typeof DesignTrace.bind>, skip: Skip) {
  const files = resultFiles(req, code, skip)
  if (!files) return undefined
  const entries = files.filter(
    (file) =>
      ["index.html", "screenshot.png"].includes(path.basename(file)) &&
      !file.split(path.sep).some((part) => part === "assets" || excluded(part)),
  )
  const pages = new Set(entries.map((file) => path.dirname(file)))
  trace({ stage: "import.manifest", files: files.length, pages: pages.size })
  if (pages.size !== 1) throw missing(pages.size > 1 ? "multiple_pages" : "missing_entry")
  const relative = path.dirname(entries[0])
  trace({ stage: "import.source" })
  const root = await fs.realpath(req.directory)
  const page = await directory(root, [".octo", ...(relative === "." ? [] : relative.split(path.sep))])
  const usable = async (file: string) => {
    if (!entries.includes(path.join(relative, file))) return false
    const info = await stat(path.join(page, file))
    return info?.isFile() && info.size > 0
  }
  const html = await usable("index.html")
  if (!html && !(await usable("screenshot.png"))) throw missing()
  const entry = html ? "index.html" : "screenshot.png"
  const id = digest([req.sessionID, req.messageID, code]).slice(0, 12)
  const title = path
    .basename(page)
    .replace(new RegExp(code, "ig"), "")
    .replace(/[\\/:*?"<>|#%\p{Cc}]/gu, "_")
  const name =
    Array.from(title)
      .slice(0, 48)
      .join("")
      .replace(/^[.\s]+|[.\s]+$/g, "") || "设计预览"
  const sid = req.sessionID
  const prefix = sid.startsWith("ses_") && sid.length >= 16 ? sid.slice(4, 16) : sid
  const base = req.scope === "project" ? ["output", prefix] : []
  const details = { preview: id, kind: html ? "html" : "image" } as const
  trace({ stage: "import.target", ...details })
  const output = await directory(root, base.length ? base : [".octo", sid, "outputs"], true)
  const folder = `${name}-${id}`
  const target = path.join(output, folder)
  const result: OctoDesignPreview = {
    id,
    name,
    sessionID: sid,
    scope: req.scope,
    path: [...base, folder, entry].join("/"),
    kind: details.kind,
  }
  const tag = JSON.stringify({ sessionID: sid, id, kind: result.kind })
  const exists = async () => {
    if (!(await stat(target))) return false
    const file = path.join(target, marker)
    if (!(await stat(file))?.isFile() || (await fs.readFile(file, "utf8")) !== tag) throw invalid()
    if (!(await stat(path.join(target, entry)))?.isFile()) throw invalid()
    return true
  }
  if (await exists()) {
    trace({ stage: "import.ready", ...details, reason: "reused" })
    return result
  }
  // 同一轮的重试、重复轮询甚至并发返回都只发布一个副本。先在同一文件系统内完成复制再原子改名。
  const stage = await fs.mkdtemp(path.join(output, ".octo-import-"))
  try {
    trace({ stage: "import.copy", ...details })
    await copyPage(
      page,
      files.map((file) => path.relative(relative, file)),
      entry,
      stage,
    )
    await fs.writeFile(path.join(stage, marker), tag, { flag: "wx" })
    const reused = await fs.rename(stage, target).catch(async (error) => {
      if (!(await exists())) throw error
      return true
    })
    trace({ stage: "import.ready", ...details, reason: reused ? "reused" : "created" })
    return result
  } finally {
    await fs.rm(stage, { force: true, recursive: true })
  }
}

export async function importOctoDesign(req: Request): Promise<OctoDesignPreview | undefined> {
  const trace = DesignTrace.bind(req)
  const skip = (reason: DesignTraceEvent["reason"]) => {
    trace({ stage: "import.skip", reason })
    return undefined
  }
  if (!path.isAbsolute(req.directory) || !/^ses_[\w-]+$/.test(req.sessionID) || !req.messageID || !req.callID)
    return skip("invalid_request")
  if (
    req.input.projectRoot !== undefined &&
    (typeof req.input.projectRoot !== "string" ||
      !path.isAbsolute(req.input.projectRoot) ||
      path.relative(req.directory, req.input.projectRoot.trim()))
  )
    return skip("root_mismatch")
  const code = requestCode(req, skip)
  if (!code) return undefined
  return preview(req, code, trace, skip).catch((error) => {
    trace(error instanceof OctoDesignImportError
      ? { stage: "import.failed", reason: error.reason }
      : { stage: "import.failed", reason: "copy_failed", errno: traceErrno(error) })
    throw error instanceof OctoDesignImportError ? error : invalid()
  })
}

export * as OctoDesignImport from "./octo-design-import"
