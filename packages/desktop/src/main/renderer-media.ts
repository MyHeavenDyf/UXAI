import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { extname } from "node:path"
import { Readable } from "node:stream"

const mediaTypes: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
}

export async function rendererMediaResponse(request: Request, file: string) {
  const mime = mediaTypes[extname(file).toLowerCase()]
  if (!mime) return

  const info = await stat(file).catch(() => undefined)
  if (!info?.isFile()) return new Response("Not found", { status: 404 })

  const headers = new Headers({
    "Content-Type": mime,
    "Content-Length": String(info.size),
    "Accept-Ranges": "bytes",
  })
  // HEAD 忽略 Range；不支持的多段或格式错误请求按完整响应处理。
  const range = request.method === "GET" ? /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range") ?? "") : null
  const partial = range && (range[1] || range[2]) ? range : null
  const start = partial ? (partial[1] ? Number(partial[1]) : Math.max(0, info.size - Number(partial[2]))) : 0
  const end = partial?.[1] && partial[2] ? Math.min(Number(partial[2]), info.size - 1) : info.size - 1

  if (partial && (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= info.size)) {
    headers.set("Content-Range", `bytes */${info.size}`)
    headers.set("Content-Length", "0")
    return new Response(null, { status: 416, headers })
  }

  if (partial) {
    headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`)
    headers.set("Content-Length", String(end - start + 1))
  }

  // Electron 的 fs 支持读取 app.asar 内文件；只流式读取请求的字节范围。
  return new Response(
    request.method === "HEAD" || info.size === 0
      ? null
      : (Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>),
    { status: partial ? 206 : 200, headers },
  )
}
