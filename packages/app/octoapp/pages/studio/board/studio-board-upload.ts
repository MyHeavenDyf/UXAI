import { BoardUploadedImage } from "@opencode-ai/core/studio-board"

export async function boardAssetImageFile(blob: Blob, url: string) {
  const source = new URL(url, "http://localhost")
  const path = /^(data|blob):$/.test(source.protocol) ? "素材"
    : source.pathname === "/artifact/serve" && source.searchParams.has("path") ? source.searchParams.get("path")!
    : source.pathname
  const name = (() => {
    // Query parameters are already decoded; literal percent signs in old names must survive.
    const filename = path.replaceAll("\\", "/").split("/").pop() || "素材"
    if (source.pathname === "/artifact/serve") return filename
    try {
      return decodeURIComponent(filename)
    } catch {
      return filename
    }
  })()
  const ext = /\.([^.]+)$/.exec(name)?.[1].toLowerCase()
  const formats: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" }
  if (ext && !Object.hasOwn(formats, ext)) throw new Error("仅支持 .png、.jpg、.jpeg、.webp 格式文件。")
  const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
  const signature = String.fromCharCode(...header)
  const mime = ext ? formats[ext]
    : Object.values(formats).includes(blob.type) ? blob.type
    : signature.startsWith("\x89PNG\r\n\x1a\n") ? "image/png"
    : header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff ? "image/jpeg"
    : signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP" ? "image/webp"
    : undefined
  if (!mime) throw new Error("无法识别图片格式，仅支持 PNG、JPG 或 WebP 图片。")
  return new File([blob], name, { type: mime })
}

export async function prepareBoardImageUpload(file: File) {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error(`读取 ${file.name} 失败`))
    reader.onerror = () => reject(new Error(`读取 ${file.name} 失败`))
    reader.readAsDataURL(file)
  })
  const size = await new Promise<{ width: number; height: number }>((resolve, reject) => {
    const image = new Image()
    let settled = false
    const fail = () => {
      if (settled) return
      settled = true
      reject(new Error(`${file.name} 不是有效图片`))
    }
    image.onload = () => {
      if (settled) return
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        settled = true
        resolve({ width: image.naturalWidth, height: image.naturalHeight })
        return
      }
      // Happy DOM fires load without decoding; give data URLs a tick to expose real dimensions.
      if (image.src.startsWith("data:")) {
        setTimeout(() => {
          if (image.naturalWidth > 0 && image.naturalHeight > 0) {
            settled = true
            resolve({ width: image.naturalWidth, height: image.naturalHeight })
          } else fail()
        }, 0)
        return
      }
      fail()
    }
    image.onerror = fail
    image.src = data
  })
  return BoardUploadedImage.parse({ id: crypto.randomUUID(), name: file.name, url: data, mime: file.type, ...size })
}
