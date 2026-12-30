import { octoLog, octoWarn } from "@/utils/octo-log"
import { createSignal, onCleanup, Show, For } from "solid-js"
import type { JSX } from "solid-js"
import type { ResultTab, TabViewMode } from "./tab-store"
import { isToggleType, tabLocalPath } from "./tab-store"
import { IconActionCopy, IconActionDownload, IconActionOpen, IconActionFolder, IconRefresh } from "../../icons"
import { stripCodeFence } from "../../utils/detect"
import { isMindmapJSON, uxrJsonToOctoWhiteboard } from "../../utils/mindmap-adapter"
import { getDesktopApi } from "../../lib/electron-api"
import { ensureLocalMarkdownFile } from "../../utils/local-resource"
import { openFileLocally, revealFileInFolder, type LocalFileTranslate } from "../../utils/local-file-ops"
import { showToast } from "@opencode-ai/ui/toast"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { TruncatedText } from "./truncated-text"
import { tracker } from "@/utils/tracker"
import { trackInsight } from "../../utils/interaction-tracking"
import { useProjectDir } from "@/hooks/use-project-dir"
import { useParams } from "@solidjs/router"
import { useLanguage } from "@/context/language"
import { ArchiveDialogs, type ArchiveTarget } from "../archive-flow"
import { archiveFileSizeError } from "../../utils/archive-size"
import { extOf, extOfUri } from "../../utils/output-type"
import { getLargeArchiveFile } from "../../utils/archive-utils"
import { HtmlReviewActions } from "./html-review"
import { ShareButton } from "./share-button"

type ActionBarTextKey =
  | "toast.insight.copiedToClipboard"
  | "toast.insight.desktopCapabilityMissing.title"
  | "toast.insight.desktopCapabilityMissing.description"
  | "toast.insight.savedAs"
  | "toast.insight.downloadFailed.title"
  | "toast.insight.convertFailed.title"
  | "toast.insight.convertFailed.description"
  | "toast.insight.revealFailed.title"
  | "actionBar.openLocal"
  | "actionBar.folder"
  | "actionBar.copy"
  | "actionBar.refreshPreview"
  | "actionBar.download"
  | "actionBar.fullscreen"
  | "actionBar.exitFullscreen"
  | "actionBar.preview"
  | "actionBar.code"
  | "actionBar.archive"
  | "actionBar.archivePreviewOnly"
  | "actionBar.originalFormat"
  | "actionBar.octoWhiteboardFormat"

type ActionBarTranslate = (key: ActionBarTextKey, params?: Record<string, string | number | boolean>) => string

function copyToClipboard(text: string, t?: ActionBarTranslate) {
  navigator.clipboard.writeText(text).then(() => {
    showToast({
      description: t ? t("toast.insight.copiedToClipboard") : "已复制到剪贴板",
      variant: "success",
      duration: 2000,
    })
  }).catch(console.error)
}

