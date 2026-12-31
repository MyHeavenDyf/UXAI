import { lstat, open, realpath } from "node:fs/promises"
import path from "node:path"
import { Readable } from "node:stream"
import { base64Decode } from "@opencode-ai/core/util/encode"
import { ProjectTable } from "@/project/project.sql"
import { OctoDesignImport } from "@/session/octo-design-import"
import { SessionTable } from "@/session/session.sql"
import { issuePreviewTicket, previewTicketPath } from "@/server/shared/design-preview-ticket"
import { Database, sql } from "@/storage/db"
import {
  decodeHtmlBytes,
  injectEditBridge,
  injectEditBridgeStyle,
  injectInspectStyleBridge,
  injectPickerBridge,
  injectSandboxShim,
} from "@opencode-ai/core/bridge-scripts"
import { getMime } from "./artifact-shared"

// A query string on the entry document is lost as soon as the browser resolves
// ./assets/… or a stylesheet's ../fonts/… . Keep the import identity in the URL.
const base = "/artifact/d2c/"
export const route = `${base}*` as const

const bridges = [injectSandboxShim, injectEditBridgeStyle, injectEditBridge, injectInspectStyleBridge, injectPickerBridge]
const extraMime: Record<string, string> = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".mjs": "application/javascript",
  ".ogg": "audio/ogg",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
}

function owner(key: string) {
  if (!/^ses_[\w-]+$/.test(key)) return undefined
  return Database.use((db) =>
    db
      .select({ id: SessionTable.id, directory: SessionTable.directory })
      .from(SessionTable)
      .where(sql`${SessionTable.id} = ${key}`)
      .get(),
  )
}

// A registered project can outlive all of its sessions.
async function outputDirectory(key: string) {
  const dir = base64Decode(key)
  if (!path.isAbsolute(dir)) return undefined
  const root = path.resolve(dir)
  const registered = Database.use(
    (db) =>
      db
        .select({ dir: SessionTable.directory })
        .from(SessionTable)
        .where(sql`${SessionTable.directory} = ${root}`)
        .get() ??
      db
        .select({ dir: ProjectTable.worktree })
        .from(ProjectTable)
        .where(sql`${ProjectTable.worktree} = ${root} AND ${ProjectTable.vcs} = 'git'`)
        .get(),
  )?.dir
  if (registered) return registered
  // Unknown URLs only probe our private registry, never an arbitrary path.
  const grant = await lstat(OctoDesignImport.workspaceRegistration(root))
  return grant.isDirectory() ? root : undefined
}

async function openRegular(file: string) {
  // Only a missing entry is unmarked. Invalid links and failed opens must never opt out of the sandbox.
  const stat = await lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!stat) return null
  if (!stat.isFile() || stat.nlink !== 1 || (await realpath(file)) !== file) return undefined
  // Never follow a file swapped out between validation and opening it.
  const handle = await open(file, "r")
  const current = await handle.stat().catch(() => undefined)
  if (current && current.dev === stat.dev && current.ino === stat.ino && current.nlink === 1) return handle
  await handle.close()
  return undefined
}

