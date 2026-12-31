import type { OutputCard, OutputCardType } from "../components/insight-turn"
import { createMemo, createResource } from "solid-js"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { directoryHeader } from "@/utils/headers"
import { type ServerConnection, useServer } from "@/context/server"
import { authTokenFromCredentials } from "@/utils/server"
import { fetchWithRetry } from "./retryable-fetch"
import { extractSubtypeFromFilename } from "./subtype-extractor"
import { isCodeFile } from "./code-highlight"
import { isDesignPreviewFile } from "./design-preview"

export type ArtifactFileKind =
  | "folder"
  | "html"
  | "svg"
  | "image"
  | "video"
  | "audio"
  | "markdown"
  | "text"
  | "code"
  | "pdf"
  | "document"
  | "binary"

export interface ArtifactFile {
  name: string
  path: string
  relativePath: string
  sessionId: string
  kind: ArtifactFileKind
  isFolder: boolean
  size: number
  mtime: number
  mime: string
}

export interface ArtifactListResponse {
  files: ArtifactFile[]
  // 递归扫描达到文件数量/目录数量/深度上限或目录不可读时为 true,表示结果不完整。
  truncated?: boolean
}

// 传给 @ 搜索等 UI 的合并文件视图。truncated 用于提示用户结果可能不完整。
export type ArtifactFiles = {
  generated: ArtifactFile[]
  uploaded: ArtifactFile[]
  truncated?: boolean
}

export interface ArtifactContentResponse {
  content: string
  mimeType: string
  encoding?: "base64"
}

// scope="project" (代码类型工作区,统一文件树): generated=项目根目录 (唯一列表来源,uploaded 恒为空);
export type ArtifactScope = "project"

// 同一资源的并发列表请求共享同一个 Promise,避免多个面板/Effect 同时请求相同目录。
// Project scope 后端忽略 sessionId,故资源 key 不包含 sessionId;Session scope 保留会话隔离。
export function artifactListResourceKey(
  sdkUrl: string,
  sdkDirectory: string,
  sessionId: string,
  category: "generated" | "uploaded",
  subPath?: string,
  recursive?: boolean,
  scope?: ArtifactScope,
): string {
  return JSON.stringify({
    url: sdkUrl,
    directory: sdkDirectory,
    scope: scope ?? "session",
    category,
    path: subPath && subPath.trim() !== "" ? subPath : "",
    recursive: !!recursive,
    sessionId: scope === "project" ? "" : sessionId,
  })
}

const inflightArtifactLists = new Map<string, Promise<ArtifactListResponse>>()

export async function fetchArtifactList(
  sdkUrl: string,
  sdkDirectory: string,
  sessionId: string,
  category: "generated" | "uploaded",
  subPath?: string,
  recursive?: boolean,
  scope?: ArtifactScope,
): Promise<ArtifactListResponse> {
  const key = artifactListResourceKey(sdkUrl, sdkDirectory, sessionId, category, subPath, recursive, scope)
  const existing = inflightArtifactLists.get(key)
  if (existing) return existing

  const request = (async () => {
    const params = new URLSearchParams({
      sessionId,
      category,
    })
    if (subPath && subPath.trim() !== "") {
      params.set("path", subPath)
    }
    if (recursive) {
      params.set("recursive", "true")
    }
    if (scope) {
      params.set("scope", scope)
    }
    const url = `${sdkUrl}/artifact/list?${params.toString()}`
    const response = await fetchWithRetry(url, {
      headers: { ...directoryHeader(sdkDirectory) },
    })
    if (!response.ok) {
      throw new Error(`Failed to list artifacts: ${response.statusText}`)
    }
    const data: ArtifactListResponse = await response.json()
    if (data.truncated) {
      console.warn("[artifact] list truncated, result may be incomplete", { url })
    }
    for (const file of data.files) {
      if (file.isFolder) continue
      if ((file.kind === "binary" || file.kind === "document") && isCodeFile(file.name)) {
        file.kind = "code"
      }
    }
    return data
  })()

  inflightArtifactLists.set(key, request)
  try {
    return await request
  } finally {
    // 成功、失败都清理,保证后续可以正常重试;仅清理自己登记的 Promise。
    if (inflightArtifactLists.get(key) === request) inflightArtifactLists.delete(key)
  }
}

