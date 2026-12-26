import { decodeHtmlBytes } from "@opencode-ai/core/bridge-scripts"
import JSZip from "jszip"
import { octoWarn } from "@/utils/octo-log"
import { enqueueArchiveTask, uploadZipPackage, waitArchiveProcessed } from "../../make/utils/auto-archive"
import { cleanBridgeContent } from "../../make/utils/bridge-cleaner"
import { createIndexHtmlZip } from "../../make/utils/html-assets-zip"
import { basename, dirname } from "../../make/utils/references"
import { getDesktopApi } from "../lib/electron-api"
import { resolveOutputType } from "./output-type"
import { OCTO_ROOT } from "./worktree-layout"

/** 只按文件名判定，远程 MIME 或卡片类型不能覆盖实际文件扩展名。 */
export function isAssistantArtifact(name: string) {
  const type = resolveOutputType(name)
  return type === "html" || type === "markdown"
}

function inside(root: string, filePath: string) {
  const path = filePath.replace(/\\/g, "/")
  const windows = /^[a-z]:\//i.test(root) || root.startsWith("//")
  if (windows ? !path.toLowerCase().startsWith(root.toLowerCase()) : !path.startsWith(root)) return false
  return path.slice(root.length).split("/").every(part => part && part !== "." && part !== ".." && !part.includes(":"))
}

export function isSessionOutput(directory: string, sessionID: string, filePath: string) {
  const dir = directory.replace(/\\/g, "/")
  if (!/^(?:[a-z]:)?\//i.test(dir) || !sessionID || /[\\/]/.test(sessionID) || sessionID === "." || sessionID === "..") return false
  return inside([dir.replace(/\/+$/, ""), OCTO_ROOT, sessionID, "outputs", ""].join("/"), filePath)
}

type ArchiveInput = {
  directory: string
  sessionID: string
  sessionTitle: string
  filePath: string
  active: () => boolean
  signal?: AbortSignal
}

async function buildZip(filePath: string) {
  const api = getDesktopApi()
  const read = api?.readFileBuffer
  if (!read) return
  if (api.statFile) {
    const stat = await api.statFile(filePath)
    if (!stat?.size || stat.size > 1.8 * 1024 ** 3) return
  }
  const buffer = await read(filePath)
  if (!buffer?.byteLength) return
  const bytes = new Uint8Array(buffer)
  if (resolveOutputType(filePath) === "markdown") {
    // 云端按根目录 index.html 打开。保留原 Markdown，预览按纯文本转义，避免执行内嵌 HTML。
    const pre = document.createElement("pre")
    pre.style.whiteSpace = "pre-wrap"
    pre.style.overflowWrap = "anywhere"
    pre.textContent = new TextDecoder().decode(bytes)
    const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">${pre.outerHTML}`
    return new JSZip().file("index.html", html).file(basename(filePath), bytes).generateAsync({ type: "blob" })
  }
  const root = dirname(filePath) + "/"
  return createIndexHtmlZip({
    displayOnly: true,
    htmlContent: cleanBridgeContent(decodeHtmlBytes(bytes)),
    htmlFilePath: filePath,
    readFileBuffer: async path => inside(root, path) &&
      /\.(?:css|js|mjs|png|jpe?g|gif|webp|svg|avif|ico|woff2?|ttf|otf|mp3|mp4|webm|ogg|wav)$/i.test(path)
      ? read(path) : null,
  })
}

export async function archiveAssistantArtifact(input: ArchiveInput): Promise<string | undefined> {
  if (!isAssistantArtifact(input.filePath) || !isSessionOutput(input.directory, input.sessionID, input.filePath)) return
  const active = () => !input.signal?.aborted && input.active()
  const upload = async () => {
    if (!active()) return
    const zipBlob = await buildZip(input.filePath)
    if (!zipBlob || !active()) return
    const pageName = basename(input.filePath)
    const result = await uploadZipPackage({
      name: pageName.replace(/\.[^.]+$/, ".zip"),
      pageName,
      sessionTitle: input.sessionTitle,
      zipBlob,
    })
    if (result.success) return result.id
    octoWarn("[insight] 个人助手归档上传失败", result.message)
  }
  // 仅打包和上传占队列位。直接复用解压轮询，避免 Design 切页时暂停或恢复 Insight 的任务。
  const id = await new Promise<number | undefined>((resolve, reject) => {
    enqueueArchiveTask(() => upload().then(resolve, reject))
  })
  if (id === undefined || !active()) return
  const result = await waitArchiveProcessed(id, input.signal)
  if (!active()) return
  if (result.success) return result.path
  octoWarn("[insight] 个人助手归档处理失败", result.message)
}
