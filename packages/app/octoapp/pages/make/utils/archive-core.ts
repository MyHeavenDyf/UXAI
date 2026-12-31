/**
 * B/C 链共享归档执行体 + 归档写谓词（MakeContent 挂载态 / Runner 跨页态双路径共用，
 * 需求:跨页也实时推送产物地址——Runner 在 MakeContent 卸载期间接管同一条 write 归档链）。
 *
 * 从 make/index.tsx handleCodeHtmlArtifactArchive 抽取：
 *   门控 → 10s 防抖（模块级共享 map——双路径对同一路径的触发合一次，重置时旧流程
 *   abandon 收尾）→ 读盘 → 持久去重（code:路径:内容哈希）→ ZIP 构建 → 上传 →
 *   轮询终态 → onSettled 回调（MakeContent 传 trackTurnArchive().done 随回复等待拼接；
 *   Runner 传成功带 path → assistantSend 实时推地址）。
 *
 * 双路径幂等保障：
 *   - 同一 idle 双 drain（MakeContent 与 Runner 同时各挂事件监听）：共享防抖——后到者
 *     重置计时并 abandon 先到者的流程，单一管线存活、单一地址推送
 *   - Runner 实时归档 → 回 Make 重扫（catch-up）/卡片物化（A 链）：code 去重键与
 *     A+B 交叉桥接键命中跳过（autoArchiveReported 持久集双路径同一实例）
 *   - 工具名解包（unwrapMetaTool）与版本基线记录留在两侧事件监听器自理——Runner 侧
 *     只做归档累积，不碰 MakeContent 的版本历史
 */

import { tracker } from "@/utils/tracker"
import { octoLog } from "@/utils/octo-log"
import { uploadZipPackage, startArchivePoll, codeArchiveDedupKey, enqueueArchiveTask, type AutoArchiveResult, type PendingArchivePoll } from "./auto-archive"
import { isAssetLibraryLoggedIn } from "./asset-upload"
import { createIndexHtmlZip } from "./html-assets-zip"
import { extractSubtypeFromFilename } from "./subtype-extractor"
import { getSubtypeConfig } from "./subtype-config"
import { createReportedSet } from "./track-dedup"
import { checkDesignPreview, isElectronDesktop, pathToLocalUrl } from "./artifact-file-api"
import { getDesktopApi } from "../lib/electron-api"
import { showOctoToast } from "../components/octo-toast"

// ── 自动归档持久去重集 ───────────────────────────────────────────────────────
// A 卡片 id / A+B 交叉桥接键 / B·C·D code 键 / E page 键共用同一 localStorage 集
// （octo:make:auto-archived）——双路径（MakeContent / Runner）共享同一实例，跨刷新。
export const autoArchiveReported = createReportedSet("octo:make:auto-archived")

// ── 归档写谓词（纯函数；MakeContent 与 Runner 各自注入 dir / projectScope） ──────

/** code 模式 html 产物判定：write/edit 工具 + 项目内 + .html 扩展（排除 .octo 内部目录） */
export function archivableCodeWrite(toolName: string, filePath: string, dir: string | undefined, projectScope: boolean): boolean {
  if (!projectScope) return false
  const lower = toolName.toLowerCase()
  if (!lower.includes("write") && !lower.includes("edit")) return false
  const normalized = filePath.replace(/\\/g, "/")
  if (!/\.html?$/i.test(normalized)) return false
  if (normalized.includes("/.octo/")) return false
  if (!dir) return false
  const normalizedDir = dir.replace(/\\/g, "/")
  return normalized.startsWith(normalizedDir.endsWith("/") ? normalizedDir : normalizedDir + "/")
}

/** 普通工作区产物目录 html write 判定：write/edit + .html + `.octo/<sid>/outputs/` 内 */
export function archivableFolderWrite(toolName: string, filePath: string, projectScope: boolean): boolean {
  if (projectScope) return false
  const lower = toolName.toLowerCase()
  if (!lower.includes("write") && !lower.includes("edit")) return false
  const normalized = filePath.replace(/\\/g, "/").toLowerCase()
  if (!/\.html?$/i.test(normalized)) return false
  return /\/\.octo\/[^/]+\/outputs\//.test(normalized)
}