async function readPreview(url: string, range?: string, authorization?: string) {
  const request = new URL(url, "http://localhost")
  const pathname = previewTicketPath(request) ?? request.pathname
  const { searchParams } = request
  if (!pathname.startsWith(base)) return undefined
  const [scope, key, folder, ...parts] = pathname.slice(base.length).split("/").map(decodeURIComponent)
  if (scope !== "session" && scope !== "output") return undefined
  if (!parts.length || [folder, ...parts].some((p) => !p || /^\.|[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(p))) return undefined
  if (!/^D2C_.{1,48}(?: \((?:[2-9]|[1-9]\d+)\))?$/u.test(folder)) return undefined
  const name = parts.join("/")
  const html = name === OctoDesignImport.htmlEntry
  const check = searchParams.get("check") === "1" && html
  if (!html && !OctoDesignImport.isResource(name)) return undefined

  const output = scope === "output"
  const session = output ? undefined : owner(key)
  const directory = output ? await outputDirectory(key) : session?.directory
  if (!directory) return undefined
  const parent = output ? ["output"] : [".octo", key, "outputs"]
  const workspace = await realpath(directory)
  const desktop = searchParams.get("desktop")
  if (desktop !== null) {
    const local = base64Decode(desktop)
    if (!path.isAbsolute(local) || path.relative(workspace, await realpath(local))) return undefined
  }
  const root = path.join(workspace, ...parent, folder)
  await using marker = await openRegular(path.join(root, OctoDesignImport.marker))
  if (marker === undefined || (marker === null && !check)) return undefined
  if (marker) {
    const info = JSON.parse(await marker.readFile("utf8"))
    if (info.kind !== "html" || typeof info.id !== "string" || !/^[a-f0-9]{12}$/.test(info.id)) return undefined
    if (typeof info.sessionID !== "string" || !/^ses_[\w-]+$/.test(info.sessionID)) return undefined
    if (session) {
      if (info.workspace !== undefined || info.sessionID !== session.id) return undefined
    } else if (info.workspace !== undefined) {
      if (info.workspace !== OctoDesignImport.workspaceKey(workspace)) return undefined
    } else if (owner(info.sessionID)?.directory !== directory) return undefined // Older project markers lack a workspace key.
  }
  const mime = extraMime[path.extname(name).toLowerCase()] ?? getMime(name)
  const headers = {
    "Content-Type": html ? "text/html; charset=utf-8" : mime,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox allow-scripts; base-uri 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; " +
      "form-action 'none'; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'",
    // Web fonts and modules loaded by the sandbox have an opaque origin.
    ...(mime.startsWith("font/") || mime === "application/javascript" ? { "Access-Control-Allow-Origin": "null" } : {}),
  }
  const handle = await openRegular(path.join(root, name))
  if (!handle) return undefined
  let streaming = false
  try {
    if (check) {
      const ticket = marker && desktop === null && authorization ? issuePreviewTicket(pathname, authorization) : undefined
      return Response.json({ kind: marker ? "design" : "plain", ticket }, { headers: { "Cache-Control": "no-store" } })
    }
    if (/^(?:audio|video)\//.test(mime)) {
      const { size } = await handle.stat()
      const spec = /^bytes=(\d*)-(\d*)$/i.exec(range ?? "")
      const part = spec && (spec[1] || spec[2]) ? spec : null
      const start = part ? (part[1] ? Number(part[1]) : Math.max(0, size - Number(part[2]))) : 0
      const end = part?.[1] && part[2] ? Math.min(Number(part[2]), size - 1) : size - 1
      if (part && (start > end || start >= size))
        return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } })
      // Stream the verified descriptor, never reopen the path after validation.
      const body = size ? (Readable.toWeb(handle.createReadStream({ start, end })) as unknown as BodyInit) : null
      const response = new Response(body, {
        status: part ? 206 : 200,
        headers: {
          ...headers,
          "Accept-Ranges": "bytes",
          "Content-Length": String(end - start + 1),
          ...(part && { "Content-Range": `bytes ${start}-${end}/${size}` }),
        },
      })
      streaming = body !== null
      return response
    }
    const bytes = await handle.readFile()
    // Electron adds its own editing bridges to the validated document.
    const body = html
      ? (desktop === null ? bridges : []).reduce((doc, inject) => inject(doc), decodeHtmlBytes(bytes))
      : new Uint8Array(bytes)
    return new Response(body, { headers })
  } finally {
    if (!streaming) await handle.close()
  }
}

export async function serve(url: string, range?: string, authorization?: string) {
  return (await readPreview(url, range, authorization).catch(() => undefined)) ?? new Response(null, { status: 404 })
}

export * as DesignPreview from "./design-preview"
