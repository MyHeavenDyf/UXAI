import { lstat, open, realpath } from "node:fs/promises"
import path from "node:path"
import { base64Decode } from "@opencode-ai/core/util/encode"
import { ProjectTable } from "@/project/project.sql"
import { OctoDesignImport } from "@/session/octo-design-import"
import { SessionTable } from "@/session/session.sql"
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
function outputDirectory(key: string) {
  const dir = base64Decode(key)
  if (!path.isAbsolute(dir)) return undefined
  const root = path.resolve(dir)
  return Database.use(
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
}

async function readRegular(file: string, check = false) {
  // Only a missing entry is unmarked. Invalid links and failed opens must never opt out of the sandbox.
  const stat = await lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!stat) return null
  if (!stat.isFile() || stat.nlink !== 1 || (await realpath(file)) !== file) return undefined
  // Never follow a file swapped out between validation and opening it.
  const handle = await open(file, "r")
  try {
    const current = await handle.stat()
    if (current.dev !== stat.dev || current.ino !== stat.ino || current.nlink !== 1) return undefined
    return check ? Buffer.alloc(0) : await handle.readFile()
  } finally {
    await handle.close()
  }
}

async function readPreview(url: string) {
  const { pathname, searchParams } = new URL(url, "http://localhost")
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
  const directory = output ? outputDirectory(key) : session?.directory
  if (!directory) return undefined
  const parent = output ? ["output"] : [".octo", key, "outputs"]
  const workspace = await realpath(directory)
  const desktop = searchParams.get("desktop")
  if (desktop !== null) {
    const local = base64Decode(desktop)
    if (!path.isAbsolute(local) || path.relative(workspace, await realpath(local))) return undefined
  }
  const root = path.join(workspace, ...parent, folder)
  const marker = await readRegular(path.join(root, OctoDesignImport.marker))
  if (marker === undefined || (marker === null && !check)) return undefined
  if (marker) {
    const info = JSON.parse(marker.toString("utf8"))
    if (info.kind !== "html" || typeof info.id !== "string" || !/^[a-f0-9]{12}$/.test(info.id)) return undefined
    if (typeof info.sessionID !== "string" || !/^ses_[\w-]+$/.test(info.sessionID)) return undefined
    if (session) {
      if (info.workspace !== undefined || info.sessionID !== session.id) return undefined
    } else if (info.workspace !== undefined) {
      if (info.workspace !== OctoDesignImport.workspaceKey(workspace)) return undefined
    } else if (owner(info.sessionID)?.directory !== directory) return undefined // Older project markers lack a workspace key.
  }
  const bytes = await readRegular(path.join(root, name), check)
  if (!bytes) return undefined
  if (check) return Response.json({ kind: marker ? "design" : "plain" }, { headers: { "Cache-Control": "no-store" } })
  const mime = extraMime[path.extname(name).toLowerCase()] ?? getMime(name)
  // Electron adds its own editing bridges to the validated document.
  const body = html
    ? (desktop === null ? bridges : []).reduce((doc, inject) => inject(doc), decodeHtmlBytes(bytes))
    : new Uint8Array(bytes)
  return new Response(body, {
    headers: {
      "Content-Type": html ? "text/html; charset=utf-8" : mime,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox allow-scripts; base-uri 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'",
      // Web fonts and modules loaded by the sandbox have an opaque origin.
      ...(mime.startsWith("font/") || mime === "application/javascript" ? { "Access-Control-Allow-Origin": "null" } : {}),
    },
  })
}

export async function serve(url: string) {
  return (await readPreview(url).catch(() => undefined)) ?? new Response(null, { status: 404 })
}

export * as DesignPreview from "./design-preview"