/** 归档累积统一判定（code 模式项目内 write ∪ 普通模式产物目录 write）。 */
export function isArchivableHtmlWrite(toolName: string, filePath: string, dir: string | undefined, projectScope: boolean): boolean {
  return archivableCodeWrite(toolName, filePath, dir, projectScope) || archivableFolderWrite(toolName, filePath, projectScope)
}

// ── 归档结果上报 + 轮询终态处理（A/B/C/E 链与挂载恢复共用） ────────────────────

export function reportArchiveResult(
  info: { title: string; subtype?: string; mode: "normal" | "code" | "page"; resumed?: boolean },
  result: AutoArchiveResult,
) {
  tracker.interaction({
    module: "design",
    name: "auto-archive-result",
    extend: JSON.stringify({
      mode: info.mode,
      title: info.title.slice(0, 100),
      subtype: info.subtype ?? "",
      success: result.success,
      ...(info.resumed ? { resumed: true } : {}),
      ...(result.message ? { message: result.message.slice(0, 100) } : {}),
    }),
  })
}

/** 轮询终态统一处理：成功静默（tracker 照打）、失败 toast + 服务端 errorMessage。
 *  B/C 管线内置默认；A/E 链与挂载恢复 resumeArchivePolls 亦复用。 */
export function archivePollTerminal(task: PendingArchivePoll, result: AutoArchiveResult) {
  reportArchiveResult({ title: task.name, mode: task.mode, resumed: task.resumed }, result)
  if (!result.success) showOctoToast({ title: "自动同步云端失败", description: result.message })
}

// ── B/C 链归档管线（防抖 map 模块级共享——双路径合一次） ────────────────────────

const CODE_ARCHIVE_DEBOUNCE_MS = 10_000
/** 防抖条目：timer + abandon——重触发（重置计时）时把旧流程按 abandoned 收尾，
 *  否则被清的计时器永不触发、调用方的等待悬挂。 */
const codeArchiveDebounce = new Map<string, { timer: ReturnType<typeof setTimeout>; abandon: () => void }>()

export interface ArchiveCodeHtmlFileOptions {
  filePath: string
  /** 归档归属主会话（上传标题解析 + 调用方追踪/推送 ctx 语义） */
  rootSid: string
  /** 上传时点解析的会话展示标题（MakeContent sessionDisplayTitle / Runner store 解析） */
  sessionTitle: () => string
  /** 门控：开关 + phase（settings 上下文在组件层，调用方注入；触发时点实时读） */
  enabled: () => boolean
  /** 流程终态回调（终态/跳过/失败/abandon 均触发一次）：MakeContent 传
   *  trackTurnArchive().done（回复推送 allSettled 等待）；Runner 传成功带 path →
   *  assistantSend 实时推地址 */
  onSettled: (result: AutoArchiveResult) => void
  /** 轮询终态回调（toast/tracker 上报）——缺省 archivePollTerminal */
  onPollTerminal?: (task: PendingArchivePoll, result: AutoArchiveResult) => void
  /** gts link 卡片路径（D 链）跳过 subtype 门禁 */
  skipSubtypeGate?: boolean
}

/**
 * code 工作区 html 产物自动归档管线（B/C 链执行体）。
 * 返回 false = 门禁未过、未起管线（调用方不登记追踪——回复推送的 allSettled 不悬挂）。
 */
export function archiveCodeHtmlFile(options: ArchiveCodeHtmlFileOptions): boolean {
  if (!options.enabled()) return false
  // 改名、移动或另存的 HTML 也要检查目录标记，不能只探测预览入口 index.html。
  if (!isElectronDesktop()) return scheduleCodeArchive(options)
  void checkDesignPreview(pathToLocalUrl(options.filePath)).then((kind) => {
    if (kind === "plain" && options.enabled() && scheduleCodeArchive(options)) return
    options.onSettled({ success: false, message: "skipped" })
  })
  return true
}

