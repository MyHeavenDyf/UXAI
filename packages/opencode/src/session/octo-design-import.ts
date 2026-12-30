import { createHash } from "node:crypto"
import { constants } from "node:fs"
import * as fs from "node:fs/promises"
import path from "node:path"

export type OctoDesignPreview = {
  id: string
  sessionID: string
  name: string
  path: string
  scope: "session" | "project"
  kind: "html"
}

type Request = {
  directory: string
  sessionID: string
  messageID: string
  scope: OctoDesignPreview["scope"]
  input: Record<string, unknown>
  text: string
}

export class OctoDesignImportError extends Error {
  constructor(readonly code: "missing_entry" | "copy_failed") {
    super(code === "missing_entry" ? "未找到唯一可预览的设计页面" : "无法创建本次设计的预览副本")
    this.name = "OctoDesignImportError"
  }
}

const invalid = () => new OctoDesignImportError("copy_failed")
const missing = () => new OctoDesignImportError("missing_entry")
const marker = ".octo-d2c.json"
const htmlEntry = "index.html"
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

function requestCode(req: Request) {
  const input = typeof req.input.input === "string" ? req.input.input.trim() : ""
  const task = typeof req.input.task === "string" ? req.input.task.trim() : ""
  if (req.input.file || (task && input)) return undefined
  const key = (id: string) => digest([req.directory, req.scope, req.sessionID, req.messageID, id])
  const now = Date.now()
  for (const [id, entry] of pending) if (entry.expires < now) pending.delete(id)
  if (task) return pending.get(key(task))?.code
  const code = inputCode(input)
  if (!code) return undefined
  const id = matchTask(req.input, code, req.text)
  if (!id) return code
  if (pending.size >= 256) pending.delete(pending.keys().next().value!)
  pending.set(key(id), { code, expires: now + 30 * 60_000 })
  return undefined
}

