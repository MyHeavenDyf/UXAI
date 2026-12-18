/**
 * Make 结果查看器「分享」：产物 ZIP 打包 + createShare 上传 + 分享链接拼接。
 *
 *  - HTML：C2D 风格扁平 ZIP（index.html 固定根目录 + htmlDir 内资源按相对路径摆放，
 *    跨父级引用丢弃）——与下载功能的 NCA 结构不同，复用 createIndexHtmlZip
 *  - 其它类型：单文件 ZIP（保持原文件名）
 *  - 上传接口契约与 Session 分享上传（OCTO_SHARE_API_URL，见
 *    packages/opencode/src/session/portable.ts）一致：
 *    multipart `file` + `description`（空串），返回 { success, content: { uniqueId }, errorMessage }
 */

import JSZip from "jszip"
import { decodeHtmlBytes } from "@opencode-ai/core/bridge-scripts"
import { getArchiveBaseUrl } from "./archive-utils"
import { createIndexHtmlZip } from "./html-assets-zip"
import { cleanBridgeContent } from "./bridge-cleaner"
import { getArtifactFilename, getDesktopApi } from "../lib/electron-api"
import { hasPageArtifactZip, getPageArtifactZip, isPageArtifactZipPending, triggerPageArtifactZip } from "../subtype-handlers/page"

export interface ShareTabInput {
  type: string
  /** 磁盘文件路径；HTML 与文件类 tab 均有，分享始终以磁盘内容为准 */
  filePath?: string
  /** tab 原始内容（无磁盘文件时兜底） */
  content: string
}

/** 分享页前缀：dev 由 packages/app/share-page-plugin.ts 拦截返回本地预览页 */
export const DEFAULT_SHARE_PAGE_URL = "https://octo.hdesign.huawei.com/design/agent/share/index.html"

/** 提取 ```html 围栏 / 完整文档（与 html-renderer 的 extractHtmlContent 行为一致） */
export function extractShareHtml(text: string): string {
  const re = /```html\s*\n([\s\S]*?)\n?```/i
  const m = text.match(re)
  if (m) return m[1].trim()
  return text.trim()
}

/** 分享文件名（含扩展名）：磁盘文件取 basename，否则用 tab 标题兜底 */
export function shareFileName(tab: ShareTabInput, title = ""): string {
  return getArtifactFilename(tab.filePath ?? "") || title
}

/** 分享链接：uniqueId + 文件名（含后缀）+ type=file */
export function buildShareLink(uniqueId: string, fileName: string): string {
  const base = ((import.meta.env.VITE_OCTO_SHARE_PAGE_URL as string | undefined) ?? "").trim() || DEFAULT_SHARE_PAGE_URL
  return `${base}?uniqueId=${encodeURIComponent(uniqueId)}&name=${encodeURIComponent(fileName)}&type=file`
}

export async function buildShareZip(tab: ShareTabInput, observedUrls: string[] = []): Promise<Blob> {
  const api = getDesktopApi()

  if (tab.type === "html") {
    // 始终以磁盘最新内容为准（与归档一致：readFileBuffer + decodeHtmlBytes），兜底 tab.content；
    // 剥离 bridge 注入后再打包，资源收集/跨父级丢弃/撞名保护交给 createIndexHtmlZip
    let htmlContent = tab.content
    if (tab.filePath && api?.readFileBuffer) {
      const buffer = await api.readFileBuffer(tab.filePath)
      if (buffer) htmlContent = decodeHtmlBytes(new Uint8Array(buffer))
    }
    htmlContent = cleanBridgeContent(extractShareHtml(htmlContent))
    return await createIndexHtmlZip({ htmlContent, htmlFilePath: tab.filePath ?? "", observedUrls })
  }

  // 其它类型：直接将文件打包成 ZIP（保持原文件名）；无磁盘文件时用内容兜底
  const zip = new JSZip()
  const name = getArtifactFilename(tab.filePath ?? "")
  if (tab.filePath && api?.readFileBuffer) {
    const buffer = await api.readFileBuffer(tab.filePath)
    if (buffer) zip.file(name || "file", new Uint8Array(buffer))
  }
  if (!Object.keys(zip.files).length) {
    if (!tab.content) throw new Error("无法获取分享内容")
    zip.file(name || "file", tab.content)
  }
  return await zip.generateAsync({ type: "blob" })
}

export interface ShareUploadResult {
  uniqueId: string
}

/**
 * page 子类型分享包：复用产物自动归档的取包链路（参照 make/index.tsx handlePageLinkArtifact）。
 *
 * pending-aware take-once 三步：缓存命中直接取走（take-once）；有 in-flight 生成挂 waiter 等；
 * 两者皆无主动 triggerPageArtifactZip 一次再等（每条路径都 resolveWaiters，waiter 必然 resolve）。
 * zip 内容 = index.page.html 同目录全部文件打包（入口改名 index.html，固定时间戳）。
 */
export async function acquirePageArtifactZip(
  filePath: string | undefined,
  sdkDirectory: string,
  sessionId?: string,
): Promise<Blob> {
  if (!sessionId) throw new Error("缺少会话 ID，无法生成 page 产物分享包")
  const hadCache = hasPageArtifactZip(sessionId)
  const zipPromise = getPageArtifactZip(sessionId)
  if (!hadCache && !isPageArtifactZipPending(sessionId)) {
    void triggerPageArtifactZip([{ subtype: "page", filePath, sessionId }], sdkDirectory, sessionId)
  }
  const zip = await zipPromise
  if (!zip) throw new Error("无法生成 page 产物分享包")
  return zip
}

/** 解析 createShare 响应；契约同 Session 分享上传接口 */
export function parseShareResponse(payload: unknown): ShareUploadResult {
  if (!payload || typeof payload !== "object") throw new Error("分享接口未返回有效 JSON，请检查接口地址及登录状态")
  const data = payload as { success?: unknown; content?: { uniqueId?: unknown } | null; errorMessage?: unknown }
  if (data.success === false) {
    const message = typeof data.errorMessage === "string" && data.errorMessage ? data.errorMessage : "未知错误"
    if (message.toLowerCase() === "unlogin") throw new Error("登录已失效或未登录，请重新登录后分享（unLogin）")
    throw new Error(`分享失败：${message}`)
  }
  if (typeof data.content?.uniqueId !== "string" || !data.content.uniqueId) throw new Error("分享接口未返回 uniqueId")
  return { uniqueId: data.content.uniqueId }
}

/** 上传分享 ZIP：POST {VITE_OCTO_BASE_URL}/main/rest.root/octoAgentServer/designAgent/createShare */
export async function uploadShareZip(zip: Blob, fileName: string): Promise<ShareUploadResult> {
  const token = localStorage.getItem("uiplusToken")?.trim()
  const form = new FormData()
  const stem = fileName.replace(/\.zip$/i, "").slice(0, 10).trim() || "share"
  form.append("file", zip, `${stem}.zip`)
  form.append("description", "")

  const res = await fetch(`${getArchiveBaseUrl()}/main/rest.root/octoAgentServer/designAgent/createShare`, {
    method: "POST",
    headers: token ? { uiplustoken: token } : {},
    body: form,
  })

  if (!res.ok) throw new Error(`分享上传失败：${res.status}`)
  return parseShareResponse(await res.json().catch(() => null))
}
