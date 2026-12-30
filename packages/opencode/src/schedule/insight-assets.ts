import { constants } from "node:fs"
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import path from "node:path"
import { Parser } from "htmlparser2"
import { decodeHtmlBytes } from "@opencode-ai/core/bridge-scripts/encoding"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { resolveOutputType } from "@/tracking/output-type"

// 只跟随渲染依赖，不扫描普通超链接、正文或目录中的其他文件。
function references(file: string, content: string) {
  const refs: string[] = []
  function styles(text: string) {
    for (const match of text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)|@import\s+["']([^"']+)["']/gi))
      refs.push(match[1] ?? match[2])
  }
  function scripts(text: string) {
    for (const match of text.matchAll(/(?:\bimport\s*(?:\(\s*)?|\bfrom\s+|new\s+URL\(\s*)["'](\.{1,2}\/[^"']+)["']/g))
      refs.push(match[1])
  }
  if (/\.css$/i.test(file)) styles(content)
  else if (/\.m?js$/i.test(file)) scripts(content)
  else {
    if (resolveOutputType(file) === "markdown") {
      for (const match of content.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))/g)) refs.push(match[1] ?? match[2])
    }
    let inline: ((text: string) => void) | undefined
    const parser = new Parser({
      onopentag(tag, attrs) {
        if (tag === "style") inline = styles
        if (tag === "script") inline = scripts
        if (tag === "base" && attrs.href && attrs.href !== "./") throw new Error("Custom report base")
        if (["img", "video", "audio", "script", "source"].includes(tag) && attrs.src) refs.push(attrs.src)
        if (tag === "video" && attrs.poster) refs.push(attrs.poster)
        if (tag === "link" && /\bstylesheet\b/i.test(attrs.rel) && attrs.href) refs.push(attrs.href)
        if ((tag === "img" || tag === "source") && attrs.srcset) {
          for (const item of attrs.srcset.matchAll(/(?:^|,)\s*(data:\S+|[^\s,]+)/gi)) refs.push(item[1])
        }
        if (attrs.style) styles(attrs.style)
      },
      ontext(text) {
        inline?.(text)
      },
      onclosetag(tag) {
        if (tag === "style" || tag === "script") inline = undefined
      },
    })
    parser.end(content)
  }
  return refs
}

// 同名报告可能依赖不同版本的资源，整套副本使用独立目录。所有依赖校验通过后才写盘。
export async function copyReportBundle(source: string, outputs: string, stem: string) {
  const root = path.dirname(source)
  const files = new Set([source])
  for (const file of files) {
    if (file !== source && !/\.(?:css|m?js)$/i.test(file)) continue
    const bytes = await readFile(file)
    const text = resolveOutputType(file) === "html" ? decodeHtmlBytes(bytes) : bytes.toString("utf8")
    for (const raw of references(file, text)) {
      const ref = raw.trim().split(/[?#]/, 1)[0]
      if (!ref || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(ref)) continue
      const name = decodeURIComponent(ref).replaceAll("\\", "/")
      const asset = path.resolve(path.dirname(file), name)
      if (files.has(asset)) continue
      if (
        path.isAbsolute(name) ||
        name.includes(":") ||
        !AppFileSystem.contains(root, asset) ||
        path
          .relative(root, asset)
          .split(path.sep)
          .some((part) => part.startsWith(".")) ||
        !/\.(?:css|m?js|png|jpe?g|gif|webp|svg|avif|ico|woff2?|ttf|otf|mp3|mp4|webm|ogg|wav)$/i.test(asset)
      )
        throw new Error("Unsupported report dependency")
      const info = await lstat(asset)
      if (!info.isFile() || info.nlink !== 1 || path.relative(asset, await realpath(asset)))
        throw new Error("Invalid report dependency")
      files.add(asset)
    }
  }
  if (files.size === 1) return
  const folder = await mkdtemp(path.join(outputs, stem + "-"))
  const entry = path.join(folder, stem + path.extname(source))
  try {
    for (const file of files) {
      if (file === source) continue
      const target = path.join(folder, path.relative(root, file))
      await mkdir(path.dirname(target), { recursive: true })
      await copyFile(file, target, constants.COPYFILE_EXCL)
    }
    await copyFile(source, entry, constants.COPYFILE_EXCL)
    return entry
  } catch (error) {
    await rm(folder, { recursive: true, force: true })
    throw error
  }
}