function downloadBlob(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function downloadBytes(bytes: Uint8Array, filename: string, mimeType: string) {
  const blobPart: BlobPart = new Uint8Array(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength)
  const blob = new Blob([blobPart], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").trim() || "untitled"
}

// 归档用文件名:text 类型按 type 补扩展名;有 fileName(office/二进制/path 源)直接复用。
function tabArchiveName(tab: ResultTab): string {
  if (tab.fileName) return tab.fileName
  const base = sanitizeFilename(tab.title || "download")
  switch (tab.type) {
    case "markdown": return `${base}.md`
    case "json": return `${base}.json`
    case "code": return `${base}.txt`
    default: return base
  }
}

function tabArchiveMime(tab: ResultTab): string {
  switch (tab.type) {
    case "markdown": return "text/markdown;charset=utf-8"
    case "json": return "application/json;charset=utf-8"
    case "code": return "text/plain;charset=utf-8"
    default: return tab.mimeType || "application/octet-stream"
  }
}

// 把 tab 物化成 File 供 EdmUtil.upload:优先本地读盘 → 远程拉取 → 文本内容兜底。
async function getTabFile(tab: ResultTab): Promise<File | null> {
  const name = tabArchiveName(tab)
  const api = getDesktopApi()
  // 大文件优先走流式;≤1.8GiB 返回 null 继续 readFileBuffer;>1.8GiB streaming 失败抛错(不回退 readFileBuffer)
  if (tab.filePath) {
    const large = await getLargeArchiveFile(tab.filePath, name, tab.mimeType)
    if (large) return large
  }
  if (tab.filePath && api?.readFileBuffer) {
    try {
      const buf = await api.readFileBuffer(tab.filePath)
      if (buf) return new File([buf], name, { type: tab.mimeType || undefined })
    } catch (err) {
      octoWarn("[octo:archive] read-local-failed", { filePath: tab.filePath, err })
    }
  }
  if (tab.uri) {
    try {
      const blob = await fetch(tab.uri).then((r) => r.blob())
      if (blob && blob.size > 0) return new File([blob], name, { type: tab.mimeType || blob.type || undefined })
    } catch (err) {
      octoWarn("[octo:archive] fetch-uri-failed", { uri: tab.uri, err })
    }
  }
  if (typeof tab.content === "string") {
    return new File([tab.content], name, { type: tabArchiveMime(tab) })
  }
  return null
}

// 把 ResultTab 转成归档 target:HTML → 复刻 Design 流程(DOM 取预览 iframe 截图);其他 → file 流(EdmUtil)。
// 传 getter 而非快照:uri/path tab 的 content 是异步回写(cacheContent 换新对象),confirm 时读最新值。
// getIframe 可选:由 result-viewer 容器作用域提供,避免全局 query 取错;缺省走 1×1 白图兜底(设计如此)。
function tabToArchiveTarget(getTab: () => ResultTab, projectDir: string, sessionId: string, getIframe?: () => HTMLIFrameElement | null): ArchiveTarget {
  const tab = getTab()
  if (tab.type === "html") {
    return {
      mode: "html",
      sessionId,
      projectDir,
      getHtmlContent: () => Promise.resolve(stripCodeFence(getTab().content ?? "")),
      htmlFileName: tab.fileName || tab.title || "preview.html",
      htmlFilePath: tabLocalPath(tab) || "",
      getIframe: getIframe ?? (() => null),
    }
  }
  return {
    mode: "file",
    sessionId,
    projectDir,
    fileName: tabArchiveName(tab),
    filePath: tab.filePath || "",
    getFile: () => getTabFile(getTab()),
  }
}

// path 源(write 文本产物)的本地打开 / 文件夹定位:文件已在磁盘,直接传 filePath。
// 实现见 utils/local-file-ops.ts(与文件管理面板共用,SPEC-INS-014 §10)。

// uri md 卡「文件夹」:SPEC-INS-014 v2 后 uri md 产物落在可见的 .octo/<sessionId>/outputs,
// 先命中/落地本地工作副本(与预览、编辑同一份),再在文件管理器定位。
async function revealUriLocal(tab: ResultTab, dir: string, sessionId: string, t?: LocalFileTranslate) {
  let path: string
  try {
    path = (await ensureLocalMarkdownFile(tab, dir, sessionId)).path
  } catch (err) {
    console.error("[octo:office] reveal-failed", { uri: tab.uri, err })
    showToast({
      title: t ? t("toast.insight.revealFailed.title") : "无法定位文件",
      description: err instanceof Error ? err.message : String(err),
      variant: "error",
    })
    return
  }
  octoLog("[octo:office] reveal-show", { localPath: path })
  // 落地成功不代表还在:本地工作副本也可能被用户从磁盘移走,故定位仍走带存在性校验的共享实现。
  await revealFileInFolder(path, t)
}

// uri 源「另存为」:始终从 url 重新拉 MCP 原始版本(不取本地工作副本/编辑后内容),
// 让用户另存到任意目录 —— 对应「要原件就重新下载」的常规心智(与 file 类型「另存为」同义)。见 §3。
async function downloadOriginal(tab: ResultTab, projectBase: string, t?: ActionBarTranslate) {
  if (!tab.uri) return
  const api = getDesktopApi()
  if (typeof api?.saveFilePicker !== "function" || typeof api?.downloadResource !== "function") {
    showToast({
      title: t ? t("toast.insight.desktopCapabilityMissing.title") : "桌面端能力缺失",
      description: t
        ? t("toast.insight.desktopCapabilityMissing.description", { api: "saveFilePicker / downloadResource" })
        : "缺少 saveFilePicker / downloadResource",
      variant: "error",
    })
    return
  }
  const fname = sanitizeFilename(tab.fileName || tab.title || "download")
  const defaultPath = projectBase ? `${projectBase}/${fname}` : fname
  try {
    const chosen = await api.saveFilePicker({ defaultPath })
    if (!chosen) return
    octoLog("[octo:resource] download-original-start", { uri: tab.uri, destPath: chosen })
    await api.downloadResource(tab.uri, chosen)
    octoLog("[octo:resource] download-original-ok", { destPath: chosen })
    showToast({ description: t ? t("toast.insight.savedAs") : "已另存", variant: "success", duration: 2000 })
  } catch (err) {
    console.error("[octo:resource] download-original-failed", { uri: tab.uri, err })
    showToast({
      title: t ? t("toast.insight.downloadFailed.title") : "下载失败",
      description: err instanceof Error ? err.message : String(err),
      variant: "error",
    })
  }
}

type DownloadOption = { label: string; format: string; onClick: () => void }

// 思维导图 → Octo 内网白板导入 JSON:转换后另存为 <base>_octo.json,与「原始格式」的 <base>.json 不撞名。
// 内容违约(非导图 shape)理论上到不了这里(仅 mindmap 卡 / 嗅探为导图的 json 卡给此项),兜底给专业文案。
function downloadOctoWhiteboard(content: string, base: string, t?: ActionBarTranslate) {
  const octo = uxrJsonToOctoWhiteboard(stripCodeFence(content), base)
  if (!octo) {
    showToast({
      title: t ? t("toast.insight.convertFailed.title") : "转换失败",
      description: t
        ? t("toast.insight.convertFailed.description")
        : "当前内容不是有效的思维导图结构,无法转换为 Octo 白板格式",
      variant: "error",
    })
    return
  }
  downloadBlob(JSON.stringify(octo, null, 2), `${base}_octo.json`, "application/json;charset=utf-8")
}

function octoWhiteboardOption(base: string, content: string, t?: ActionBarTranslate): DownloadOption {
  return {
    label: t ? t("actionBar.octoWhiteboardFormat") : "Octo 白板格式",
    format: "octo-whiteboard",
    onClick: () => downloadOctoWhiteboard(content, base, t),
  }
}

// 单格式类型的原生下载统一命名「原始格式」;内容为思维导图 shape 的 json 额外挂「Octo 白板格式」。
//
// §7:原 table 卡独有的「导出 Markdown / CSV / Excel」多格式菜单**已随 table 退役删除,不迁到
// markdown 卡**——一篇 markdown 可含 N 张表,导出到单个 csv 没有合理语义(xlsx 可多 sheet、
// csv 不能;拆成多文件是另一个产品决策)。没有站得住的做法就不做,需要时另立需求。
function downloadOptions(tab: ResultTab, t?: ActionBarTranslate): DownloadOption[] {
  const base = sanitizeFilename(tab.fileName?.replace(/\.[^.]+$/, "") || tab.title)
  const content = tab.content ?? ""
  const originalFormat = t ? t("actionBar.originalFormat") : "原始格式"
  switch (tab.type) {
    case "html":
      return [
        {
          label: originalFormat,
          format: "html",
          onClick: () =>
            downloadBlob(stripCodeFence(content), `${base}.html`, "text/html;charset=utf-8"),
        },
      ]
    case "json":
      return [
        {
          label: originalFormat,
          format: "json",
          onClick: () =>
            downloadBlob(stripCodeFence(content), `${base}.json`, "application/json;charset=utf-8"),
        },
        // json 卡内容恰为思维导图 shape 时提供 Octo 白板导出 —— 与「渲染成 markmap」判定同源
        // (isMindmapJSON),口径一致。§4.2 后这是导图的**唯一**判定方式:不再有 mindmap 类型,
        // 也不看 business_type,一律看内容。
        ...(isMindmapJSON(content) ? [octoWhiteboardOption(base, content, t)] : []),
      ]
    case "code": {
      // 代码/纯文本(路径 C):保留原始文件名与扩展名下载
      const name = sanitizeFilename(tab.fileName || `${base}.txt`)
      return [
        {
          label: originalFormat,
          format: name.split(".").pop() || "txt",
          onClick: () => downloadBlob(content, name, "text/plain;charset=utf-8"),
        },
      ]
    }
    default:
      return [
        {
          label: originalFormat,
          format: "md",
          onClick: () => downloadBlob(content, `${base}.md`, "text/markdown;charset=utf-8"),
        },
      ]
  }
}

export function ActionBar(props: {
  tab: ResultTab
  viewMode: TabViewMode
  onSetViewMode: (mode: TabViewMode) => void
  /** 进入全屏 markdown 编辑器(仅 markdown 卡且有本地文件时给出) */
  onEdit?: () => void
  /** 取预览 iframe(由 result-viewer 容器作用域提供,避免全局 querySelector 取到其他 tab/分屏的 iframe) */
  getIframe?: () => HTMLIFrameElement | null
  /** 刷新预览(重新读盘/重拉 uri);未传则不渲染刷新按钮 */
  onRefresh?: () => void
  /** 全屏预览切换 */
  focusMode?: boolean
  onFocusModeToggle?: () => void
  canvasLoadState?: "loading" | "error" | "ready"
  working?: boolean
}): JSX.Element {
  const projectDir = useProjectDir()
  const params = useParams<{ id?: string }>()
  const language = useLanguage()
  // content 已就绪:加载成 string 即可(含空文件 content="");URI fetch 未完成时仍为 undefined → 禁用。
  // 不再用 length > 0:空 md 文件加载后 content="",但复制/下载/归档/编辑均应可用(用户要编辑空文件加内容)。
  const ready = () => typeof props.tab.content === "string"
  // uri md 卡「文件夹」:产物落在可见的 .octo/<sessionId>/outputs,给定位入口(与 path 源的「文件夹」对齐)。
  const canRevealUri = () =>
    props.tab.type === "markdown" && props.tab.source === "uri" && !!props.tab.uri && ready()
  // file 类型(Office/PDF/二进制):FileFallback 自带"用本地应用打开 / 在文件夹中打开 / 另存为",
  // ActionBar 的复制/下载对它无意义(content 为空,复制不出东西),整组隐藏。
  const showActions = () => props.tab.type !== "file"
  const archiveExtension = () => {
    if (props.tab.fileName) return extOf(props.tab.fileName)
    if (props.tab.filePath) return extOf(props.tab.filePath)
    if (props.tab.uri) return extOfUri(props.tab.uri)
    return extOf(props.tab.title)
  }
  // 切换可见性:静态 toggle 类型(html/markdown)恒显;json 卡按内容判定——
  // 内容是思维导图 shape(顶层带 children 的树)时才出「预览(markmap)/代码(json)」切换,
  // 普通配置 JSON 无切换单显源。内容随 path/uri 读取后回填,本函数响应式重算。见 output-renderers.md §1。
  const showToggle = () =>
    isToggleType(props.tab.type) ||
    (props.tab.type === "json" && isMindmapJSON(props.tab.content ?? ""))
  // 编辑按钮:仅 markdown 卡,且内容来自本地可写文件(uri 落 .octo/<sessionId>/outputs / path write 产物);
  // inline 无本地文件不给编辑。见 docs/specs/ui/insight-markdown-editor.md §2.1。
  const canEdit = () =>
    !!props.onEdit && props.tab.type === "markdown" && (props.tab.source === "uri" || props.tab.source === "path") && ready()

  // ── 归档(所有文件类型,头部最右侧按钮;逻辑抽到 ../archive-flow)──────────────────────
  const [archiveTarget, setArchiveTarget] = createSignal<ArchiveTarget | null>(null)
  const [archiveDialogOpen, setArchiveDialogOpen] = createSignal(false)
  // 归档禁用判定:
  //   - 大小:EDM 文件归档(EdmUtil.upload)单文件区间 1B~4GiB,超界前置置灰,少一次「点了才失败」。
  //     · 文本类(markdown/json/code):**以 content 判空,不能用 size**。content 是活的(编辑保存后
  //       cacheContent 回写),size 只在 openTab 写入一次、之后永不更新 —— 用 size 会让「打开空 md →
  //       编辑写入内容 → 保存」后 size 仍是 0,归档恒被置灰,而这正是本 PR 要救的主场景。
  //       上限对文本类不适用(4GiB 文本读进 content 时早已 OOM),交中央守卫兜底。
  //     · file/image(二进制):不回填 content,只能用文件管理开页签时带入的 size
  //       (insight/index.tsx openFileFromManager);uri 源无 size → 交 archive-flow 中央守卫兜底。
  //     · HTML 不在此列:走另一条归档链路(zip + uploadVersion),无 EDM 大小限制,不置灰。
  //   - file / image(二进制):FileFallback / ImageRenderer 不回填 content,归档读盘(filePath)或拉 uri,
  //     不依赖 content —— 按身份判定即可;否则这两类从文件管理开进新页签后归档恒被置灰。
  //   - 其余类型(markdown/json/code/html):归档需 content(HTML 源码 / 文本兜底),沿用 ready 判定;
  //     复制/下载/编辑对空文件仍有意义(尤其编辑——空文档最需要打开写),保持可用。
  //     HTML 代码视图无 live iframe,截图只能拿白图,提示切回预览后再归档。
  const archiveSizeError = (): string | null => {
    if (props.tab.type === "html") return null
    if (props.tab.type === "file" || props.tab.type === "image") return archiveFileSizeError(props.tab.size)
    return props.tab.content === "" ? archiveFileSizeError(0) : null
  }
  const archiveDisabled = () =>
    props.tab.type === "file" || props.tab.type === "image"
      ? (!props.tab.filePath && !props.tab.uri) || archiveSizeError() !== null
      : !ready() || (props.tab.type === "html" && props.viewMode === "source") || archiveSizeError() !== null
  const archiveTitle = () => {
    const e = archiveSizeError()
    if (e) return e
    if (props.tab.type === "html" && props.viewMode === "source") return language.t("actionBar.archivePreviewOnly")
    return language.t("actionBar.archive")
  }

  function handleArchiveClick() {
    setArchiveTarget(tabToArchiveTarget(() => props.tab, projectDir() || "", params.id ?? "", props.getIframe))
    setArchiveDialogOpen(true)
    tracker.interaction({ module: "insight", name: "result-archive", extend: JSON.stringify({ tabType: props.tab.type }) })
  }

  // 会话附件 tab 下载:文本类走 downloadOptions;图片/二进制走 uri/filePath 直取
  async function handleAttachmentDownload() {
    try {
      const tab = props.tab
      const filename = tab.fileName || sanitizeFilename(tab.title) || "download"
      if (tab.content != null && ["html", "markdown", "json", "code"].includes(tab.type)) {
        downloadOptions(tab, language.t)[0]?.onClick()
        return
      }
      const api = getDesktopApi()
      const mime = tab.mimeType || "application/octet-stream"
      if (tab.uri && /^data:/i.test(tab.uri)) {
        const comma = tab.uri.indexOf(",")
        if (comma > 0) {
          const meta = tab.uri.slice(5, comma)
          const payload = tab.uri.slice(comma + 1)
          const isBase64 = /;base64/i.test(meta)
          const binStr = isBase64 ? atob(payload) : decodeURIComponent(payload)
          const bytes = new Uint8Array(binStr.length)
          for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i)
          downloadBytes(bytes, filename, mime)
        }
        return
      }
      if (tab.filePath && api?.readFileBuffer) {
        const buf = await api.readFileBuffer(tab.filePath)
        if (buf) downloadBytes(new Uint8Array(buf), filename, mime)
        return
      }
      if (tab.uri && /^https?:/i.test(tab.uri)) {
        const res = await fetch(tab.uri)
        if (res.ok) downloadBytes(new Uint8Array(await res.arrayBuffer()), filename, res.headers.get("content-type") || mime)
      }
    } catch (err) {
      showToast({
        title: language.t("toast.insight.downloadFailed.title"),
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return (
    <>
    <Show when={props.tab.fromAttachment} fallback={
      // ── 非会话附件 tab:原 insight ActionBar(归档/本地打开/编辑等,全部不变)──
      <>
      <div
        class="insight-action-bar flex items-center justify-between flex-wrap px-4 py-1.5 shrink-0 gap-x-2 gap-y-3"
        style={{
          "border-bottom": "1px solid var(--octo-border-divider)",
          background: "var(--octo-surface-page)",
          "min-height": "36px",
        }}
      >
        <Show
          when={showToggle()}
          fallback={
            <TruncatedText
              class="max-w-[55%]"
              textClass="block w-full min-w-0 text-xs truncate"
              style={{ color: "var(--octo-text-secondary)" }}
              text={props.tab.title}
            />
          }
        >
          <ViewModeToggle mode={props.viewMode} onSet={props.onSetViewMode} />
        </Show>
        <div class="flex flex-wrap items-center gap-0.5">
          <Show when={showActions()}>
            <Show when={props.tab.source === "path" && props.tab.filePath}>
              <ActionBtn icon={<IconActionOpen size={14} />} label={language.t("actionBar.openLocal")} onClick={() => {
                trackInsight("file-open-in-app", { fileType: props.tab.filePath!.match(/\.([a-z0-9]{1,16})$/i)?.[1]?.toLowerCase() ?? "unknown", source: "result-toolbar" })
                void openFileLocally(props.tab.filePath!, language.t)
              }} />
              <ActionBtn icon={<IconActionFolder size={14} />} label={language.t("actionBar.folder")} onClick={() => {
                trackInsight("file-reveal-folder", { fileType: props.tab.filePath!.match(/\.([a-z0-9]{1,16})$/i)?.[1]?.toLowerCase() ?? "unknown", source: "result-toolbar" })
                void revealFileInFolder(props.tab.filePath!, language.t)
              }} />
            </Show>
            <Show when={canEdit()}>
              <ActionBtn
                icon={<IconEditPencil size={14} />}
                label={language.t("common.edit")}
                onClick={() => {
                  tracker.interaction({ module: "insight", name: "md-edit-open", extend: JSON.stringify({ source: props.tab.source }) })
                  props.onEdit!()
                }}
              />
            </Show>
            <Show when={canRevealUri()}>
              <ActionBtn
                icon={<IconActionFolder size={14} />}
                label={language.t("actionBar.folder")}
                onClick={() => {
                  tracker.interaction({ module: "insight", name: "file-reveal-folder", extend: JSON.stringify({ fileType: "md" }) })
                  void revealUriLocal(props.tab, projectDir() || "", params.id ?? "", language.t)
                }}
              />
            </Show>
            <ActionBtn
              icon={<IconActionCopy size={14} />}
              label={language.t("actionBar.copy")}
              disabled={!ready()}
              onClick={() => {
                if (!ready()) return
                tracker.interaction({ module: "insight", name: "result-copy-content", extend: JSON.stringify({ tabType: props.tab.type, viewMode: props.viewMode }) })
                copyToClipboard(props.tab.content!, language.t)
              }}
            />
            <HtmlReviewActions tab={props.tab} working={props.working} loadState={props.canvasLoadState} />
            <DownloadMenu tab={props.tab} disabled={!ready()} />
          </Show>
          <Show when={archiveExtension() !== "exe"}>
          <ShareButton tab={props.tab} directory={projectDir() || ""} sessionId={params.id} working={props.working} />
          <Tooltip
            placement="top"
            value={archiveTitle()}
            contentStyle={{ "white-space": "nowrap", "max-width": "none", "z-index": "60" }}
            class="shrink-0"
          >
            <button
              type="button"
              onClick={handleArchiveClick}
              disabled={archiveDisabled()}
              class="flex items-center justify-center transition-opacity"
              classList={{
                "hover:opacity-90 cursor-pointer": !archiveDisabled(),
                "opacity-40 cursor-not-allowed": archiveDisabled(),
              }}
              style={{ width: "60px", height: "32px", "border-radius": "20px", background: "#0A59F7", color: "#FFFFFF", "font-size": "14px", "line-height": "22px", "flex-shrink": "0" }}
            >
              {language.t("actionBar.archive")}
            </button>
          </Tooltip>
          </Show>
        </div>
      </div>
      <ArchiveDialogs target={archiveTarget()} open={archiveDialogOpen()} onClose={() => setArchiveDialogOpen(false)} />
      </>
    }>
      {/* 会话附件沿用 Design 风格。 */}
      <div class="octo-action-bar shrink-0">
        <div class="octo-action-bar-left">
          <Show when={props.onRefresh}>
            <Tooltip value={language.t("actionBar.refreshPreview")} placement="top">
              <button type="button" class="octo-action-btn octo-action-btn-refresh" onClick={props.onRefresh} aria-label={language.t("actionBar.refreshPreview")}>
                <IconRefresh size={16} />
              </button>
            </Tooltip>
          </Show>
        </div>
        <div class="octo-action-bar-right">
          <div class="octo-action-bar-fixed">
            <HtmlReviewActions tab={props.tab} working={props.working} loadState={props.canvasLoadState} />
            <ShareButton tab={props.tab} directory={projectDir() || ""} sessionId={params.id} working={props.working} />
            <Tooltip value={language.t("actionBar.download")} placement="top">
              <button
                type="button"
                class="octo-action-btn octo-action-btn-download"
                onClick={() => {
                  trackInsight("result-download", { source: "attachment", tabType: props.tab.type })
                  void handleAttachmentDownload()
                }}
              >
                <IconActionDownload size={16} />
                <span>{language.t("actionBar.download")}</span>
              </button>
            </Tooltip>
            <Show when={props.onFocusModeToggle}>
              <Tooltip value={props.focusMode ? language.t("actionBar.exitFullscreen") : language.t("actionBar.fullscreen")} placement="top">
                <button
                  type="button"
                  class="octo-action-btn"
                  onClick={props.onFocusModeToggle}
                  aria-label={props.focusMode ? language.t("actionBar.exitFullscreen") : language.t("actionBar.fullscreen")}
                >
                  <Show when={props.focusMode} fallback={
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                      <path d="M2 2h3.5M2 2v3.5" stroke-linecap="round" stroke-linejoin="round" />
                      <path d="M14 2h-3.5M14 2v3.5" stroke-linecap="round" stroke-linejoin="round" />
                      <path d="M2 14h3.5M2 14v-3.5" stroke-linecap="round" stroke-linejoin="round" />
                      <path d="M14 14h-3.5M14 14v-3.5" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  }>
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                      <path d="M6 2h2M6 2v2" stroke-linecap="round" stroke-linejoin="round" />
                      <path d="M8 2h2M10 2v2" stroke-linecap="round" stroke-linejoin="round" />
                      <path d="M6 14h2M6 14v-2" stroke-linecap="round" stroke-linejoin="round" />
                      <path d="M8 14h2M10 14v-2" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </Show>
                </button>
              </Tooltip>
            </Show>
          </div>
        </div>
      </div>
    </Show>
    </>
  )
}

// 预览/代码 分段切换(仅 html/markdown,及内容为导图 shape 的 json)
function ViewModeToggle(props: { mode: TabViewMode; onSet: (mode: TabViewMode) => void }): JSX.Element {
  const language = useLanguage()
  const seg = (mode: TabViewMode, label: string) => {
    const active = () => props.mode === mode
    return (
      <button
        type="button"
        onClick={() => props.onSet(mode)}
        class="px-2.5 py-1 text-xs rounded-md transition-colors"
        style={{
          background: active() ? "var(--octo-surface-page)" : "transparent",
          color: active() ? "var(--octo-text-primary)" : "var(--octo-text-secondary)",
          "font-weight": active() ? "500" : "400",
          "box-shadow": active() ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
        }}
      >
        {label}
      </button>
    )
  }
  return (
    <div
      class="flex items-center gap-0.5 p-0.5 rounded-lg"
      style={{ background: "var(--octo-surface-hover, #f1f1f1)" }}
    >
      {seg("preview", language.t("actionBar.preview"))}
      {seg("source", language.t("actionBar.code"))}
    </div>
  )
}

function DownloadMenu(props: { tab: ResultTab; disabled?: boolean }): JSX.Element {
  const [open, setOpen] = createSignal(false)
  const projectDir = useProjectDir()
  const language = useLanguage()
  let containerRef: HTMLDivElement | undefined

  const onDocClick = (e: MouseEvent) => {
    if (!containerRef) return
    if (!containerRef.contains(e.target as Node)) setOpen(false)
  }
  document.addEventListener("click", onDocClick)
  onCleanup(() => document.removeEventListener("click", onDocClick))

  // uri markdown 卡:预览/编辑用的是本地工作副本(可能已改),「另存为」给的是 MCP 原件(§3);
  // 其余类型沿用按当前内容导出/转格式。
  const options = (): DownloadOption[] =>
    props.tab.source === "uri" && props.tab.type === "markdown"
      ? [{ label: language.t("actionBar.originalFormat"), format: "original", onClick: () => void downloadOriginal(props.tab, projectDir() || "", language.t) }]
      : downloadOptions(props.tab, language.t)

  return (
    <div class="relative" ref={(el) => (containerRef = el)}>
      <ActionBtn
        icon={<IconActionDownload size={14} />}
        label={language.t("actionBar.download")}
        disabled={props.disabled}
        onClick={() => !props.disabled && setOpen((v) => !v)}
      />
      <Show when={open() && !props.disabled}>
        <div
          class="absolute right-0 mt-1 py-1 min-w-[140px] z-10 rounded shadow-md"
          style={{
            background: "var(--octo-surface-page)",
            border: "1px solid var(--octo-border-default)",
            top: "100%",
          }}
        >
          <For each={options()}>
            {(opt) => (
              <button
                type="button"
                class="block w-full text-left px-3 py-1.5 text-xs hover:bg-[var(--octo-brand-a5)]"
                style={{ color: "var(--octo-text-primary)" }}
                onClick={() => {
                  setOpen(false)
                  tracker.interaction({
                    module: "insight",
                    name: "result-download",
                    extend: JSON.stringify({ format: opt.format, tabType: props.tab.type }),
                  })
                  opt.onClick()
                }}
              >
                {opt.label}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}

function IconEditPencil(props: { size?: number }): JSX.Element {
  const s = () => props.size ?? 14
  return (
    <svg viewBox="0 0 16 16" width={s()} height={s()} fill="none" aria-hidden="true">
      <path d="M11 2.5l2.5 2.5L6 12.5 3 13l.5-3L11 2.5z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
    </svg>
  )
}

function ActionBtn(props: {
  icon: JSX.Element
  label: string
  onClick: () => void
  disabled?: boolean
}): JSX.Element {
  return (
    <Tooltip value={props.label} placement="top">
      <button
        type="button"
        onClick={props.onClick}
        disabled={props.disabled}
        aria-label={props.label}
        class="flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors octo-btn-action disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {props.icon}
        <span>{props.label}</span>
      </button>
    </Tooltip>
  )
}