export async function fetchArtifactContent(
  sdkUrl: string,
  sdkDirectory: string,
  filePath: string,
): Promise<ArtifactContentResponse> {
  const response = await fetch(`${sdkUrl}/artifact/content?path=${encodeURIComponent(filePath)}`, {
    headers: { ...directoryHeader(sdkDirectory) },
  })
  if (!response.ok) {
    throw new Error(`Failed to read artifact: ${response.statusText}`)
  }
  return response.json()
}

export async function deleteArtifactFile(
  sdkUrl: string,
  sdkDirectory: string,
  filePath: string,
): Promise<void> {
  const response = await fetch(`${sdkUrl}/artifact/file?path=${encodeURIComponent(filePath)}`, {
    method: "DELETE",
    headers: { ...directoryHeader(sdkDirectory) },
  })
  if (!response.ok) {
    throw new Error(`Failed to delete artifact: ${response.statusText}`)
  }
}

export async function renameArtifactFile(
  sdkUrl: string,
  sdkDirectory: string,
  from: string,
  to: string,
): Promise<ArtifactFile> {
  const response = await fetch(`${sdkUrl}/artifact/rename`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...directoryHeader(sdkDirectory) },
    body: JSON.stringify({ from, to }),
  })
  if (!response.ok) {
    throw new Error(`Failed to rename artifact: ${response.statusText}`)
  }
  return response.json()
}

export async function archiveArtifacts(
  sdkUrl: string,
  sdkDirectory: string,
  files: string[],
): Promise<Blob> {
  const response = await fetch(`${sdkUrl}/artifact/archive`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...directoryHeader(sdkDirectory) },
    body: JSON.stringify({ files }),
  })
  if (!response.ok) {
    throw new Error(`Failed to archive artifacts: ${response.statusText}`)
  }
  return response.blob()
}

export async function deleteArtifactBatch(
  sdkUrl: string,
  sdkDirectory: string,
  files: string[],
): Promise<{ deleted: number }> {
  const response = await fetch(`${sdkUrl}/artifact/delete-batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...directoryHeader(sdkDirectory) },
    body: JSON.stringify({ files }),
  })
  if (!response.ok) {
    throw new Error(`Failed to batch delete artifacts: ${response.statusText}`)
  }
  const data = await response.json()
  return { deleted: data.deleted }
}

// 目标目录按 scope 映射:session scope → path (uploads 目录内子路径);
// project scope (代码工作区统一文件树) → dir (项目相对目标目录,空 = 项目根)。
function uploadTargetFields(targetPath: string | undefined, scope?: ArtifactScope) {
  if (scope === "project") return { dir: targetPath ?? "" }
  return { path: targetPath }
}

export async function uploadArtifactFile(
  sdkUrl: string,
  sdkDirectory: string,
  sessionId: string,
  filename: string,
  content: string,
  targetPath?: string,
  scope?: ArtifactScope,
): Promise<ArtifactFile> {
  const response = await fetch(`${sdkUrl}/artifact/upload`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...directoryHeader(sdkDirectory) },
    body: JSON.stringify({ sessionId, filename, content, ...uploadTargetFields(targetPath, scope), scope }),
  })
  if (!response.ok) {
    throw new Error(`Failed to upload artifact: ${response.statusText}`)
  }
  return response.json()
}

export interface FolderUploadFile {
  relativePath: string
  content: string
}

export interface FolderUploadResponse {
  name: string
  path: string
  relativePath: string
  sessionId: string
  kind: string
  isFolder: boolean
  fileCount: number
  mtime: number
}

// V8 字符串上限约 512MB,HTTP body 通常也有大小限制。
// 单批 base64 累加超过上限会抛 RangeError: Invalid string length,故按字节分批。
// 后端 upload-folder 是幂等的(ensureDir 后逐文件追加写),多次调用同名 folderName+path 安全。
const MAX_FOLDER_BATCH_BYTES = 30 * 1024 * 1024

export async function uploadArtifactFolder(
  sdkUrl: string,
  sdkDirectory: string,
  sessionId: string,
  folderName: string,
  files: FolderUploadFile[],
  currentPath?: string,
  scope?: ArtifactScope,
): Promise<FolderUploadResponse> {
  if (files.length === 0) {
    throw new Error("Cannot upload empty folder")
  }

  const responses: FolderUploadResponse[] = []
  let batch: FolderUploadFile[] = []
  let batchBytes = 0

  const flush = async () => {
    if (batch.length === 0) return
    const response = await fetch(`${sdkUrl}/artifact/upload-folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...directoryHeader(sdkDirectory) },
      body: JSON.stringify({ sessionId, folderName, files: batch, ...uploadTargetFields(currentPath, scope), scope }),
    })
    if (!response.ok) {
      throw new Error(`Failed to upload folder: ${response.statusText}`)
    }
    responses.push((await response.json()) as FolderUploadResponse)
    batch = []
    batchBytes = 0
  }

  for (const file of files) {
    const size = file.content.length
    if (batch.length > 0 && batchBytes + size > MAX_FOLDER_BATCH_BYTES) {
      await flush()
    }
    batch.push(file)
    batchBytes += size
  }
  await flush()

  const last = responses.at(-1)
  if (!last) {
    throw new Error("Failed to upload folder: no response")
  }
  // 分批时最后一批的 fileCount 只是当批数量,改写为总文件数以反映真实上传量
  last.fileCount = files.length
  return last
}

