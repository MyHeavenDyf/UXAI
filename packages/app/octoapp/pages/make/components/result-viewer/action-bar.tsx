import type { JSX } from "solid-js"
import { Show, For, createSignal, createEffect, onCleanup, createMemo, on, onMount } from "solid-js"
import { Portal } from "solid-js/web"
import type { ResultTab } from "./tab-store"
import type { ViewportPreset, PaletteId } from "./html-renderer"
import type { ArtifactExportKind } from "../insight-turn"
import { PALETTE_PRESETS } from "./html-renderer"
import { IconActionCopy, IconActionEdit, IconActionPreview, IconViewportDesktop, IconViewportTablet, IconViewportMobile, IconCanvasEdit, IconBoxSelectEdit, IconLocalModify, IconDownloadNew, IconDropdownChevron, IconAssessment, IconScene3dEdit } from "../../icons"
import { IconRefresh as IconFileRefresh } from "../../icons/design-files-icons"
import { showOctoToast } from "../octo-toast"
import { getDesktopApi } from "../../lib/electron-api"
import { tracker } from "@/utils/tracker"
import { createHtmlAssetsZip } from "../../utils/html-assets-zip"
import { sendTextToAgent } from "../../utils/agent-events"
import { criticReviewBusy, requestCriticReview } from "../../utils/critic-review-state"
import { isCriticPath } from "../../utils/critic-review"
import {
  selectedSkillFor,
  selectAssessmentSkill,
  exitPendingAssessment,
  assessmentStatus,
  pendingAssessment,
  resumeAssessment,
  recordAssessmentTurn,
  clearAssessmentTurn,
  loadPersistedAssessment,
  enterPending,
} from "../../utils/assessment-state"
import { DialogSwitchAssessment } from "../dialog-switch-assessment"
import type { PanelSkill, SkillConfig } from "../skill-config-types"
import { lookupDisplayName } from "../skill-config-types"
import { getSubtypeConfig, isFeatureEnabled, isFeatureEditOnly, type FeatureFlag } from "../../utils/subtype-config"
import { getBridgeConfigForSubtype } from "../../utils/bridge-config"
import { getSubtypeHandler } from "../../utils/subtype-registry"
import { isAssetLibraryLoggedIn } from "../../utils/asset-upload"
import type { AssetUploadRequest } from "./asset-upload-dialog"
import { DownloadCancelledError } from "../../subtype-handlers/default"
import { subtypeUIRegistry } from "../../utils/subtype-ui-registry"
import type { ActionBarButton, SubtypeHandlerContext, ButtonPosition } from "../../subtype-handlers/types"
import { usePixsoTransport, type UploadZipOptions, type PixsoAction } from "@/utils/useZipTransport"
import type { VersionEntry } from "../../utils/history-store"
import { HistoryPanel } from "./history-panel"
import { CanvasVersionPanel } from "./canvas-version-panel"
import { DialogShareArtifact } from "./dialog-share-artifact"
import shareSvg from "../../icons/share.svg"
import { buildShareZip, uploadShareZip, buildShareLink, shareFileName, acquirePageArtifactZip } from "../../utils/share-utils"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useLocal } from "@/context/local"
import { TaskStore } from "@/context/task"
import { useParams } from "@solidjs/router"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { useDialog } from "@opencode-ai/ui/context/dialog"

// Responsive breakpoints for action bar
const ACTION_BAR_COLLAPSE_WIDTH = 600
const ACTION_BAR_WRAP_WIDTH = 480

function extractCodeBlock(text: string, lang: string): string {
  const re = new RegExp("```" + lang + "\\s*\\n([\\s\\S]*?)\\n?```", "i")
  const m = text.match(re)
  return m ? m[1].trim() : text.trim()
}

function copyToClipboard(text: string) {
  navigator.clipboard.writeText(text)
    .then(() => showOctoToast({ title: "已复制" }))
    .catch(console.error)
}

function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").trim() || "untitled"
}

function stripExtension(title: string, ext: string): string {
  const suffix = `.${ext}`
  if (title.toLowerCase().endsWith(suffix.toLowerCase())) {
    return title.slice(0, -suffix.length)
  }
  return title
}

async function downloadBlob(content: string | Uint8Array, filename: string, mimeType: string): Promise<boolean> {
  const blobPart: BlobPart = typeof content === "string" ? content : new Uint8Array(content.buffer as ArrayBuffer, content.byteOffset, content.byteLength)
  const blob = new Blob([blobPart], { type: mimeType })
  const api = getDesktopApi()

  if (api?.saveFilePicker && api?.writeFileBuffer) {
    const chosen = await api.saveFilePicker({ defaultPath: sanitizeFilename(filename) })
    if (!chosen) return false
    const buffer = await blob.arrayBuffer()
    await api.writeFileBuffer(chosen, buffer)
    showOctoToast({ title: "已下载" })
    return true
  }

  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
  showOctoToast({ title: "已下载" })
  return true
}

function markdownTableToCSV(md: string): string {
  const lines = md.split("\n")
  const tableLines = lines.filter((l) => l.trim().startsWith("|"))
  return tableLines
    .filter((l) => !/^\|[\s\-:|]+\|$/.test(l.trim()))
    .map((l) =>
      l
        .trim()
        .slice(1, -1)
        .split("|")
        .map((cell) => `"${cell.trim().replace(/"/g, '""')}"`)
        .join(","),
    )
    .join("\n")
}

function extractDownloadContent(tab: ResultTab): string {
  if (tab.type === "table") return markdownTableToCSV(tab.content)

  const raw = tab.content

  if (tab.type === "svg") {
    const fenceMatch = raw.match(/```(?:xml|svg)?\s*\n([\s\S]*?)\n?```/i)
    if (fenceMatch) return fenceMatch[1].trim()
    const svgMatch = raw.match(/(<svg[\s>][\s\S]*<\/svg>)/i)
    if (svgMatch) return svgMatch[1]
    return raw.trim()
  }

  if (tab.type === "code-snippet") {
    const fenceMatch = raw.match(/```[\w]*\s*\n([\s\S]*?)\n?```/)
    if (fenceMatch) return fenceMatch[1].trim()
    return raw.trim()
  }

  if (tab.type === "html" || tab.type === "deck") {
    const fenceMatch = raw.match(/```html\s*\n([\s\S]*?)\n?```/i)
    if (fenceMatch) return fenceMatch[1].trim()
    return raw.trim()
  }

  return raw
}

