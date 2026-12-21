import { decodeHtmlBytes } from "@opencode-ai/core/bridge-scripts"
import { getUiplusToken } from "@/utils/uiplus-token"
import { cleanBridgeContent } from "../../make/utils/bridge-cleaner"
import { createIndexHtmlZip } from "../../make/utils/html-assets-zip"
import { basename, dirname } from "../../make/utils/references"
import { tabLocalPath, type ResultTab } from "../components/result-viewer/tab-store"
import { getDesktopApi } from "../lib/electron-api"
import { extOf } from "./output-type"
import { OCTO_ROOT } from "./worktree-layout"

export type ShareTarget = { type: ResultTab["type"]; filePath: string; fileName: string }

function inside(root: string, path: string) {
  const windows = /^[a-z]:\//i.test(root) || root.startsWith("//")
  if (windows ? !path.toLowerCase().startsWith(root.toLowerCase()) : !path.startsWith(root)) return false
  return path.slice(root.length).split("/").every(part => part && part !== "." && part !== "..")
}

// 文件管理的「上传文件」也会打开普通页签，不能只根据 fromAttachment 判断。
export function shareTarget(tab: ResultTab, directory: string, sessionId?: string): ShareTarget | undefined {
  if (!directory || !sessionId || tab.fromAttachment || tab.source === "inline") return
  const filePath = tabLocalPath(tab)
  if (!filePath) return
  const path = filePath.replace(/\\/g, "/")
  const root = [directory.replace(/\\/g, "/").replace(/\/+$/, ""), OCTO_ROOT, sessionId, "outputs", ""].join("/")
  if (!inside(root, path) || extOf(path) === "exe") return
  return { type: tab.type, filePath, fileName: basename(path) }
}

export async function createShareLink(target: ShareTarget) {
  const token = getUiplusToken()?.trim()
  if (!token) throw new Error("请登录后分享")
  const api = getDesktopApi()
  const read = api?.readFileBuffer
  if (!read) throw new Error("当前环境无法读取交付件")
  if (api?.statFile) {
    const stat = await api.statFile(target.filePath)
    if (!stat) throw new Error("文件不存在或无法读取，请刷新后重试")
    if (!stat.size) throw new Error("文件为空，无法分享")
    // 分享 ZIP 需要整份读入内存，超过桌面端 IPC 的安全读取范围时提前拦截。
    if (stat.size > 1.8 * 1024 ** 3) throw new Error("文件过大，暂不支持分享")
  }

  const share = await import("../../make/utils/share-utils")
  // 只取已保存的文件，读取失败时不回退到旧的预览缓存。HTML 依赖限于入口目录。
  const buildHtml = async () => {
    const buffer = await read(target.filePath)
    if (!buffer?.byteLength) throw new Error("无法读取 HTML 交付件")
    const htmlContent = cleanBridgeContent(share.extractShareHtml(decodeHtmlBytes(new Uint8Array(buffer))))
    if (!htmlContent) throw new Error("HTML 内容为空，无法分享")
    const root = dirname(target.filePath) + "/"
    return createIndexHtmlZip({
      htmlContent,
      htmlFilePath: target.filePath,
      readFileBuffer: async path => inside(root, path) ? read(path) : null,
    })
  }
  const zip = target.type === "html" ? await buildHtml() : await share.buildShareZip({ ...target, content: "" })
  if (getUiplusToken()?.trim() !== token) throw new Error("登录状态已变化，请重新分享")
  const result = await share.uploadShareZip(zip, target.fileName)
  return share.buildShareLink(result.uniqueId, target.fileName)
}