function scheduleCodeArchive(options: ArchiveCodeHtmlFileOptions): boolean {
  const { filePath, rootSid } = options
  if (!isAssetLibraryLoggedIn()) {
    reportArchiveResult({ title: filePath.split(/[/\\]/).pop() ?? filePath, mode: "code" }, { success: false, message: "未登录" })
    showOctoToast({ title: "自动同步云端失败", description: "未登录" })
    return false
  }
  const fileName = filePath.split(/[/\\]/).pop() ?? filePath
  const subtype = extractSubtypeFromFilename(fileName)
  if (!options.skipSubtypeGate && getSubtypeConfig(subtype).features.downloadUI === "legacy") return false
  const readFileBuffer = getDesktopApi()?.readFileBuffer
  if (!readFileBuffer) {
    octoLog("[AutoArchive] code mode skipped: no desktop readFileBuffer", filePath)
    return false
  }

  // 防抖簿记（模块级共享）：同路径重触发时旧条目先收尾（abandon → onSettled 失败终态）
  const existing = codeArchiveDebounce.get(filePath)
  if (existing) {
    clearTimeout(existing.timer)
    existing.abandon()
  }
  const timer = setTimeout(() => {
    codeArchiveDebounce.delete(filePath)
    enqueueArchiveTask(async () => {
      const info = { title: fileName.replace(/\.html?$/i, ""), subtype, mode: "code" as const }
      let uploaded: AutoArchiveResult
      try {
        // 防抖期间同一路径可能已被导入副本替换，按实际读盘时的归属再确认。
        if (!options.enabled() || await checkDesignPreview(pathToLocalUrl(filePath)) !== "plain") {
          options.onSettled({ success: false, message: "skipped" })
          return
        }
        // code 模式磁盘权威：write 工具刚落盘的最终态；读盘失败即本轮产物未就绪，跳过
        const buf = await readFileBuffer(filePath)
        if (!buf) {
          octoLog("[AutoArchive] code mode skipped: file not readable", filePath)
          options.onSettled({ success: false, message: "unreadable" })
          return
        }
        const htmlContent = new TextDecoder().decode(buf)
        const dedupKey = codeArchiveDedupKey(filePath, htmlContent)
        if (autoArchiveReported.has(dedupKey)) {
          options.onSettled({ success: false, message: "dedup" })
          return
        }
        autoArchiveReported.add(dedupKey)
        // 漏斗尝试打点：去重登记后、构建 ZIP 前（文件不可读/去重命中的静默跳过不计尝试）
        tracker.interaction({ module: "design", name: "auto-archive-upload", extend: JSON.stringify({ mode: "code" }) })
        const zipBlob = await createIndexHtmlZip({ htmlContent, htmlFilePath: filePath })
        uploaded = await uploadZipPackage({ name: `${info.title}.zip`, zipBlob, sessionTitle: options.sessionTitle(), pageName: fileName })
      } catch (err) {
        uploaded = { success: false, message: err instanceof Error ? err.message : String(err) }
      }
      // 构建失败/上传失败即时提示；上传成功 → 轮询终态才 toast
      if (!uploaded.success) {
        reportArchiveResult(info, uploaded)
        showOctoToast({ title: "自动同步云端失败", description: uploaded.message })
        options.onSettled(uploaded)
        return
      }
      // 轮询不占队列位（detached）：终态经 onPollTerminal 上报，Promise 喂 onSettled
      const poll = startArchivePoll({ id: uploaded.id!, name: info.title, mode: "code", startedAt: Date.now() }, options.onPollTerminal ?? archivePollTerminal)
      if (poll) void poll.then(options.onSettled)
      else options.onSettled(uploaded)
    })
  }, CODE_ARCHIVE_DEBOUNCE_MS)
  codeArchiveDebounce.set(filePath, { timer, abandon: () => options.onSettled({ success: false, message: "debounce reset" }) })
  return true
}

/** 卸载兜底：清空全部防抖条目（timer + abandon 收尾）——MakeContent 卸载时调用
 *  （维持既有语义:等待中的管线终止、追踪按 abandoned 收尾；Runner 跨页自建管线
 *  只在 MakeContent 卸载期间产生，不受此清理影响）。 */
export function clearCodeArchiveDebounce() {
  for (const entry of codeArchiveDebounce.values()) {
    clearTimeout(entry.timer)
    entry.abandon()
  }
  codeArchiveDebounce.clear()
}
