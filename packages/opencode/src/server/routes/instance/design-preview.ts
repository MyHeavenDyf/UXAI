import { lstat, open, realpath } from "node:fs/promises"
import path from "node:path"
import { base64Decode } from "@opencode-ai/core/util/encode"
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

// Older projects used the first 12 characters of the session ID in output/.
function owner(scope: string, key: string) {
  const prefix = scope === "project" && /^[\w-]{12}$/.test(key) && !key.startsWith("ses_")
  if (scope === "project" && !prefix && key?.length >= 16) return undefined
  if (!prefix && !/^ses_[\w-]+$/.test(key)) return undefined
  const rows = Database.use((db) =>
    db.select({ id: SessionTable.id, directory: SessionTable.directory })
      .from(SessionTable)
      .where(prefix ? sql`${SessionTable.id} GLOB ${"ses_" + key + "*"}` : sql`${SessionTable.id} = ${key}`)
      .limit(2)
      .all(),
  )
  return rows.length === 1 ? rows[0] : undefined
}

// The folder no longer identifies its session. Resolve only known workspaces,
// then verify the import marker against its owning session before serving files.
function outputDirectory(key: string) {
  const dir = base64Decode(key)
  if (!path.isAbsolute(dir)) return undefined
  return Database.use((db) =>
    db.select({ directory: SessionTable.directory })
      .from(SessionTable)
      .where(sql`${SessionTable.directory} = ${path.resolve(dir)}`)
      .get(),
  )?.directory
}

async function readRegular(file: string) {
  const stat = await lstat(file)
  if (!stat.isFile() || stat.nlink !== 1 || (await realpath(file)) !== file) return undefined
  // Never follow a file swapped out between validation and opening it.
  const handle = await open(file, "r")
  try {
    const current = await handle.stat()
    if (current.dev !== stat.dev || current.ino !== stat.ino || current.nlink !== 1) return undefined
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

async function readPreview(url: string) {
  const pathname = new URL(url, "http://localhost").pathname
  if (!pathname.startsWith(base)) return undefined
  const [scope, key, folder, ...parts] = pathname.slice(base.length).split("/").map(decodeURIComponent)
  if (scope !== "project" && scope !== "session" && scope !== "output") return undefined
  if (!parts.length || [folder, ...parts].some((p) => !p || /^\.|[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(p))) return undefined
  const id = folder.match(/^.{1,48}-([a-f0-9]{12})$/u)?.[1]
  if (scope === "output" ? !/^D2C_.{1,48}(?: \(\d+\))?$/u.test(folder) : !id) return undefined
  const name = parts.join("/")
  const html = name === "index.html"
  if (!html && !/\.(?:css|m?js|png|jpe?g|gif|svg|webp|avif|ico|bmp|woff2?|ttf|otf|eot|webm|mp4|mp3|ogg|wav)$/i.test(name)) return undefined

  const session = scope === "output" ? undefined : owner(scope, key)
  const directory = scope === "output" ? outputDirectory(key) : session?.directory
  if (!directory) return undefined
  const project = await realpath(directory)
  const root = scope === "session"
    ? path.join(project, ".octo", key, "outputs", folder)
    : scope === "project" ? path.join(project, "output", key, folder) : path.join(project, "output", folder)
  const marker = await readRegular(path.join(root, ".octo-d2c.json"))
  if (!marker) return undefined
  const info = JSON.parse(marker.toString("utf8"))
  if (info.kind !== "html" || typeof info.id !== "string" || !/^[a-f0-9]{12}$/.test(info.id)) return undefined
  if (session) {
    if (info.sessionID !== session.id || info.id !== id) return undefined
  } else if (typeof info.sessionID !== "string" || owner("session", info.sessionID)?.directory !== directory) return undefined
  const bytes = await readRegular(path.join(root, ...parts))
  if (!bytes) return undefined
  const mime = extraMime[path.extname(name).toLowerCase()] ?? getMime(name)
  const body = html
    ? [injectSandboxShim, injectEditBridgeStyle, injectEditBridge, injectInspectStyleBridge, injectPickerBridge]
        .reduce((doc, inject) => inject(doc), decodeHtmlBytes(bytes))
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