function getCodeSnippetExt(content: string): string {
  const fenceMatch = content.match(/```(\w+)\s*\n/)
  if (fenceMatch) {
    const lang = fenceMatch[1].toLowerCase()
    const extMap: Record<string, string> = {
      typescript: "ts", ts: "ts", javascript: "js", js: "js",
      python: "py", py: "py", rust: "rs", go: "go", java: "java",
      css: "css", html: "html", json: "json", yaml: "yaml", yml: "yml",
      toml: "toml", sh: "sh", bash: "sh", sql: "sql",
      tsx: "tsx", jsx: "jsx", vue: "vue", svelte: "svelte",
    }
    return extMap[lang] || lang
  }
  return "txt"
}

function getDownloadInfo(tab: ResultTab): { filename: string; mime: string } {
  switch (tab.type) {
    case "html":
      return { filename: `${stripExtension(tab.title, "html")}.html`, mime: "text/html;charset=utf-8" }
    case "deck":
      return { filename: `${stripExtension(tab.title, "pdf")}.pdf`, mime: "application/pdf" }
    case "svg":
      return { filename: `${stripExtension(tab.title, "svg")}.svg`, mime: "image/svg+xml;charset=utf-8" }
    case "json":
      return { filename: `${stripExtension(tab.title, "json")}.json`, mime: "application/json;charset=utf-8" }
    case "table":
      return { filename: `${stripExtension(tab.title, "csv")}.csv`, mime: "text/csv;charset=utf-8" }
    case "code-snippet":
      const ext = getCodeSnippetExt(tab.content)
      return { filename: `${stripExtension(tab.title, ext)}.${ext}`, mime: "text/plain;charset=utf-8" }
    case "markdown":
    case "markdown-document":
      return { filename: `${stripExtension(tab.title, "md")}.md`, mime: "text/markdown;charset=utf-8" }
    default:
      return { filename: `${stripExtension(tab.title, "txt")}.txt`, mime: "text/plain;charset=utf-8" }
  }
}

const EXPORT_LABELS: Record<ArtifactExportKind, string> = {
  html: "HTML",
  pdf: "PDF",
  zip: "ZIP",
  pptx: "PPTX",
  svg: "SVG",
  md: "Markdown",
  txt: "Text",
  json: "JSON",
  csv: "CSV",
}

const EXPORT_MIME: Record<ArtifactExportKind, string> = {
  html: "text/html;charset=utf-8",
  pdf: "application/pdf",
  zip: "application/zip",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  svg: "image/svg+xml;charset=utf-8",
  md: "text/markdown;charset=utf-8",
  txt: "text/plain;charset=utf-8",
  json: "application/json;charset=utf-8",
  csv: "text/csv;charset=utf-8",
}

function getExportContent(tab: ResultTab, kind: ArtifactExportKind): { content: string | Uint8Array; filename: string } | null {
  const raw = extractDownloadContent(tab)
  const base = stripExtension(tab.title.replace(/[^a-zA-Z0-9一-鿿_-]/g, "_"), kind)
  switch (kind) {
    case "html":
      return { content: raw, filename: `${base}.html` }
    case "svg":
      return { content: raw, filename: `${base}.svg` }
    case "json":
      return { content: raw, filename: `${base}.json` }
    case "csv":
      return { content: markdownTableToCSV(tab.content), filename: `${base}.csv` }
    case "md":
      return { content: raw, filename: `${base}.md` }
    case "txt": {
      const ext = getCodeSnippetExt(tab.content)
      const stripped = stripExtension(tab.title.replace(/[^a-zA-Z0-9一-鿿_-]/g, "_"), ext)
      return { content: raw, filename: `${stripped}.${ext}` }
    }
    case "pdf":
      if (tab.type === "deck") {
        exportDeckAsPDF(tab.content, stripExtension(tab.title, "pdf"))
        return null
      }
      return { content: raw, filename: `${base}.html` }
    default:
      return null
  }
}

function exportDeckAsPDF(content: string, title: string) {
  const html = extractDownloadContent({ type: "deck", content } as ResultTab)
  const printHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
  @page { margin: 0; size: 1920px 1080px; }
  body { margin: 0; padding: 0; }
  .slide { page-break-after: always; width: 1920px; height: 1080px; box-sizing: border-box; overflow: hidden; }
  .slide:last-child { page-break-after: auto; }
</style>
</head>
<body>${html}</body>
</html>`

  const desktopApi = (window as unknown as { api?: { htmlToPdf?: (html: string) => Promise<ArrayBuffer> } }).api
  if (desktopApi?.htmlToPdf) {
    desktopApi.htmlToPdf(printHtml).then(async (buffer) => {
      await downloadBlob(new Uint8Array(buffer), `${title}.pdf`, "application/pdf")
    }).catch(console.error)
    return
  }

  const win = window.open("", "_blank")
  if (!win) return
  win.document.write(printHtml)
  win.document.close()
  win.onload = () => win.print()
}

const VIEWPORT_OPTIONS: { value: ViewportPreset; label: string; icon: JSX.Element }[] = [
  { value: "desktop", label: "桌面", icon: <IconViewportDesktop size={13} /> },
  { value: "desktop-1920", label: "桌面(1920*1080)", icon: <IconViewportDesktop size={13} /> },
  { value: "desktop-1680", label: "桌面(1680*1050)", icon: <IconViewportDesktop size={13} /> },
  { value: "desktop-1440", label: "桌面(1440*1080)", icon: <IconViewportDesktop size={13} /> },
  { value: "desktop-1366", label: "桌面(1366*768)", icon: <IconViewportDesktop size={13} /> },
  { value: "tablet", label: "平板", icon: <IconViewportTablet size={13} /> },
  { value: "mobile", label: "手机", icon: <IconViewportMobile size={13} /> },
]

const MODE_OPTIONS: { value: "preview" | "edit"; label: string; icon: JSX.Element }[] = [
  { value: "preview", label: "预览", icon: <IconActionPreview size={13} /> },
  { value: "edit", label: "源码", icon: <IconActionEdit size={13} /> },
]

/** 画布直接编辑（canvasEditing）的视图下拉：编辑视图（默认）/ 交互预览 / 显示源码（Q1 确认保留） */
const VIEW_OPTIONS: { value: "edit" | "play" | "source"; label: string; icon: JSX.Element }[] = [
  { value: "edit", label: "编辑视图", icon: <IconActionPreview size={13} /> },
  { value: "play", label: "交互预览", icon: <IconActionPreview size={13} /> },
  { value: "source", label: "显示源码", icon: <IconActionEdit size={13} /> },
]

function CanvasEditDropdown(props: {
  tab: ResultTab
  sessionId?: string
  sdkDirectory?: string
  workspaceKind?: import("@/context/server").WorkspaceKind
  observedUrlsGetter?: () => string[]
    onFilesRefresh?: () => void
    iframeElementGetter?: () => HTMLIFrameElement | undefined
    disabled?: boolean
   }): JSX.Element {
  const [open, setOpen] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [actions, setActions] = createSignal<PixsoAction[]>([])
  const [currentOptions, setCurrentOptions] = createSignal<UploadZipOptions | null>(null)
  let btnRef: HTMLButtonElement | undefined
  let menuRef: HTMLDivElement | undefined

  createEffect(() => {
    if (!open()) return
    const handler = (e: MouseEvent) => {
      const target = e.target as Node
      if (menuRef?.contains(target) || btnRef?.contains(target)) return
      setOpen(false)
    }
    const onBlur = () => setOpen(false)
    document.addEventListener("click", handler)
    window.addEventListener("blur", onBlur)
    onCleanup(() => {
      document.removeEventListener("click", handler)
      window.removeEventListener("blur", onBlur)
    })
  })

  const handleClick = async () => {
    if (loading()) return
    
    const handler = getSubtypeHandler(props.tab.subtype)
    if (!handler?.handleCanvasEdit) {
      showOctoToast({ title: "不支持的操作" })
      return
    }

    setLoading(true)
    try {
      const ctx: SubtypeHandlerContext = {
        tab: props.tab,
        sessionId: props.sessionId,
        showOctoToast,
        tracker,
        getDesktopApi,
        extractCodeBlock,
        observedUrlsGetter: props.observedUrlsGetter,
        usePixsoTransport,
        iframeElementGetter: props.iframeElementGetter,
        sdkDirectory: props.sdkDirectory,
        workspaceKind: props.workspaceKind,
        onFilesRefresh: props.onFilesRefresh,
      }
      
      const result = await handler.handleCanvasEdit(ctx)
      
      if (result && typeof result === 'object' && 'options' in result && result.options) {
        const pixsoResult = await usePixsoTransport(result.options)
        setCurrentOptions(() => result.options!)
        setActions(() => pixsoResult.actions)
        setOpen(true)
      }
    } catch (error) {
      console.error("[CanvasEditDropdown] Error:", error)
      showOctoToast({ title: "操作失败", description: String(error) })
    } finally {
      setLoading(false)
    }
  }

  const handleAction = async (action: PixsoAction) => {
    const opts = currentOptions()
    if (!opts) return
    setOpen(false)
    try {
      await action.fn(opts)
    } catch (error) {
      console.error("[CanvasEditDropdown] Action error:", error)
      showOctoToast({ title: "操作失败", description: String(error) })
    }
  }

  return (
    <div class="octo-dropdown">
      <Tooltip placement="top" value="画布编辑" inactive={open()}>
        <button
          ref={btnRef}
          type="button"
          class="octo-action-btn"
          classList={{ "octo-dropdown-disabled": loading(), "octo-dropdown-open": open() }}
          onClick={handleClick}
          disabled={loading()}
        >
          <IconCanvasEdit size={16} />
          <span>{loading() ? "加载中..." : "画布编辑"}</span>
        </button>
      </Tooltip>
      <Show when={open() && actions().length > 0}>
        <Portal mount={document.body}>
          {(() => {
            const rect = btnRef?.getBoundingClientRect()
            return (
              <div
                ref={menuRef}
                class="octo-dropdown-menu"
                style={{
                  top: `${(rect?.bottom ?? 0) + 4}px`,
                  left: `${rect?.left ?? 0}px`,
                }}
                onClick={(e) => {
                  const target = e.target as HTMLElement
                  if (!target.closest("button")) setOpen(false)
                }}
              >
                <For each={actions()}>
                  {(action) => (
                    <button
                      type="button"
                      class="octo-dropdown-item"
                      style={{ "justify-content": "flex-start", "text-align": "left" }}
                      onClick={() => handleAction(action)}
                    >
                      <span>{action.label}</span>
                    </button>
                  )}
                </For>
              </div>
            )
          })()}
        </Portal>
      </Show>
    </div>
  )
}

/** 「可用性检查」调用的技能名:须与技能 SKILL.md 的 name 或技能文件夹名逐字一致,否则不会命中技能命令 */
const USABILITY_SKILL = "任务驱动可用性检查"

function AssessmentDropdown(props: { tab: ResultTab; skillConfig?: SkillConfig; disabled?: boolean; onActivate?: () => void }): JSX.Element {
  // 主对话回复中(props.disabled)沿用原规则整个按钮不可点。DMG 评审进行中只禁用「DMG预审」这一项
  // (SPEC-DES-013:同一个对话一次只评一个页面),按钮与「规范遵从性评估」等其他项照常可用
  const dmgBusy = () => criticReviewBusy()
  // 评审报告与页面快照副本都在 .critic/ 下:不提供「DMG预审」(避免误评审报告本身)
  const showDmg = () => !isCriticPath(props.tab.filePath)

  /** DMG预审:不再往主对话发提示词,由 make 页拍快照、建 octo_critic 子会话执行(SPEC-DES-013) */
  const startDmgReview = () => {
    const filePath = props.tab.filePath ?? ""
    if (!filePath) {
      showOctoToast({ title: "当前页面没有关联文件" })
      return
    }
    tracker.interaction({ module: "design", name: "assessment", extend: JSON.stringify({ skill: "DMG预审" }) })
    requestCriticReview(filePath)
  }
  const [open, setOpen] = createSignal(false)
  const [expanded, setExpanded] = createSignal(false)
  let btnRef: HTMLButtonElement | undefined
  let menuRef: HTMLDivElement | undefined

  createEffect(() => {
    if (!open()) return
    const onDocMouseDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (btnRef?.contains(t) || menuRef?.contains(t)) return
      close()
    }
    const onBlur = () => close()
    document.addEventListener("mousedown", onDocMouseDown, true)
    window.addEventListener("blur", onBlur)
    onCleanup(() => {
      document.removeEventListener("mousedown", onDocMouseDown, true)
      window.removeEventListener("blur", onBlur)
    })
  })

  const close = () => {
    setOpen(false)
    setExpanded(false)
  }

  // 模型回复中(effectiveBusy):按钮禁用,已展开的下拉自动收起
  createEffect(() => {
    if (props.disabled) close()
  })

  const presetSkills = createMemo(() => props.skillConfig?.presetSkills ?? [])
  const dialog = useDialog()
  const selectedSkill = () => selectedSkillFor(props.tab.filePath ?? "")
  const isPendingHere = () => assessmentStatus() === "pending" && pendingAssessment()?.fileKey === props.tab.filePath
  const isPausedHere = () => assessmentStatus() === "paused" && pendingAssessment()?.fileKey === props.tab.filePath

  /** 评估按钮点击*/
  const handleTriggerClick = () => {
    props.onActivate?.()
    if (open()) {
      close()
      return
    }
    if (isPausedHere()) {
      resumeAssessment()
      setOpen(true)
      return
    }
    if (isPendingHere()) {
      setOpen(true)
      return
    }
    void loadPersistedAssessment(props.tab.filePath ?? "").then((data) => {
      if (data) enterPending(data)
      setOpen(true)
    })
  }

  /** 二级菜单项单击 */
  const runAssessment = (skillName: string) => {
    selectAssessmentSkill(props.tab.filePath ?? "", skillName)
    close()
    exitPendingAssessment()
    void sendAssessment(skillName)
  }

  /** 禁用项（原生 disabled）不响应；待修改/暂停中点当前选中项无任何效果 */
  const handleSkillClick = (skill: PanelSkill) => {
    const current = selectedSkill()
    const st = assessmentStatus()
    if (current === skill.label && st !== "idle") return
    if (st === "idle" || !current) {
      runAssessment(skill.label)
      return
    }
    dialog.show(() => (
      <DialogSwitchAssessment
        from={current}
        to={skill.label}
        onCancel={close}
        onContinue={() => runAssessment(skill.label)}
      />
    ))
  }

  /** 以 @ 技能方式发送评估请求（二级 presetSkills 项与一级「可用性检查」共用；DMG预审 已改走 startDmgReview）*/
  const sendAssessment = async (skillName: string) => {
    const fileKey = props.tab.filePath ?? ""
    const filePath = fileKey.replace(/\\/g, "/")
    if (!filePath) {
      showOctoToast({ title: "当前页面没有关联文件" })
      return
    }
    tracker.interaction({ module: "design", name: "assessment", extend: JSON.stringify({ skill: skillName }) })
    recordAssessmentTurn({ fileKey, filePath, skillName })
    const displayName = lookupDisplayName(props.skillConfig?.skill, skillName) ?? skillName
    const dirOf = filePath.slice(0, filePath.lastIndexOf("/") + 1)
    const result = await sendTextToAgent(`\u200b@${skillName}\u200b 评估下这个页面: ${filePath}, 评估结果保存到目录: ${dirOf}`, {
      source: "assessment",
      timeoutMs: 1200000,
      mentions: [{ id: skillName, name: skillName, type: "skill" as const, label: displayName, path: "" }],
    })
    if (!result.ok) {
      if (result.message === "timeout") {
        showOctoToast({ title: "评估仍在进行中", description: "已等待超过 20 分钟，评审数据将在回复完成后自动读取" })
      } else {
        clearAssessmentTurn()
        showOctoToast({ title: "评估发送失败", description: result.message, variant: "error", persistent: true })
      }
    }
  }

  return (
    <div class="octo-dropdown">
      <Tooltip placement="top" value="评估" inactive={open()}>
        <button
          ref={btnRef}
          type="button"
          class="octo-action-btn"
          classList={{ "octo-viewport-btn-active": open() || isPendingHere(), "octo-action-btn-disabled": !!props.disabled }}
          disabled={!!props.disabled}
          onClick={handleTriggerClick}
        >
          <IconAssessment size={16} />
          <span>评估</span>
        </button>
      </Tooltip>
      <Show when={open()}>
        <Portal mount={document.body}>
          {(() => {
            const rect = btnRef?.getBoundingClientRect()
            return (
              <div
                ref={menuRef}
                class="octo-assessment-menu"
                style={{
                  top: `${(rect?.bottom ?? 0) + 4}px`,
                  left: `${rect?.left ?? 0}px`,
                }}
              >
                <button
                  type="button"
                  class={`octo-assessment-item${expanded() ? " octo-assessment-item--active" : ""}`}
                  onClick={() => setExpanded(!expanded())}
                >
                  <span class="octo-assessment-item-text">规范遵从性评估</span>
                </button>
                <Show when={showDmg()}>
                  <button
                    type="button"
                    class="octo-assessment-item"
                    disabled={dmgBusy()}
                    title={dmgBusy() ? "当前对话已有评审在进行" : undefined}
                    onClick={() => {
                      if (dmgBusy()) return
                      close()
                      startDmgReview()
                    }}
                  >
                    <span class="octo-assessment-item-text">{dmgBusy() ? "DMG预审（评审中）" : "DMG预审"}</span>
                  </button>
                </Show>
                <button type="button" class="octo-assessment-item" disabled>
                  <span class="octo-assessment-item-text">美学评估</span>
                </button>
                <button
                  type="button"
                  class={`octo-assessment-item${selectedSkill() === USABILITY_SKILL ? " octo-assessment-item--selected" : ""}`}
                  onClick={() => handleSkillClick({ label: USABILITY_SKILL })}
                >
                  <span class="octo-assessment-item-text">可用性检查</span>
                </button>
                <Show when={expanded()}>
                  <div class="octo-assessment-secondary">
                    <Show when={presetSkills().length === 0}>
                      <div class="octo-assessment-empty">暂无内容</div>
                    </Show>
                    <For each={presetSkills()}>
                      {(skill) => (
                        <button
                          type="button"
                          class={`octo-assessment-item${selectedSkill() === skill.label ? " octo-assessment-item--selected" : ""}`}
                          disabled={skill.enable === false}
                          onClick={() => handleSkillClick(skill)}
                        >
                          <span class="octo-assessment-item-text" title={skill.label}>
                            {lookupDisplayName(props.skillConfig?.skill, skill.label) ?? skill.label}
                          </span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            )
          })()}
        </Portal>
      </Show>
    </div>
  )
}

function Dropdown(props: {
  options: { value: string; label: string; icon: JSX.Element }[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}): JSX.Element {
  const [open, setOpen] = createSignal(false)
  let btnRef: HTMLButtonElement | undefined
  let menuRef: HTMLDivElement | undefined

  const currentOption = () => props.options.find((o) => o.value === props.value) ?? props.options[0]

  createEffect(() => {
    if (!open()) return
    const handler = (e: MouseEvent) => {
      const target = e.target as Node
      if (menuRef?.contains(target) || btnRef?.contains(target)) return
      setOpen(false)
    }
    const onBlur = () => setOpen(false)
    document.addEventListener("click", handler)
    window.addEventListener("blur", onBlur)
    onCleanup(() => {
      document.removeEventListener("click", handler)
      window.removeEventListener("blur", onBlur)
    })
  })

  return (
    <div class="octo-dropdown">
      <button
        ref={btnRef}
        type="button"
        class="octo-dropdown-trigger"
        classList={{ "octo-dropdown-disabled": props.disabled, "octo-dropdown-open": open() }}
        onClick={() => !props.disabled && setOpen(!open())}
      >
        <span>{currentOption().label}</span>
        <IconDropdownChevron size={16} style={{ transform: open() ? "rotate(-180deg)" : "rotate(0deg)", transition: "transform 0.15s ease" }} />
      </button>
      <Show when={open()}>
        <Portal mount={document.body}>
          {(() => {
            const rect = btnRef?.getBoundingClientRect()
            return (
              <div
                ref={menuRef}
                class="octo-dropdown-menu"
                style={{
                  top: `${(rect?.bottom ?? 0) + 4}px`,
                  left: `${rect?.left ?? 0}px`,
                }}
                onClick={(e) => {
                  const target = e.target as HTMLElement
                  if (!target.closest("button")) setOpen(false)
                }}
              >
                <For each={props.options}>
                  {(opt) => (
                    <button
                      type="button"
                      class={`octo-dropdown-item${opt.value === props.value ? " octo-dropdown-item-active" : ""}`}
                      onClick={() => {
                        if (opt.value === props.value) return
                        props.onChange(opt.value)
                        setOpen(false)
                      }}
                    >
                      <span>{opt.label}</span>
                    </button>
                  )}
                </For>
</div>
            )
          })()}
        </Portal>
      </Show>
    </div>
  )
}

export function ActionBar(props: {
    tab: ResultTab
    mode?: "preview" | "edit"
    /** 画布直接编辑：编辑视图（默认）/ 交互预览；仅 canvasEditing 启用的 subtype 传入 */
    interactionMode?: "edit" | "play"
    onInteractionModeChange?: () => void
    /** 撤销/重做（画布直接编辑；getter 需读响应式 tick） */
    canUndo?: () => boolean
    canRedo?: () => boolean
    onUndo?: () => void
    onRedo?: () => void
    /** 未存为版本的手动修改步数（保存状态指示） */
    dirtyCount?: () => number
    /** 「保存」按钮：手动保存版本（Cmd+S 同款）；name = 版本名（命名保存，可选） */
    onManualSave?: (name?: string) => void
    /** 关键节点前先保存（docs/07 二.4）：分享/下载入口调用 */
    onPreSave?: () => Promise<unknown>
    /** 画布直接编辑：评论统计（全部评论 ▾ 的徽标/菜单文案/图钉开关态数据源） */
    commentStats?: () => { total: number; unresolved: number; unread: number; allOpen: boolean; pinsHidden: boolean; pinsVisible: boolean; modeActive: boolean } | null
    viewport?: ViewportPreset
    palette?: PaletteId | null
    editing?: boolean
    modelEditing?: boolean
    scene3dEditing?: boolean
    drawing?: boolean
    commenting?: boolean
    archiving?: boolean
    focusMode?: boolean
    /** 「保存到资产库(局部)」元素选择模式（按钮激活态 / 再次点击退出） */
    assetPicking?: boolean
    onAssetPickToggle?: () => void
    /** 资产库上传弹窗打开中（按钮保持激活态） */
    assetDialogOpen?: boolean
    /** 上报「保存到资产库」上传请求（result-viewer 打开上传弹窗） */
    onAssetUploadRequest?: (req: AssetUploadRequest) => void
    /** 资产库保存进行中（全页面 / 局部共用），禁用下载按钮 + hover 显示「保存中」 */
    assetSaving?: boolean
    onRefresh?: () => void
    onModeChange?: () => void
    onViewportChange?: (vp: ViewportPreset) => void
    onPaletteChange?: (palette: PaletteId | null) => void
    onEditToggle?: () => void
    onModelEditToggle?: () => void
    onScene3dEditToggle?: () => void
    onDrawToggle?: () => void
    onCommentToggle?: () => void
    onArchiveToggle?: () => void
    onFocusModeToggle?: () => void
    observedResourceUrls?: () => string[]
    /** 面板打开时触发（父侧刷新版本列表）；开关状态由 ActionBar 内部持有 */
    onHistoryToggle?: () => void
    historyEntries?: VersionEntry[]
    currentVersionId?: string | null
    onHistorySwitch?: (entry: VersionEntry) => void
    sessionId?: string
    sdkDirectory?: string
    workspaceKind?: import("@/context/server").WorkspaceKind
    skillConfig?: SkillConfig
    onAssessmentActivate?: () => void
    postMessageToIframe?: (data: unknown) => void
    iframeElementGetter?: () => HTMLIFrameElement | undefined
    onFilesRefresh?: () => void
    disabled?: boolean
  }): JSX.Element {
  const sdk = useSDK()
  const sync = useSync()
  const local = useLocal()
  const params = useParams<{ id?: string }>()

  async function handleDownload(option?: string) {
    tracker.interaction({ module: "design", name: "download-file", extend: JSON.stringify({ type: props.tab.type, option: option ?? null }) })
    await props.onPreSave?.()

    const handler = getSubtypeHandler(props.tab.subtype)
    const m = local.model.current()
    const modelKey = m ? { providerID: m.provider.id, modelID: m.id } : undefined
    const ctx = {
      tab: props.tab,
      showOctoToast,
      tracker,
      getDesktopApi,
      extractCodeBlock,
      observedUrlsGetter: props.observedResourceUrls,
      usePixsoTransport,
      sdk,
      modelKey,
      sync,
      sessionId: params.id,
      sdkDirectory: props.sdkDirectory,
    }

    // 节流探测：handler 自报 busy 时静默返回，不 add 任务项、不再调 handleDownload
    if (handler?.isDownloadBusy?.(ctx, option)) return

    const taskId = `download-${Date.now()}`
    TaskStore.add([{
      key: taskId,
      taskId,
      type: "download",
      serviceType: "octo_download",
      name: props.tab.title,
      size: 0,
      status: "in_progress",
      hasProgress: false,
      canCancel: false,
      createdAt: Date.now(),
    }])

    try {
      if (handler?.handleDownload) {
        const handled = await handler.handleDownload(ctx, option)
        if (handled === true) {
          TaskStore.finish([{ key: taskId, status: "completed" }])
          return
        }
      }

      const defaultHandler = getSubtypeHandler('_default')
      await defaultHandler?.handleDownload?.({
        tab: props.tab,
        showOctoToast,
        tracker,
        getDesktopApi,
        extractCodeBlock,
        observedUrlsGetter: props.observedResourceUrls,
        usePixsoTransport,
      })
      TaskStore.finish([{ key: taskId, status: "completed" }])
    } catch (error) {
      if (error instanceof DownloadCancelledError) {
        const item = TaskStore.items().find(i => i.key === taskId)
        if (item) TaskStore.remove(item)
        return
      }
      TaskStore.error([{ key: taskId, status: "error" }])
      showOctoToast({
        title: "下载失败",
        description: error instanceof Error ? error.message : String(error),
        variant: "error"
      })
    }
  }

  const config = createMemo(() => getSubtypeConfig(props.tab.subtype))

  let historyBtnRef: HTMLButtonElement | undefined
  let historyBtnLeftRef: HTMLButtonElement | undefined
  /** 历史面板开关：局部状态（同分辨率 Dropdown 模式）——随 ActionBar 卸载自动销毁，
   *  切 tab/会话不会残留节点，也无需页面级重置 */
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const [historyAnchor, setHistoryAnchor] = createSignal<{ top: number; bottom: number; left: number; right: number } | null>(null)

  /** 「保存」按钮 / Cmd+S 的引导流（M1.2.4，demo openSave 模式）：
   *  不直接落版本——打开版本面板 + 聚焦命名输入，引导用户在面板里命名保存 */
  const openSavePanel = () => {
    // 锚点取历史按钮（与保存相邻，面板出现在按钮组下方）
    const btn = historyBtnLeftRef
    if (btn && !historyOpen()) {
      const r = btn.getBoundingClientRect()
      setHistoryAnchor({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })
      props.onHistoryToggle?.()
      setHistoryOpen(true)
    }
    // 等面板挂载后聚焦命名输入（面板监听该事件；已开时仅聚焦）
    setTimeout(() => window.dispatchEvent(new CustomEvent("octo:version-focus-name")), 0)
  }
  createEffect(() => {
    const onOpenSave = () => {
      if (isCanvasEditing()) openSavePanel()
    }
    window.addEventListener("octo:version-open-save", onOpenSave)
    onCleanup(() => window.removeEventListener("octo:version-open-save", onOpenSave))
  })
  // 画布直接编辑改版：响应式收纳（宽度不足时只显图标、保存状态缩圆点；永不换行/横滚）
  let actionBarRef: HTMLDivElement | undefined
  const [compact, setCompact] = createSignal(false)
  const fitCompact = () => {
    const el = actionBarRef
    if (!el) return
    const need = el.scrollWidth > el.clientWidth + 1
    if (need !== compact()) setCompact(need)
  }
  onMount(() => {
    const el = actionBarRef
    if (!el) return
    fitCompact()
    const ro = new ResizeObserver(fitCompact)
    ro.observe(el)
    onCleanup(() => ro.disconnect())
  })
  // 切到源码模式或进入局部修改时收起面板
  createEffect(on(() => props.mode, (m) => {
    if (m === "edit") setHistoryOpen(false)
  }, { defer: true }))
  createEffect(() => {
    if (props.editing) setHistoryOpen(false)
  })
  // 画布直接编辑：切到交互预览时收起面板
  createEffect(() => {
    if (props.interactionMode === "play") setHistoryOpen(false)
  })

  /** 统一判断：feature 是否在当前模式下可见（editOnly 的 feature 只在预览模式显示） */
  const featureVisible = (flag: FeatureFlag): boolean => {
    if (!isFeatureEnabled(flag)) return false
    if (isFeatureEditOnly(flag) && currentMode() !== "preview") return false
    return true
  }

  const canToggleMode = () => featureVisible(config().features.modeToggle) && props.tab.type === "html"
  const showViewport = () => featureVisible(config().features.viewport) && props.tab.type === "html" && currentMode() === "preview"
  const showRefreshButton = () => featureVisible(config().features.refresh)
  const showLocalEdit = () => featureVisible(config().features.localEdit) && showViewport()
  const showModelEdit = () => featureVisible(config().features.modelEdit) && showViewport()
  const showScene3dEdit = () => featureVisible(config().features.scene3dEdit ?? false) && showViewport()
  const showDrawEdit = () => featureVisible(config().features.drawEdit) && showViewport()
  const showCanvasEdit = () => featureVisible(config().features.canvasEdit) && showViewport()
  const showAssessment = () => featureVisible(config().features.assessment) && props.tab.type === "html" && !!props.tab.filePath
  const showComment = () => featureVisible(config().features.comment) && showViewport()
  const showArchive = () => featureVisible(config().features.archive) && showViewport()
  const showDownload = () => featureVisible(config().features.download)
  const showFullscreen = () => featureVisible(config().features.fullscreen)
  const showHistory = () => featureVisible(config().features.history) && props.tab.type === "html" && !!props.tab.filePath && !props.tab.fromAttachment
  const shouldShowCopy = () =>
    props.tab.type === "table" ||
    props.tab.type === "markdown" ||
    props.tab.type === "markdown-document" ||
    props.tab.type === "json" ||
    props.tab.type === "text" ||
    props.tab.type === "code-snippet"

  const currentMode = () => props.mode ?? "preview"
  const currentViewport = () => props.viewport ?? "desktop"

  // ── 画布直接编辑（canvasEditing）的视图状态 ─────────────────────────────
  const isCanvasEditing = () =>
    isFeatureEnabled(config().features.canvasEditing ?? false) &&
    props.interactionMode !== undefined &&
    !!props.onInteractionModeChange
  /** 视图下拉当前值：源码 > 交互预览 > 编辑视图 */
  const viewValue = (): "edit" | "play" | "source" => {
    if (currentMode() === "edit") return "source"
    return props.interactionMode === "play" ? "play" : "edit"
  }
  const handleViewChange = (v: string) => {
    if (v === "source") {
      if (currentMode() !== "edit") props.onModeChange?.()
      return
    }
    // 编辑视图 / 交互预览：先退出源码模式，再按需翻转 interactionMode
    if (currentMode() === "edit") props.onModeChange?.()
    const wantPlay = v === "play"
    const isPlay = props.interactionMode === "play"
    if (wantPlay !== isPlay) props.onInteractionModeChange?.()
  }

  // ── 评论 ▾ 分体按钮（M1.2.7）：数据源 commentStats，动作走 window 事件（html-renderer 持有评论状态）──
  const [commentMenuOpen, setCommentMenuOpen] = createSignal(false)
  const commentStats = () => props.commentStats?.() ?? null
  const allCommentsOpen = () => !!commentStats()?.allOpen
  /** 评论拾取模式激活（ActionBar 评论图标 = 底栏工具组的一员：切换评论模式，非全部评论浮窗） */
  const commentModeActive = () => !!commentStats()?.modeActive
  const commentCount = () => commentStats()?.total ?? 0
  const unresolvedCommentCount = () => commentStats()?.unresolved ?? 0
  const pinsVisible = () => !!commentStats()?.pinsVisible
  createEffect(() => {
    if (props.interactionMode === "play") setCommentMenuOpen(false)
  })
  // 全部评论打开时收起历史面板（M1.2.5 同款互斥）
  createEffect(() => {
    if (allCommentsOpen()) setHistoryOpen(false)
  })
  createEffect(on(() => props.tab.id, () => setCommentMenuOpen(false)))

  // ── 分享 ────────────────────────────
  const shareLoggedIn = () => !!localStorage.getItem("uiplusToken")
  const showShare = () => featureVisible(config().features.share ?? false) && !!props.tab.filePath
  const [shareOpen, setShareOpen] = createSignal(false)
  const [shareAnchor, setShareAnchor] = createSignal<{ top: number; bottom: number; left: number; right: number } | null>(null)
  let shareBtnRef: HTMLButtonElement | undefined
  const shareName = () => shareFileName({ type: props.tab.type, filePath: props.tab.filePath, content: props.tab.content }, props.tab.title)

  const handleShareToggle = () => {
    if (!shareLoggedIn()) return
    void props.onPreSave?.()
    const opening = !shareOpen()
    if (opening && shareBtnRef) {
      const r = shareBtnRef.getBoundingClientRect()
      setShareAnchor({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })
      tracker.interaction({ module: "design", name: "share-artifact", extend: JSON.stringify({ type: props.tab.type }) })
    }
    setShareOpen(opening)
  }

  const createShareLink = async () => {
    const zip = props.tab.subtype === "page"
      ? await acquirePageArtifactZip(props.tab.filePath, props.sdkDirectory ?? "", props.sessionId ?? params.id)
      : await buildShareZip(
          { type: props.tab.type, filePath: props.tab.filePath, content: props.tab.content },
          props.observedResourceUrls?.() ?? [],
        )
    const { uniqueId } = await uploadShareZip(zip, shareName())
    return buildShareLink(uniqueId)
  }
  
  // 获取自定义按钮配置
  const handler = getSubtypeHandler(props.tab.subtype)
  const uiConfig = createMemo(() => handler?.components?.actionBar)

  // 自定义下载 subtype 的选项（prototype 双路线等）；仅旧 DownloadButton 使用
  const downloadOptions = createMemo(() => handler?.downloadOptions ?? [])

  const shouldReplaceDefaultButtons = () => uiConfig()?.replaceDefaultButtons ?? false
  
  const customButtons = createMemo(() => {
    const config = uiConfig()
    if (!config) return []
    
    if (config.replaceDefaultButtons && config.customButtons) {
      return config.customButtons
    }
    
    return config.extraButtons ?? []
  })
  
  // 按位置分组按钮
  const buttonsByPosition = createMemo(() => {
    const buttons = customButtons()
    const positions: ButtonPosition[] = [
      'start', 'after-refresh', 'after-mode-toggle', 'after-viewport',
      'after-edit', 'after-download', 'after-archive', 'before-comment', 'before-history', 'before-fullscreen', 'end'
    ]
    
    const groups: Record<string, ActionBarButton[]> = {}
    positions.forEach(pos => groups[pos] = [])
    
    buttons.forEach(button => {
      const pos = button.position ?? 'end'
      if (!groups[pos]) groups[pos] = []
      groups[pos].push(button)
    })
    
    // 对每个位置的按钮按 order 排序
    Object.keys(groups).forEach(pos => {
      groups[pos].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    })
    
    return groups
  })
  
  // 渲染指定位置的按钮
  const renderButtonsAtPosition = (position: ButtonPosition): JSX.Element[] => {
    const buttons = buttonsByPosition()[position] || []
    return buttons.map(button => renderCustomButton(button)).filter(Boolean) as JSX.Element[]
  }
  
  // 渲染自定义按钮
  const renderCustomButton = (button: ActionBarButton): JSX.Element | null => {
    const ctx: SubtypeHandlerContext = {
      tab: props.tab,
      showOctoToast,
      tracker,
      getDesktopApi,
      extractCodeBlock,
      observedUrlsGetter: props.observedResourceUrls,
      usePixsoTransport,
      postMessageToIframe: (data: unknown) => props.postMessageToIframe?.(data),
      // 会话上下文:自定义按钮要定位会话目录时用(如 fastui 导出代码包)。
      // 与 handleDownload 的 ctx 取法一致 —— sessionId 走路由参数。
      sessionId: props.sessionId ?? params.id,
      sdkDirectory: props.sdkDirectory,
    }
    
    const isVisible = typeof button.visible === 'function' 
      ? button.visible(ctx) 
      : (button.visible ?? true)
    
    if (!isVisible) return null
    
    const isDisabled = typeof button.disabled === 'function'
      ? button.disabled(ctx)
      : (button.disabled ?? false)
    
    const isActive = () => typeof button.active === 'function'
      ? !!(button.active as (ctx: SubtypeHandlerContext) => boolean)(ctx)
      : !!(button.active ?? false)

    const resolveIcon = () => {
      const raw = typeof button.icon === 'function'
        ? (button.icon as (ctx: SubtypeHandlerContext) => JSX.Element | string)(ctx)
        : button.icon
      return typeof raw === 'string' ? <span>{raw}</span> : raw
    }

    const resolveLabel = () =>
      typeof button.label === 'function'
        ? (button.label as (ctx: SubtypeHandlerContext) => string)(ctx)
        : button.label

    const resolveTitle = () => {
      const tip = typeof button.tooltip === 'function'
        ? (button.tooltip as (ctx: SubtypeHandlerContext) => string)(ctx)
        : button.tooltip
      return tip ?? resolveLabel()
    }
    
    return (
      <Tooltip placement="top" value={resolveTitle()}>
        <button
          type="button"
          class={`octo-action-btn ${button.variant === 'primary' ? 'octo-action-btn-primary' : ''} ${button.variant === 'danger' ? 'octo-action-btn-danger' : ''}`}
          classList={{ "octo-viewport-btn-active": isActive() }}
          onClick={() => button.onClick?.(ctx)}
          disabled={isDisabled}
        >
          {resolveIcon()}
          <span>{resolveLabel()}</span>
        </button>
      </Tooltip>
    )
  }

  return (
    <>
    <div class="octo-action-bar" ref={actionBarRef} data-canvas-compact={isCanvasEditing() && compact() ? "true" : undefined}>
      <div class="octo-action-bar-left">
        {renderButtonsAtPosition('start')}
        {showRefreshButton() && props.onRefresh && (
          <Tooltip placement="top" value="刷新预览">
            <button
              type="button"
              class="octo-action-btn octo-action-btn-refresh"
              onClick={props.onRefresh}
            >
              <IconFileRefresh size={16} />
            </button>
          </Tooltip>
        )}
        {canToggleMode() && props.onModeChange && (
          <>
            <div class="shrink-0" style={{ width: "1px", height: "10px", "border-radius": "9px", background: "#c9c9c9", margin: "0 8px" }} />
            <Show
              when={isCanvasEditing()}
              fallback={
                <Dropdown
                  options={MODE_OPTIONS}
                  value={currentMode()}
                  onChange={() => props.onModeChange!()}
                />
              }
            >
              <div style={{ display: "inline-flex" }} title="编辑视图：点选即可直接修改；交互预览：像用户一样点击页面，不可修改（P）">
                <Dropdown
                  options={VIEW_OPTIONS}
                  value={viewValue()}
                  onChange={(v) => handleViewChange(v)}
                />
              </div>
            </Show>
          </>
        )}
        {showViewport() && props.onViewportChange && (
          <>
            <div class="shrink-0" style={{ width: "1px", height: "10px", "border-radius": "9px", background: "#c9c9c9", margin: "0 8px" }} />
            <Dropdown
              options={VIEWPORT_OPTIONS}
              value={currentViewport()}
              onChange={(v) => props.onViewportChange!(v as ViewportPreset)}
            />
          </>
        )}
        {isCanvasEditing() && (
          <>
            {/* 撤销 · 重做 */}
            <div class="shrink-0" style={{ width: "1px", height: "10px", "border-radius": "9px", background: "#c9c9c9", margin: "0 8px" }} />
            <Tooltip placement="top" value="撤销 Cmd+Z">
              <button type="button" class="octo-action-btn" disabled={!props.canUndo?.()} onClick={() => props.onUndo?.()}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 14L4 9l5-5" />
                  <path d="M4 9h10a6 6 0 010 12h-3" />
                </svg>
              </button>
            </Tooltip>
            <Tooltip placement="top" value="重做 Shift+Cmd+Z">
              <button type="button" class="octo-action-btn" disabled={!props.canRedo?.()} onClick={() => props.onRedo?.()}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M15 14l5-5-5-5" />
                  <path d="M20 9H10a6 6 0 000 12h3" />
                </svg>
              </button>
            </Tooltip>
            {/* 保存状态 · 保存 */}
            <div class="shrink-0" style={{ width: "1px", height: "10px", "border-radius": "9px", background: "#c9c9c9", margin: "0 8px" }} />
            <span
              class="octo-canvas-save-state"
              data-dirty={(props.dirtyCount?.() ?? 0) > 0}
              title={(props.dirtyCount?.() ?? 0) > 0
                ? `${props.dirtyCount!()} 处未保存 · 停止编辑 2 分钟或连续编辑 15 分钟后自动生成版本；Cmd+S 手动保存`
                : "没有未保存的修改"}
            >
              {(props.dirtyCount?.() ?? 0) > 0 ? `${props.dirtyCount!()} 处未保存` : "已保存"}
            </span>
            {props.onManualSave && (
              <Tooltip placement="top" value="保存为新版本 Cmd+S">
                <button type="button" class="octo-action-btn" onClick={() => openSavePanel()}>
                  <span>保存</span>
                </button>
              </Tooltip>
            )}
            {/* 历史（canvasEditing 挪到左侧与保存放一起） */}
            {showHistory() && props.onHistoryToggle && (
              <>
                <div class="shrink-0 octo-canvas-hsep" style={{ width: "1px", height: "10px", "border-radius": "9px", background: "#c9c9c9", margin: "0 8px" }} />
                <Tooltip placement="top" value="版本历史">
                  <button
                    ref={historyBtnLeftRef}
                    type="button"
                    class="octo-action-btn"
                    classList={{ "octo-viewport-btn-active": historyOpen(), "octo-action-btn-disabled": !!props.disabled }}
                    disabled={!!props.disabled}
                    onClick={() => {
                      const opening = !historyOpen()
                      if (historyBtnLeftRef && opening) {
                        const r = historyBtnLeftRef.getBoundingClientRect()
                        setHistoryAnchor({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })
                        props.onHistoryToggle?.()
                      }
                      setHistoryOpen(opening)
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                      <circle cx="8" cy="8" r="6" />
                      <path d="M8 5v3l2 2" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                    <span>历史</span>
                  </button>
                </Tooltip>
              </>
            )}
          </>
        )}
      </div>
      <div class="octo-action-bar-right">
        {/* Collapsible buttons - can become icons */}
        <div class="octo-action-bar-collapsible">
          {showScene3dEdit() && props.onScene3dEditToggle && (
            <Tooltip placement="top" value="3D编辑">
              <button
                type="button"
                class="octo-action-btn"
                classList={{ "octo-viewport-btn-active": !!props.scene3dEditing }}
                onClick={props.onScene3dEditToggle}
              >
                <IconScene3dEdit size={16} />
                <span>3D编辑</span>
              </button>
            </Tooltip>
          )}
          {showLocalEdit() && props.onEditToggle && (
            <Tooltip placement="top" value="局部修改">
              <button
                type="button"
                class="octo-action-btn"
                classList={{ "octo-viewport-btn-active": !!props.editing }}
                onClick={props.onEditToggle}
              >
                <IconLocalModify size={16} />
                <span>局部修改</span>
              </button>
            </Tooltip>
          )}
          {showModelEdit() && props.onModelEditToggle && (
            <Tooltip placement="top" value="局部修改">
              <button
                type="button"
                class="octo-action-btn"
                classList={{ "octo-viewport-btn-active": !!props.modelEditing }}
                onClick={props.onModelEditToggle}
              >
                <IconLocalModify size={16} />
                <span>局部修改</span>
              </button>
            </Tooltip>
          )}
          {showDrawEdit() && props.onDrawToggle && (
            <Tooltip placement="top" value="框选编辑">
              <button
                type="button"
                class="octo-action-btn"
                classList={{ "octo-viewport-btn-active": !!props.drawing }}
                onClick={props.onDrawToggle}
              >
                <IconBoxSelectEdit size={16} />
                <span>框选编辑</span>
              </button>
            </Tooltip>
          )}
          {showCanvasEdit() && (
            <CanvasEditDropdown
              tab={props.tab}
              sessionId={props.sessionId}
              sdkDirectory={props.sdkDirectory}
              workspaceKind={props.workspaceKind}
              observedUrlsGetter={props.observedResourceUrls}
              onFilesRefresh={props.onFilesRefresh}
              iframeElementGetter={props.iframeElementGetter}
            />
          )}
          {showAssessment() && (
            <AssessmentDropdown tab={props.tab} skillConfig={props.skillConfig} disabled={props.disabled} onActivate={props.onAssessmentActivate} />
          )}
          <Show when={shouldShowCopy()}>
            <Tooltip placement="top" value="复制">
              <button type="button" class="octo-action-btn" onClick={() => {
                tracker.interaction({ module: "design", name: "copy-content", extend: JSON.stringify({ type: props.tab.type }) })
                copyToClipboard(props.tab.content)
              }}>
                <IconActionCopy size={13} />
                <span>复制</span>
              </button>
            </Tooltip>
          </Show>
          <Show when={showDownload() && props.tab.type !== "local-file" && props.tab.type !== "html"}>
            <ExportButton tab={props.tab} onPrimaryDownload={handleDownload} />
          </Show>
          <Show when={showDownload() && props.tab.type === "html"}>
            {/* downloadUI: "legacy"（自定义下载 subtype：prototype/page/gts/gts-ep/components/fastui）
                用原下载按钮；"default"（缺省：_default/shadcn/demo/demoedit/3d）用「保存到资产库」新下拉 */}
            <Show
              when={config().features.downloadUI === "legacy"}
              fallback={
                <AssetDownloadButton
                  tab={props.tab}
                  mode={currentMode()}
                  observedUrls={props.observedResourceUrls}
                  assetPicking={props.assetPicking}
                  assetDialogOpen={props.assetDialogOpen}
                  onAssetUploadRequest={props.onAssetUploadRequest}
                  onAssetPickToggle={props.onAssetPickToggle}
                  saving={props.assetSaving}
                  onDownload={(option?: string) => handleDownload(option)}
                />
              }
            >
              <DownloadButton
                options={downloadOptions()}
                onDownload={(option?: string) => handleDownload(option)}
              />
            </Show>
          </Show>
          {renderButtonsAtPosition('after-download')}
          {/* 分享（M1.2.6：挪到「下载」后；阶段二再加「到在线设计」） */}
          {showShare() && (
            <Tooltip placement="top" value="分享">
              <button
                ref={shareBtnRef}
                type="button"
                class="octo-action-btn"
                classList={{ "octo-viewport-btn-active": shareOpen(), "octo-action-btn-disabled": !shareLoggedIn() || !!props.disabled }}
                disabled={!shareLoggedIn() || !!props.disabled}
                onClick={handleShareToggle}
              >
                <img src={shareSvg} width="14" height="14" alt="" style={{ "flex-shrink": "0" }} />
                <span>分享</span>
              </button>
            </Tooltip>
          )}
        </div>

        {/* Fixed buttons - always stay as text */}
        <div class="octo-action-bar-fixed">
          <Show when={!shouldReplaceDefaultButtons()}>
            {showViewport() && props.onPaletteChange && (
            <div class="flex items-center gap-[2px] mr-1 hidden">
              <Tooltip placement="top" value="默认配色">
                <button
                  type="button"
                  class="octo-viewport-btn"
                  classList={{ "octo-viewport-btn-active": !props.palette }}
                  onClick={() => props.onPaletteChange!(null)}
                >
                  <span style={{ "font-size": "11px", "font-weight": 600, color: "inherit" }}>A</span>
                </button>
              </Tooltip>
              <For each={PALETTE_PRESETS}>
                {(p) => (
                  <Tooltip placement="top" value={p.label}>
                    <button
                      type="button"
                      class="octo-viewport-btn"
                      classList={{ "octo-viewport-btn-active": props.palette === p.id }}
                      onClick={() => props.onPaletteChange!(props.palette === p.id ? null : p.id)}
                    >
                      <span class="flex items-center gap-[1px]">
                        <For each={p.colors.slice(0, 2)}>
                          {(c) => <span style={{ width: "6px", height: "6px", "border-radius": "50%", background: c, display: "inline-block" }} />}
                        </For>
                      </span>
                    </button>
                  </Tooltip>
                )}
              </For>
            </div>
          )}
          {renderButtonsAtPosition('before-comment')}
          {/* 评论入口：canvasEditing = 评论 ▾（全部评论 / 隐藏图钉）；旧链路保留标注模式 */}
          <Show
            when={isCanvasEditing() && showComment()}
            fallback={
              showComment() && props.onCommentToggle && (
                <Tooltip placement="top" value="标注">
                  <button
                    type="button"
                    class="octo-action-btn"
                    classList={{ "octo-viewport-btn-active": !!props.commenting }}
                    onClick={props.onCommentToggle}
                  >
                    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path d="M2 18L2 10C2 5.58172 5.58172 2 10 2C14.4183 2 18 5.58172 18 10C18 14.4183 14.4183 18 10 18L2 18Z" fill-rule="evenodd" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.25" />
                    </svg>
                    <span>标注</span>
                  </button>
                </Tooltip>
              )
            }
          >
            <div class="octo-cmt-group" style={{ position: "relative", display: "inline-flex", "align-items": "center", gap: "1px" }}>
              <Tooltip placement="top" value="评论模式 C（点击元素添加评论）">
                <button
                  type="button"
                  class="octo-action-btn"
                  classList={{ "octo-viewport-btn-active": commentModeActive() }}
                  style={{ width: "32px", padding: "0", "justify-content": "center" }}
                  onClick={() => window.dispatchEvent(new CustomEvent("octo:toggle-comment-mode"))}
                >
                  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M2 18L2 10C2 5.58172 5.58172 2 10 2C14.4183 2 18 5.58172 18 10C18 14.4183 14.4183 18 10 18L2 18Z" fill-rule="evenodd" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.25" />
                  </svg>
                  <Show when={unresolvedCommentCount() > 0}>
                    <span style={{ position: "absolute", right: "3px", top: "5px", width: "6px", height: "6px", "border-radius": "50%", background: "#2F6BFF", border: "1px solid #fff" }} />
                  </Show>
                </button>
              </Tooltip>
              <button
                type="button"
                class="octo-action-btn"
                style={{ width: "18px", height: "32px", padding: "0", "font-size": "10px", "line-height": "1", color: "#8a90a0", "justify-content": "center" }}
                aria-haspopup="menu"
                title="评论选项"
                onClick={() => setCommentMenuOpen(!commentMenuOpen())}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" style={{ display: "block" }}>
                  <path d="M2.5 3.8L5 6.3l2.5-2.5" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>
              <Show when={commentMenuOpen()}>
                <div style={{ position: "absolute", right: "0", top: "38px", display: "flex", "flex-direction": "column", "min-width": "210px", padding: "6px", "z-index": "30", background: "#fff", "border-radius": "10px", "box-shadow": "0 4px 18px rgba(20,30,60,.16)" }}>
                  <button type="button" style={{ border: 0, background: "none", "text-align": "left", padding: "9px 12px", "border-radius": "8px", "font-size": "13px", color: "#1A1D26", cursor: "pointer", display: "flex", "justify-content": "space-between", gap: "16px" }} onClick={() => { setCommentMenuOpen(false); window.dispatchEvent(new CustomEvent("octo:toggle-all-comments")) }}>
                    <span>显示全部评论</span>
                    <span style={{ color: "#8a90a0" }}>{commentCount() || ""}</span>
                  </button>
                  <button type="button" style={{ border: 0, background: "none", "text-align": "left", padding: "9px 12px", "border-radius": "8px", "font-size": "13px", color: "#1A1D26", cursor: "pointer" }} onClick={() => { setCommentMenuOpen(false); window.dispatchEvent(new CustomEvent("octo:toggle-comment-pins")) }}>
                    {commentStats()?.pinsVisible ? "隐藏评论图钉" : "显示评论图钉"}
                  </button>
                </div>
              </Show>
            </div>
          </Show>
          {showArchive() && props.onArchiveToggle && (
            <Tooltip placement="top" value="归档">
              <button
                type="button"
                class="octo-action-btn octo-action-btn-archive"
                classList={{ "octo-action-btn-archive-active": !!props.archiving }}
                onClick={props.onArchiveToggle}
              >
                <span>归档</span>
              </button>
            </Tooltip>
          )}
          {renderButtonsAtPosition('before-history')}
          {showHistory() && props.onHistoryToggle && !isCanvasEditing() && (
            <Tooltip placement="top" value="历史版本">
              <button
                ref={historyBtnRef}
                type="button"
                class="octo-action-btn"
                classList={{ "octo-viewport-btn-active": historyOpen(), "octo-action-btn-disabled": !!props.disabled }}
                disabled={!!props.disabled}
                onClick={() => {
                  const opening = !historyOpen()
                  if (historyBtnRef && opening) {
                    const r = historyBtnRef.getBoundingClientRect()
                    setHistoryAnchor({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })
                    props.onHistoryToggle?.()
                  }
                  setHistoryOpen(opening)
                }}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                  <circle cx="8" cy="8" r="6" />
                  <path d="M8 5v3l2 2" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
                <span>历史</span>
              </button>
            </Tooltip>
          )}
          {renderButtonsAtPosition('after-archive')}
          {renderButtonsAtPosition('before-fullscreen')}
          <Show when={showFullscreen() && props.tab.type !== "design-plan" && props.onFocusModeToggle}>
            <Tooltip placement="top" value={props.focusMode ? "退出全屏" : "全屏"}>
              <button
                type="button"
                class="octo-action-btn"
                classList={{ "octo-viewport-btn-active": !!props.focusMode }}
                onClick={props.onFocusModeToggle}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                  <Show when={props.focusMode} fallback={
                    <>
                      <path d="M2 2h3.5M2 2v3.5" stroke-linecap="round" stroke-linejoin="round" />
                      <path d="M14 2h-3.5M14 2v3.5" stroke-linecap="round" stroke-linejoin="round" />
                      <path d="M2 14h3.5M2 14v-3.5" stroke-linecap="round" stroke-linejoin="round" />
                      <path d="M14 14h-3.5M14 14v-3.5" stroke-linecap="round" stroke-linejoin="round" />
                    </>
                  }>
                    <path d="M6 2h2M6 2v2" stroke-linecap="round" stroke-linejoin="round" />
                    <path d="M8 2h2M10 2v2" stroke-linecap="round" stroke-linejoin="round" />
                    <path d="M6 14h2M6 14v-2" stroke-linecap="round" stroke-linejoin="round" />
                    <path d="M8 14h2M10 14v-2" stroke-linecap="round" stroke-linejoin="round" />
                  </Show>
                </svg>
              </button>
            </Tooltip>
          </Show>
          </Show>
          {renderButtonsAtPosition('end')}
        </div>
      </div>
    </div>
    <Show when={historyOpen() && historyAnchor() && (isCanvasEditing() ? historyBtnLeftRef : historyBtnRef) && showHistory()}>
      <Show
        when={isCanvasEditing()}
        fallback={
          <HistoryPanel
            anchorRect={historyAnchor()!}
            entries={props.historyEntries ?? []}
            currentId={props.currentVersionId ?? null}
            onSwitch={props.onHistorySwitch!}
            onClose={() => setHistoryOpen(false)}
            ignoreRef={() => (isCanvasEditing() ? historyBtnLeftRef : historyBtnRef)}
          />
        }
      >
        <CanvasVersionPanel
          anchorRect={historyAnchor()!}
          entries={props.historyEntries ?? []}
          currentId={props.currentVersionId ?? null}
          dirtyCount={() => props.dirtyCount?.() ?? 0}
          onSwitch={props.onHistorySwitch!}
          onManualSave={(name) => props.onManualSave?.(name)}
          onClose={() => setHistoryOpen(false)}
          ignoreRef={() => historyBtnLeftRef}
        />
      </Show>
    </Show>
    <Show when={shareOpen() && shareAnchor()}>
      <DialogShareArtifact
        anchorRect={shareAnchor()!}
        onClose={() => setShareOpen(false)}
        fileName={shareName()}
        createLink={createShareLink}
        ignoreRef={() => shareBtnRef}
      />
    </Show>
    </>
  )
}

function ExportButton(props: {
  tab: ResultTab
  onPrimaryDownload: () => Promise<void>
}): JSX.Element {
  const [open, setOpen] = createSignal(false)
  const exports = () => props.tab.exports
  let btnRef: HTMLButtonElement | undefined

  const hasMultiple = () => {
    const e = exports()
    return e && e.length > 1
  }

  const handleExport = async (kind: ArtifactExportKind) => {
    tracker.interaction({ module: "design", name: "export-file", extend: JSON.stringify({ type: props.tab.type, format: kind }) })
    const result = getExportContent(props.tab, kind)
    if (result) await downloadBlob(result.content, result.filename, EXPORT_MIME[kind])
    setOpen(false)
  }

  return (
    <Show
      when={hasMultiple()}
      fallback={
        <Tooltip placement="top" value="下载">
          <button type="button" class="octo-action-btn octo-action-btn-download" onClick={props.onPrimaryDownload}>
            <IconDownloadNew size={16} />
            <span>下载</span>
          </button>
        </Tooltip>
      }
    >
      <div class="relative" style={{ display: "inline-flex" }}>
        <Tooltip placement="top" value="导出" inactive={open()}>
          <button
            ref={btnRef}
            type="button"
            class="octo-action-btn octo-action-btn-download"
            onClick={() => setOpen(!open())}
          >
            <IconDownloadNew size={16} />
            <span>导出</span>
          </button>
        </Tooltip>
        <Show when={open()}>
          <Portal mount={document.body}>
            {(() => {
              const rect = btnRef?.getBoundingClientRect()
              return (
                <div
                  class="fixed z-[99999] rounded-lg overflow-hidden"
                  style={{
                    top: `${(rect?.bottom ?? 0) + 4}px`,
                    left: `${rect?.left ?? 0}px`,
                    background: "#ffffff",
                    border: "1px solid var(--octo-border-default, #E5E7EB)",
                    "box-shadow": "var(--octo-shadow-md, 0 4px 16px rgba(0,0,0,0.08))",
                    animation: "octo-pop-in 120ms var(--octo-ease-out, cubic-bezier(0.23, 1, 0.32, 1))",
                  }}
                  onClick={(e) => {
                    const target = e.target as HTMLElement
                    if (!target.closest("button")) setOpen(false)
                  }}
                >
                  <For each={exports()}>
                    {(kind) => (
                      <button
                        type="button"
                        class="w-full text-left px-3 py-1.5 text-xs hover:bg-[var(--octo-surface-hover,#F5F5F5)]"
                        style={{ color: "var(--octo-text-primary, #191919)" }}
                        onClick={() => handleExport(kind)}
                      >
                        {EXPORT_LABELS[kind]}
                      </button>
                    )}
                  </For>
                </div>
              )
            })()}
          </Portal>
        </Show>
      </div>
    </Show>
  )
}

/**
 * HTML tab 下载按钮：点击进入激活态并展开下拉（样式同评估下拉，仅 hover 无激活态）。
 *
 * 三项：
 *  - 下载到本地：原下载流程（handleDownload，含 TaskStore）
 *  - 保存到资产库(全页面)：上报上传请求 → result-viewer 打开上传弹窗（内嵌
 *    agentPage/asset-upload iframe，确认时上传原下载 ZIP；uiplusToken 登录态限定）
 *  - 保存到资产库(局部)：进入元素选择模式（onAssetPickToggle，仅预览模式显示）
 *
 * 局部选择模式 / 上传弹窗打开时按钮保持激活态，再次点击退出选择模式；
 * 保存进行中按钮禁用 + hover「保存中」。
 */
function AssetDownloadButton(props: {
  tab: ResultTab
  mode: "preview" | "edit"
  observedUrls?: () => string[]
  assetPicking?: boolean
  assetDialogOpen?: boolean
  onAssetUploadRequest?: (req: AssetUploadRequest) => void
  onAssetPickToggle?: () => void
  saving?: boolean
  onDownload: (option?: string) => Promise<void>
}): JSX.Element {
  const [open, setOpen] = createSignal(false)
  let btnRef: HTMLButtonElement | undefined
  let menuRef: HTMLDivElement | undefined

  /** 点击下载按钮与气泡以外的区域时关闭（气泡挂载在 body 门户，需同时校验气泡自身）。
   *  点击落在预览 iframe 内时父文档收不到 mousedown，用 window blur 兜底（焦点切入 iframe 即触发）；
   *  mousedown 走捕获阶段，避免被中间容器的 stopPropagation 挡住 */
  createEffect(() => {
    if (!open()) return
    const onDocMouseDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (btnRef?.contains(t) || menuRef?.contains(t)) return
      setOpen(false)
    }
    const onBlur = () => setOpen(false)
    document.addEventListener('mousedown', onDocMouseDown, true)
    window.addEventListener('blur', onBlur)
    onCleanup(() => {
      document.removeEventListener('mousedown', onDocMouseDown, true)
      window.removeEventListener('blur', onBlur)
    })
  })

  const handleTriggerClick = () => {
    // 局部选择模式：点击下载按钮退出
    if (props.assetPicking) {
      setOpen(false)
      props.onAssetPickToggle?.()
      return
    }
    setOpen(!open())
  }

  /** 全页面保存请求：ZIP 在上传弹窗确认时构建（createHtmlAssetsZip 同原下载参数） */
  const buildFullPageRequest = (): AssetUploadRequest => ({
    variant: "full",
    title: "保存到资产库(全页面)",
    name: `${stripExtension(props.tab.title, "html")}.zip`,
    buildZip: () => {
      tracker.interaction({ module: "design", name: "save-to-asset-full" })
      return createHtmlAssetsZip({
        htmlContent: extractDownloadContent(props.tab),
        htmlFilePath: props.tab.filePath || "",
        htmlFileNameInZip: `${stripExtension(props.tab.title, "html")}.html`,
        observedUrls: props.observedUrls?.() || [],
      })
    },
  })

  const handlePick = async (kind: "local" | "full" | "partial") => {
    setOpen(false)
    if (kind === "local") {
      await props.onDownload()
      return
    }
    if (kind === "partial") {
      props.onAssetPickToggle?.()
      return
    }
    props.onAssetUploadRequest?.(buildFullPageRequest())
  }

  const assetDisabled = () => !isAssetLibraryLoggedIn()

  return (
    <div class="octo-dropdown">
      <Tooltip placement="top" value={props.saving ? "保存中" : "下载"} inactive={open()}>
        <button
          ref={btnRef}
          type="button"
          class="octo-action-btn octo-action-btn-download"
          classList={{
            "octo-viewport-btn-active": open() || !!props.assetPicking || !!props.assetDialogOpen,
            "octo-action-btn-disabled": !!props.saving,
          }}
          disabled={!!props.saving}
          onClick={handleTriggerClick}
        >
          <IconDownloadNew size={16} />
          <span>下载</span>
        </button>
      </Tooltip>
      <Show when={open()}>
        <Portal mount={document.body}>
          {(() => {
            const rect = btnRef?.getBoundingClientRect()
            return (
              <div
                ref={menuRef}
                class="octo-assessment-menu"
                style={{
                  top: `${(rect?.bottom ?? 0) + 4}px`,
                  left: `${rect?.left ?? 0}px`,
                }}
              >
                <button
                  type="button"
                  class="octo-assessment-item"
                  disabled={!!props.saving}
                  onClick={() => void handlePick("local")}
                >
                  <span class="octo-assessment-item-text">下载到本地</span>
                </button>
                <button
                  type="button"
                  class="octo-assessment-item"
                  disabled={assetDisabled() || !!props.saving}
                  onClick={() => void handlePick("full")}
                >
                  <span class="octo-assessment-item-text">保存到资产库(全页面)</span>
                </button>
                <Show when={props.mode === "preview" && getBridgeConfigForSubtype(props.tab.subtype).injectEdit}>
                  <button
                    type="button"
                    class="octo-assessment-item"
                    disabled={assetDisabled() || !!props.saving}
                    onClick={() => void handlePick("partial")}
                  >
                    <span class="octo-assessment-item-text">保存到资产库(局部)</span>
                  </button>
                </Show>
              </div>
            )
          })()}
        </Portal>
      </Show>
    </div>
  )
}

/**
 * 自定义下载 subtype（hasCustomDownload = true）的原版下载按钮：
 * downloadOptions > 1 项 → 带箭头选项下拉（如 prototype 的 Eview-React / Eview UI）；
 * 否则普通按钮直接 handleDownload()（gts/components/fastui/page 等）。
 * 与「保存到资产库」新下拉互斥——本次改造仅针对 default 分支的下载。
 */
function DownloadButton(props: {
  options: { value: string; label: string }[]
  onDownload: (option?: string) => Promise<void>
}): JSX.Element {
  const [open, setOpen] = createSignal(false)
  let btnRef: HTMLButtonElement | undefined
  let menuRef: HTMLDivElement | undefined

  /** 点击下载按钮与气泡以外的区域时关闭（气泡挂载在 body 门户，需同时校验气泡自身）。
   *  点击落在预览 iframe 内时父文档收不到 mousedown，用 window blur 兜底（焦点切入 iframe 即触发）；
   *  mousedown 走捕获阶段，避免被中间容器的 stopPropagation 挡住 */
  createEffect(() => {
    if (!open()) return
    const onDocMouseDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (btnRef?.contains(t) || menuRef?.contains(t)) return
      setOpen(false)
    }
    const onBlur = () => setOpen(false)
    document.addEventListener('mousedown', onDocMouseDown, true)
    window.addEventListener('blur', onBlur)
    onCleanup(() => {
      document.removeEventListener('mousedown', onDocMouseDown, true)
      window.removeEventListener('blur', onBlur)
    })
  })

  const hasMultiple = () => props.options.length > 1

  const handlePick = async (value?: string) => {
    setOpen(false)
    await props.onDownload(value)
  }

  return (
    <Show
      when={hasMultiple()}
      fallback={
        <Tooltip placement="top" value="下载">
          <button type="button" class="octo-action-btn octo-action-btn-download" onClick={() => handlePick()}>
            <IconDownloadNew size={16} />
            <span>下载</span>
          </button>
        </Tooltip>
      }
    >
      <div class="octo-dropdown">
        <Tooltip placement="top" value="下载" inactive={open()}>
          <button
            ref={btnRef}
            type="button"
            class="octo-action-btn octo-action-btn-download"
            classList={{ "octo-dropdown-open": open() }}
            style={{ width: "auto" }}
            onClick={() => setOpen(!open())}
          >
            <IconDownloadNew size={16} />
            <span>下载</span>
            <IconDropdownChevron size={16} style={{ transform: open() ? "rotate(-180deg)" : "rotate(0deg)", transition: "transform 0.15s ease" }} />
          </button>
        </Tooltip>
        <Show when={open()}>
          <Portal mount={document.body}>
            {(() => {
              const rect = btnRef?.getBoundingClientRect()
              return (
                <div
                  ref={menuRef}
                  class="octo-dropdown-menu"
                  style={{
                    top: `${(rect?.bottom ?? 0) + 4}px`,
                    left: `${rect?.left ?? 0}px`,
                  }}
                  onClick={(e) => {
                    const target = e.target as HTMLElement
                    if (!target.closest("button")) setOpen(false)
                  }}
                >
                  <For each={props.options}>
                    {(opt) => (
                      <button
                        type="button"
                        class="octo-dropdown-item"
                        style={{ "justify-content": "flex-start", "text-align": "left" }}
                        onClick={() => handlePick(opt.value)}
                      >
                        <span>{opt.label}</span>
                      </button>
                    )}
                  </For>
                </div>
              )
            })()}
          </Portal>
        </Show>
      </div>
    </Show>
  )
}