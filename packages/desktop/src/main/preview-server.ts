import { createReadStream } from "node:fs"
import { realpath, stat } from "node:fs/promises"
import http from "node:http"
import { dirname, extname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

import { app } from "electron"

import { previewAllowedOrigin } from "./preview-cors"

const root = dirname(fileURLToPath(import.meta.url))
const PREVIEW_PORT = 51856

export function previewDistDir() {
  return app.isPackaged ? join(process.resourcesPath, "previewdist") : join(root, "../../../previewdist")
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".eot": "application/vnd.ms-fontobject",
  ".map": "application/json",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
}

let uploadsDir: string | null = null

export function setUploadsDir(dir: string) {
  uploadsDir = dir
}

export function getUploadsDir() {
  return uploadsDir
}

export function startPreviewServer() {
  const dir = previewDistDir()

  const server = http.createServer(async (req, res) => {
    // R-154: never answer with `*` — the server also serves `/history/**`
    // (the operator's uploaded files), which any site could read from loopback.
    const allowedOrigin = previewAllowedOrigin(req.headers.origin)
    if (allowedOrigin) {
      res.setHeader("Access-Control-Allow-Origin", allowedOrigin)
      res.setHeader("Vary", "Origin")
    }
    res.setHeader("Access-Control-Allow-Headers", "*")

    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname)
    } catch {
      res.writeHead(400)
      res.end("Bad request")
      return
    }

    if (uploadsDir && pathname.startsWith("/history/")) {
      const filename = pathname.slice("/history/".length)
      if (!filename || filename.includes("..")) {
        res.writeHead(403)
        res.end("Forbidden")
        return
      }
      // M12-2-7: a symlink inside the uploads directory must not read outside it.
      const rootReal = await realpath(uploadsDir).catch(() => null)
      const fileReal = await realpath(resolve(uploadsDir, filename)).catch(() => null)
      if (rootReal === null || fileReal === null || (fileReal !== rootReal && !fileReal.startsWith(rootReal + sep))) {
        res.writeHead(403)
        res.end("Forbidden")
        return
      }
      const found = await stat(fileReal).then(() => true).catch(() => false)
      if (!found) {
        res.writeHead(404)
        res.end("Not found")
        return
      }
      res.writeHead(200, { "Content-Type": MIME[extname(fileReal)] ?? "application/octet-stream" })
      createReadStream(fileReal).pipe(res)
      return
    }

    const candidate = join(dir, pathname === "/" ? "index.html" : pathname)

    if (relative(dir, candidate).startsWith("..")) {
      res.writeHead(403)
      res.end("Forbidden")
      return
    }

    const found = await stat(candidate).then(() => true).catch(() => false)
    const file = found ? candidate : join(dir, "index.html")
    const exists = found || (await stat(file).then(() => true).catch(() => false))
    if (!exists) {
      res.writeHead(404)
      res.end("Not found")
      return
    }

    res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream" })
    createReadStream(file).pipe(res)
  })

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.warn(`[preview-server] port ${PREVIEW_PORT} already in use, skipping (external server may be running)`)
      return
    }
    console.error("[preview-server] failed to start:", err)
  })

  server.listen(PREVIEW_PORT, "127.0.0.1")
  return server
}