export function kindLabel(kind: ArtifactFileKind): string {
  const labels: Record<ArtifactFileKind, string> = {
    folder: "Folder",
    html: "HTML",
    svg: "SVG",
    image: "Image",
    video: "Video",
    audio: "Audio",
    markdown: "Markdown",
    text: "Text",
    code: "Code",
    pdf: "PDF",
    document: "Document",
    binary: "Binary",
  }
  return labels[kind]
}

export function kindSortPriority(kind: ArtifactFileKind): number {
  const priority: Record<ArtifactFileKind, number> = {
    folder: -1,
    html: 0,
    svg: 1,
    markdown: 2,
    image: 3,
    code: 4,
    text: 5,
    pdf: 6,
    video: 7,
    audio: 8,
    document: 9,
    binary: 10,
  }
  return priority[kind]
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

export function formatTimestamp(ms: number, t: (key: string) => string): string {
  const date = new Date(ms)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000)

  if (date >= today) {
    return `${t("designFiles.timeToday")} ${date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`
  }
  if (date >= yesterday) {
    return `${t("designFiles.timeYesterday")} ${date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`
  }
  return date.toLocaleDateString("zh-CN", { month: "short", day: "numeric" })
}

export function formatTimeAgo(ms: number): string {
  const now = Date.now()
  const diff = now - ms
  
  const seconds = Math.floor(diff / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  
  if (days > 0) return `修改于 ${days} 天之前`
  if (hours > 0) return `修改于 ${hours} 小时之前`
  if (minutes > 0) return `修改于 ${minutes} 分钟之前`
  return `修改于 ${seconds} 秒之前`
}

export function artifactFileToOutputCard(file: ArtifactFile): OutputCard {
  const kindToType: Partial<Record<ArtifactFileKind, OutputCardType>> = {
    html: "html",
    svg: "svg",
    image: "image",
    video: "video",
    audio: "audio",
    markdown: "markdown-document",
    text: "text",
    code: "text",
    pdf: "pdf",
  }

  const type = kindToType[file.kind] ?? "file"

  return {
    id: file.path,
    title: file.name,
    type,
    subtype: extractSubtypeFromFilename(file.name),
    content: "",
    filePath: file.path,
    commentFilePath: file.relativePath,
    sessionId: file.sessionId,
    createdAt: new Date(file.mtime),
  }
}

// 目录名仅用于筛选，导入身份由实际提供页面的服务确认。
export function designPreviewCandidate(filePath?: string, sdkUrl?: string, directory?: string) {
  if (!filePath || !isDesignPreviewFile(filePath)) return
  if (isElectronDesktop()) return pathToLocalUrl(filePath)
  if (!sdkUrl || !directory) return
  const entry = getProjectRelativePath(filePath, directory)
  if (!entry) return
  const segments = entry.split("/")
  const base = `${sdkUrl.replace(/\/+$/, "")}/artifact/d2c`
  const folder = encodeURIComponent(segments.at(-2)!)
  if (segments.length === 3 && segments[0] === "output") {
    return `${base}/output/${base64Encode(directory)}/${folder}/index.html`
  }
  if (segments.length === 5 && segments[0] === ".octo" && segments[2] === "outputs") {
    return `${base}/session/${segments[1]}/${folder}/index.html`
  }
  return undefined
}

export async function probeDesignPreview(url: string, server?: ServerConnection.HttpBase) {
  try {
    const base = (server?.url ?? "").replace(/\/+$/, "") + "/artifact/d2c/"
    const password = !url.startsWith("local://") && server?.password
    if (password && !url.startsWith(base)) return { kind: "blocked" } as const
    const response = await fetch(url + "?check=1", {
      signal: AbortSignal.timeout(5000),
      redirect: "error",
      headers: password ? { Authorization: `Basic ${authTokenFromCredentials({ username: server?.username, password })}` } : undefined,
    })
    if (response.ok) {
      const result: { kind?: unknown; ticket?: unknown } = await response.json()
      if (result.kind === "plain") return { kind: "plain" } as const
      if (result.kind === "design") {
        const local = url.startsWith("local://")
        if (!local && !password) return { kind: "design", url } as const
        if (typeof result.ticket === "string" && /^[a-f0-9-]{36}$/.test(result.ticket)) {
          const root = local ? `local://${result.ticket}.d2c/` : `${base}t/${result.ticket}/`
          return { kind: "design", url: root + "index.html" } as const
        }
      }
    }
  } catch {
    // 校验异常时保持隔离，不能把受限页面降级到普通 HTML 入口。
  }
  return { kind: "blocked" } as const
}

export async function checkDesignPreview(url: string, server?: ServerConnection.HttpBase) {
  return (await probeDesignPreview(url, server)).kind
}

export function createDesignPreviewSource(candidate: () => string | undefined, revision: () => number) {
  const server = useServer()
  const request = createMemo(() => {
    const url = candidate()
    return url ? { url, revision: revision(), server: server.current?.http } : undefined
  })
  const [source] = createResource(request, async (input) => {
    const result = await probeDesignPreview(input.url, input.server)
    if (result.kind === "plain") return undefined
    return result.kind === "design" ? `${result.url}?v=${input.revision}` : "about:blank"
  })
  // 切换、刷新文件时也不能先挂载上一份文档或未隔离的 srcdoc。
  return () => {
    if (!request()) return
    return source.loading ? "about:blank" : source()
  }
}

export function getArtifactServeUrl(
  sdkUrl: string,
  directory: string,
  sessionId: string,
  relativePath: string,
  scope?: ArtifactScope,
): string {
  const params = new URLSearchParams({ directory, path: relativePath })
  if (sessionId) params.set("sessionId", sessionId)
  if (scope) params.set("scope", scope)
  return `${sdkUrl}/artifact/serve?${params.toString()}`
}

export function getArtifactRelativePath(filePath: string): { sessionId: string; relativePath: string } | null {
  const normalized = filePath.replace(/\\/g, "/")
  const sessionBase = ".octo/"
  const idx = normalized.indexOf(sessionBase)
  if (idx === -1) return null

  const afterBase = normalized.slice(idx + sessionBase.length)
  const slashIdx = afterBase.indexOf("/")
  if (slashIdx === -1) return null

  const sessionId = afterBase.slice(0, slashIdx)
  const relativePath = afterBase.slice(slashIdx + 1)

  return { sessionId, relativePath }
}

// 代码类型工作区:项目根内文件的相对路径(相对项目根,与 scope=project 的 relativePath/serve 约定一致)。
// 不在项目根内返回 null。
export function getProjectRelativePath(filePath: string, projectDir: string): string | null {
  const normalized = filePath.replace(/\\/g, "/")
  const base = projectDir.replace(/\\/g, "/").replace(/\/+$/, "")
  if (!base || !normalized.startsWith(base + "/")) return null
  return normalized.slice(base.length + 1)
}

export function pathToLocalUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/")
 
  return `local:///${normalized.replace(/%/g, "%25").replace(/#/g, "%23")}`
}


export function extractCommentFilePath(absolutePath: string, sessionId: string, projectDir?: string): string {
  const normalized = absolutePath.replace(/\\/g, "/")
  if (sessionId) {
    const sessionDir = `.octo/${sessionId}/`
    const idx = normalized.indexOf(sessionDir)
    if (idx !== -1) {
      return normalized.slice(idx + sessionDir.length)
    }
  }
  if (projectDir) {
    const relative = getProjectRelativePath(normalized, projectDir)
    if (relative !== null) return relative
  }
  return normalized.split("/").pop() || ""
}

export function isElectronDesktop(): boolean {
  return typeof window !== "undefined" && typeof (window as any).api !== "undefined"
}