function relativeFile(source: string, file: string) {
  if (!file || !path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) throw invalid()
  const rel = path.relative(source, file)
  if (!rel || path.isAbsolute(rel) || rel.split(path.sep).some((part) => part === ".." || /[\\:\0]/.test(part))) {
    throw invalid()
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
  if (!count || !list || list.length !== count) throw missing()
  return [...new Set(list.map((line) => relativeFile(source, /^- `([^`]+)`\s*$/.exec(line)?.[1] ?? "")))]
}

async function stat(file: string) {
  const info = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!info) return undefined
  if (!info.isDirectory() && !(info.isFile() && info.nlink === 1)) throw invalid()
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
function convertedFiles(text: string, source: string) {
  const name = /^\|[ \t]*源文件[ \t]*\|[ \t]*`([^`\n]+)`[ \t]*\|/m.exec(text)?.[1]
  const written = /^> 文件已写入 \.octo\/([^\n]+)\/ 目录/m.exec(text)?.[1]
  if (name && written && name !== written) return undefined
  const folder = written ?? name
  if (!folder) return undefined
  if (excluded(folder) || folder === "assets" || /[\\/:\0]/.test(folder)) throw invalid()
  const output = text.split(/^输出文件(?:（最多显示 \d+ 条）)?[：:]?[ \t]*\n/m, 2)[1]?.split("\n\n", 1)[0]
  if (!output) return undefined
  const files = new Set<string>()
  const page = path.join(source, folder)
  for (const line of output.split("\n")) {
    const file = /^- `([^`]+)`(?: \([^()]*\))?[ \t]*$/.exec(line)?.[1]
    if (!file) break
    const rel = relativeFile(page, path.isAbsolute(file) ? file : page + path.sep + file)
    files.add(path.join(folder, rel))
  }
  if (!files.has(path.join(folder, htmlEntry))) throw missing()
  return [...files]
}

function designResultKind(text: string) {
  const title = text.trimStart().split("\n", 1)[0].trimEnd()
  if (title === "# 设计稿下载完成（分享口令模式）") return "share"
  if (title === "# 设计稿下载完成（DesignGit 分享链接）") return "designgit"
  if (title === "# 设计稿处理完成") return "converted"
  if (title === "# 设计稿下载完成" || title === "# 下载完成") return "download"
  return undefined
}

// 不以标题或正文中任意出现的 index.html 作为下载证据。先绑定返回来源，再按该格式读取本次文件清单。
function resultFiles(req: Request, code: string) {
  const text = req.text.trimStart().replaceAll("\r\n", "\n").split(/\n# /, 1)[0]
  const pages = Number(/^\|[ \t]*页面数[ \t]*\|[ \t]*(\d+)[ \t]*\|/m.exec(text)?.[1])
  if (pages > 1) return undefined
  const kind = designResultKind(text)
  if (!kind) return undefined
  const origin = /^\|[ \t]*来源[ \t]*\|[ \t]*([^|\n]+)\|/m.exec(text)?.[1].trim()
  if (!origin) return undefined
  const source = path.join(req.directory, ".octo")
  const shareCode = /^分享口令\s+([\w-]{8})(?=[（(\s]|$)/.exec(origin)?.[1]
  const designGit = /^DesignGit 分享码 \(sc=(_[a-zA-Z0-9]{16})\)$/.exec(origin)?.[1]
  if (kind === "share" || kind === "designgit") {
    if ((kind === "share" ? shareCode : designGit) !== code) return undefined
    return manifest(text, path.join(source, code)).map((file) => path.join(code, file))
  }
  if ((/^fileKey[：:]?\s+([\w-]+)$/.exec(origin)?.[1] ?? designGit) !== code) return undefined
  if (kind === "converted") return convertedFiles(text, source)

  // 仅下载 DSL 的结果，以及列出整个 .octo 的“目录中的文件”，均不能证明同目录的旧 HTML 属于本次请求。
  const saved = /^\|[ \t]*保存路径[ \t]*\|[ \t]*`([^`\n]+)`[ \t]*\|/m.exec(text)?.[1]
  if (/^保存的文件：/m.test(text)) return manifest(text, source)
  if (saved && path.basename(saved) === htmlEntry) return [relativeFile(source, saved)]
  return undefined
}

async function copyPage(page: string, files: string[], stage: string) {
  await fs.copyFile(path.join(page, htmlEntry), path.join(stage, htmlEntry), constants.COPYFILE_EXCL)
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

async function preview(req: Request, code: string) {
  const files = resultFiles(req, code)
  if (!files) return undefined
  const entries = files.filter(
    (file) =>
      path.basename(file) === htmlEntry &&
      !file.split(path.sep).some((part) => part === "assets" || excluded(part)),
  )
  if (entries.length !== 1) throw missing()
  const relative = path.dirname(entries[0])
  const root = await fs.realpath(req.directory)
  const page = await directory(root, [".octo", ...(relative === "." ? [] : relative.split(path.sep))])
  const info = await stat(path.join(page, htmlEntry))
  if (!info?.isFile() || !info.size) throw missing()
  const id = digest([req.sessionID, req.messageID, code]).slice(0, 12)
  const title = path
    .basename(page)
    .replace(new RegExp(code, "ig"), "")
    .replace(/[\\/:*?"<>|#%\p{Cc}]/gu, "_")
  const original =
    Array.from(title)
      .slice(0, 48)
      .join("")
      .replace(/^[.\s]+|[.\s]+$/g, "") || "设计预览"
  const sid = req.sessionID
  const project = req.scope === "project"
  const output = await directory(root, project ? ["output"] : [".octo", sid, "outputs"], true)
  // 项目文件面板的 sanitizePath 会拒绝包含 ~ 或连续点的路径。
  const name = project ? original.replace(/^(?:D2C_[.\s]*)+/i, "").replace(/~|\.{2,}/g, "_") || "设计预览" : original
  const base = project ? `D2C_${name}` : `${name}-${id}`
  const result = (folder: string, pageName = name): OctoDesignPreview => ({
    id,
    name: pageName,
    sessionID: sid,
    scope: req.scope,
    path: project ? `output/${folder}/${htmlEntry}` : `${folder}/${htmlEntry}`,
    kind: "html",
  })
  const tag = JSON.stringify({ sessionID: sid, id, kind: "html" })
  const matches = async (folder: string) => {
    const target = path.join(output, folder)
    if (!(await stat(target))?.isDirectory()) return false
    const file = path.join(target, marker)
    const info = await stat(file)
    if (!info?.isFile() || info.size !== tag.length || (await fs.readFile(file, "utf8")) !== tag) return false
    if (!(await stat(path.join(target, htmlEntry)))?.isFile()) throw invalid()
    return true
  }
  const occupied = new Set<string>()
  if (project) {
    const prefix = sid.length >= 16 ? sid.slice(4, 16) : sid
    const legacy = `${prefix}/${original}-${id}`
    if ((await stat(path.join(output, prefix)))?.isDirectory() && (await matches(legacy))) return result(legacy, original)
    // 前一个版本可能已经被删掉，找齐同轮副本后再选空位。
    for (const entry of await fs.readdir(output, { withFileTypes: true })) {
      if (!entry.name.startsWith(base)) continue
      const suffix = entry.name.slice(base.length)
      if (suffix && !/^ \((?:[2-9]|[1-9]\d+)\)$/.test(suffix)) continue
      occupied.add(entry.name)
      if (entry.isDirectory() && (await matches(entry.name))) return result(entry.name)
    }
  } else if (await matches(base)) return result(base)
  // 同一轮的重试、重复轮询甚至并发返回都只发布一个副本。先在同一文件系统内完成复制再原子改名。
  const stage = await fs.mkdtemp(path.join(output, ".octo-import-"))
  try {
    await copyPage(
      page,
      files.map((file) => path.relative(relative, file)),
      stage,
    )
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
      if (!project) throw invalid()
    }
  } finally {
    await fs.rm(stage, { force: true, recursive: true })
  }
}

export async function importOctoDesign(req: Request): Promise<OctoDesignPreview | undefined> {
  if (!path.isAbsolute(req.directory) || !/^ses_[\w-]+$/.test(req.sessionID) || !req.messageID) return undefined
  if (
    req.input.projectRoot !== undefined &&
    (typeof req.input.projectRoot !== "string" ||
      !path.isAbsolute(req.input.projectRoot) ||
      path.relative(req.directory, req.input.projectRoot.trim()))
  )
    return undefined
  const code = requestCode(req)
  if (!code) return undefined
  return preview(req, code).catch((error) => {
    throw error instanceof OctoDesignImportError ? error : invalid()
  })
}

export * as OctoDesignImport from "./octo-design-import"
