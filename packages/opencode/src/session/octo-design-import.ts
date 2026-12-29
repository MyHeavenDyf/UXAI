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

// 只主动轮询用户显式提供的分享口令。裸码可能是 fileKey，等待它的最终响应才能判断类型。
export function getOctoDesignTask(input: Record<string, unknown>, text: string): string | undefined {
  if (input.file || input.task || typeof input.input !== "string") return undefined
  const code = /^##([\w-]{8})##$/.exec(input.input.trim())?.[1]
  return code && matchTask(input, code, text)
}

function shareCode(req: Request, skip: (reason: DesignTraceEvent["reason"]) => undefined) {
  const input = typeof req.input.input === "string" ? req.input.input.trim() : ""
  const task = typeof req.input.task === "string" ? req.input.task.trim() : ""
  if (req.input.file || (task && input)) return skip("unsupported_input")
  const key = (id: string) => digest([req.directory, req.scope, req.sessionID, req.messageID, id])
  const now = Date.now()
  for (const [id, entry] of pending) if (entry.expires < now) pending.delete(id)
  if (task) return pending.get(key(task))?.code ?? skip("unknown_task")
  // 裸码只有在工具最终明确报告“分享口令模式”时才会被导入，普通 fileKey 结果直接忽略。
  const code = /^##([\w-]{8})##$/.exec(input)?.[1] ?? /^[\w-]{8}$/.exec(input)?.[0]
  if (!code) return skip("unsupported_input")
  const id = matchTask(req.input, code, req.text)
  if (!id) return code
  if (pending.size >= 256) pending.delete(pending.keys().next().value!)
  pending.set(key(id), { code, expires: now + 30 * 60_000 })
  return skip("pending")
}

// 只认本次返回的文件清单，不能扫描上一次解压后残留的页面，也不把鸿蒙注入等后续路径当作入口。
function manifest(text: string, source: string) {
  const count = Number(/^\|\s*文件数\s*\|\s*(\d+)\s*\|/m.exec(text)?.[1])
  const list = text
    .split(/^保存的文件：[ \t]*\r?\n/m, 2)[1]
    ?.split(/\r?\n/)
    .slice(0, count)
  if (!count || !list || list.length !== count) throw missing("invalid_manifest")
  return [
    ...new Set(
      list.map((line) => {
        const file = /^- `([^`]+)`\s*$/.exec(line)?.[1]
        if (!file || !path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) throw invalid("invalid_manifest")
        const rel = path.relative(source, file)
        if (!rel || path.isAbsolute(rel) || rel.split(path.sep).some((part) => part === ".." || /[\\:\0]/.test(part))) {
          throw invalid("outside_source")
        }
        return rel
      }),
    ),
  ]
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

async function preview(req: Request, code: string, trace: ReturnType<typeof DesignTrace.bind>) {
  const files = manifest(req.text, path.join(req.directory, ".octo", code))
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
  const page = await directory(root, [".octo", code, ...(relative === "." ? [] : relative.split(path.sep))])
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
  const code = shareCode(req, skip)
  if (!code) return undefined
  if (!req.text.trimStart().startsWith("# 设计稿下载完成（分享口令模式）")) return skip("title_mismatch")
  const source = /^\|\s*来源\s*\|\s*分享口令\s+([\w-]+)(?=[（(\s|])/m.exec(req.text)?.[1]
  if (source !== code) return skip(source ? "source_mismatch" : "source_missing")
  return preview(req, code, trace).catch((error) => {
    trace(error instanceof OctoDesignImportError
      ? { stage: "import.failed", reason: error.reason }
      : { stage: "import.failed", reason: "copy_failed", errno: traceErrno(error) })
    throw error instanceof OctoDesignImportError ? error : invalid()
  })
}

export * as OctoDesignImport from "./octo-design-import"
