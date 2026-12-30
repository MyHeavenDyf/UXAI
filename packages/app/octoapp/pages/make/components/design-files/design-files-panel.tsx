import {
  createEffect,
  createMemo,
  Show,
  onCleanup,
  createSignal,
  on,
  batch,
} from "solid-js"
import type { JSX } from "solid-js"
import { Virtualizer } from "virtua/solid"
import { Popover as Kobalte } from "@kobalte/core/popover"
import { useGlobalSDK } from "@/context/global-sdk"
import { useSDK } from "@/context/sdk"
import { useLocal } from "@/context/local"
import { showInsightNotice } from "@/pages/insight/components/insight-notice"
import { externalUploadErrorMessage, validateFileForExternal } from "@/pages/insight/lib/upload"
import { useUploadRiskGate } from "@/components/upload-risk-gate"
import { tracker } from "@/utils/tracker"
import {
  createArtifactFileStore,
  type ArtifactFile,
  type ArtifactFileKind,
  type ArtifactCategory,
  type ModifiedSection,
} from "../../utils/artifact-file-store"
import {
  fetchArtifactList,
  deleteArtifactFile,
  deleteArtifactBatch,
  archiveArtifacts,
  uploadArtifactFile,
  uploadArtifactFolder,
  fetchArtifactContent,
  formatTimestamp,
  pathToLocalUrl,
  type FolderUploadFile,
} from "../../utils/artifact-file-api"
import { artifactRefreshKey, createArtifactRequestVersion, shouldResetSessionView } from "../../utils/artifact-refresh"
import { showOctoToast } from "../../components/octo-toast"
import { Spinner } from "@opencode-ai/ui/spinner"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { useWorkspaceKind } from "@/hooks/use-workspace-kind"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { PreviewPane } from "./preview-pane"
import { Breadcrumb } from "./breadcrumb"
import { DesignFilesToolbar } from "./design-files-toolbar"
import emptyPng from "../../icons/empty.png"
import emptyFolderPng from "../../icons/empty_folder.png"
import { IconChevronDown, IconSortArrow, IconTableEllipsis, IconUpload, IconFolder, IconFile, IconRefresh } from "../../icons/design-files-icons"
import { getFileIcon } from "../../icons/file-type-icons"
import { getDesktopApi } from "../../lib/electron-api"
import { dirname, basename, joinPath } from "../../utils/references"

const kindToI18nKey = (kind: ArtifactFileKind): string => {
  const capitalized = kind.charAt(0).toUpperCase() + kind.slice(1)
  return `designFiles.kind${capitalized}`
}

async function deletePanelStateFile(htmlPath: string): Promise<void> {
  const api = getDesktopApi()
  if (!api?.deleteFile) return
  try {
    const statePath = joinPath(dirname(htmlPath), '.' + basename(htmlPath) + '.panel-state.json')
    await api.deleteFile(statePath)
  } catch { /* silent — don't block deletion */ }
}

const modifiedSectionToI18nKey = (section: ModifiedSection): string => {
  const map: Record<ModifiedSection, string> = {
    today: "timeToday",
    yesterday: "timeYesterday",
    previous7Days: "timePrevious7Days",
    previous30Days: "timePrevious30Days",
    older: "timeOlder",
  }
  return `designFiles.${map[section]}`
}

function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

// Explorer 式两层数据模型:数据层全量列表常驻 store (排序/分组/全选仍基于完整列表),
// 渲染层虚拟化 (virtua Virtualizer 只挂载可见行)。行布局用 grid 复刻原 table 的列宽。
const ROW_COLUMNS = "48px minmax(0, 45fr) minmax(0, 30fr) minmax(0, 25fr) 60px"
const HEADER_ROW_HEIGHT = 56
const FILE_ROW_HEIGHT = 78

// 展平后的面板行:分组头 + 文件行,供 Virtualizer 统一虚拟化
type PanelRow =
  | { type: "section"; key: string; title: string; collapsed: boolean; onToggle?: () => void }
  | { type: "file"; key: string; file: ArtifactFile; category: ArtifactCategory; canDelete: boolean }

interface Props {
  sessionId: string
  fileDropDivider?: HTMLDivElement
  refreshKey?: number
  /** 面板当前是否可见(ResultViewer 在非 files 视图下只用 CSS 隐藏)。不可见时不发列表请求。 */
  visible?: boolean
  onOpenFile: (file: ArtifactFile) => void
  onAddToSession?: (file: ArtifactFile) => void
  onAddToNewSession?: (file: ArtifactFile) => void
  onCloseTabsByPath?: (paths: string[]) => void
  onRemoveAttachmentsByPath?: (paths: string[]) => void
  onFilesRefresh?: () => void
}

export function DesignFilesPanel(props: Props): JSX.Element {
  const globalSDK = useGlobalSDK()
  const sdk = useSDK()
  const local = useLocal()
  const dialog = useDialog()
  const language = useLanguage()
  // 代码工作区:列表/上传按项目级解析 (scope=project),面板不随 session 切换而重置
  const workspaceKind = useWorkspaceKind()
  const projectScope = () => workspaceKind() === "code"
  const fileStore = createArtifactFileStore(props.sessionId)
  const [isDragOver, setIsDragOver] = createSignal(false)
  let fileDropArea: HTMLDivElement | undefined
  const [emptyUploadOpen, setEmptyUploadOpen] = createSignal(false)
  let fileInputRef!: HTMLInputElement
  let folderInputRef!: HTMLInputElement

  // 外网模型上传风险确认:点击「上传」或拖入文件时,若当前模型为外网(isExternal),先弹风险提示弹框,
  // 确认后才执行上传。内网模型不拦截。
  const { request, gate } = useUploadRiskGate({ module: "design" })
  const requestUploadFile = () => request(() => fileInputRef?.click())
  const requestUploadFolder = () => request(() => folderInputRef?.click())

  const isExternal = createMemo(() => !!local.model.current()?.isExternal)

  // 代码工作区「拉取/提交代码」:git 经桌面端 git-command IPC 执行(白名单子命令),
  // 浏览器 dev 环境无 window.api.gitCommand 时按钮保持禁用。
  // gitMissing 区分「机器上没找到 git 二进制」与「目录不是代码仓/未关联远程」；
  // 置灰提示统一走 i18n（designFiles.gitUnavailable）。
  const [gitAvailable, setGitAvailable] = createSignal(false)
  const [gitMissing, setGitMissing] = createSignal(false)
  const [gitBusy, setGitBusy] = createSignal<"pull" | "commit" | null>(null)

  // 外网模型上传限制:仅允许 .txt .html .md .png .jpg .jpeg,单文件 ≤ 2MB;不符合 toast 提示并跳过
  function checkExternalFile(file: File): boolean {
    if (!local.model.current()?.isExternal) return true
    const err = validateFileForExternal(file)
    if (err) {
      showInsightNotice(
        "info",
        language.t("toast.insight.uploadFailed", {
          name: file.name,
          message: externalUploadErrorMessage(err, language.t),
        }),
      )
      return false
    }
    return true
  }

  const PREVIEW_MIN = 150
  const LIST_MIN = 390
  const [previewRatio, setPreviewRatio] = createSignal(0.5)
  const [containerW, setContainerW] = createSignal(0)
  let rowRef: HTMLDivElement | undefined

  // 预览宽度 = 比例 × 容器宽（默认与文件列表各占一半），clamp 保证列表/预览最小宽度
  const previewWidth = createMemo(() => {
    const w = containerW()
    if (w - LIST_MIN < PREVIEW_MIN) return PREVIEW_MIN
    return Math.max(PREVIEW_MIN, Math.min(w - LIST_MIN, previewRatio() * w))
  })

  createEffect(() => {
    if (!rowRef) return
    const el = rowRef
    const update = () => setContainerW(el.getBoundingClientRect().width)
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    onCleanup(() => ro.disconnect())
  })

  function handlePreviewDividerMouseDown(e: MouseEvent) {
    e.preventDefault()
    if (!rowRef) return
    const rect = rowRef.getBoundingClientRect()
    if (rect.width - LIST_MIN < PREVIEW_MIN) return
    const overlay = document.createElement("div")
    overlay.style.cssText = "position:fixed;inset:0;z-index:9999;cursor:col-resize;background:transparent;"
    document.body.appendChild(overlay)
    const onMove = (ev: MouseEvent) => {
      setPreviewRatio((rect.right - ev.clientX) / rect.width)
    }
    const onUp = () => {
      overlay.remove()
      overlay.removeEventListener("mousemove", onMove)
      overlay.removeEventListener("mouseup", onUp)
    }
    overlay.addEventListener("mousemove", onMove)
    overlay.addEventListener("mouseup", onUp)
  }

  // session 切换重置 + 导航/分类变化重拉。
  // Project scope 的资源身份不含 sessionId:切换会话不重扫项目文件树;但目录/分类/项目目录变化仍刷新。
  // Session scope 保留会话切换时的数据清理与重载。
  // visible 纳入身份:不可见时不发请求,重新可见时身份变化触发一次刷新。
  const visible = () => props.visible ?? true
  const resourceKey = () => artifactRefreshKey({
    serverUrl: globalSDK.url,
    directory: sdk.directory,
    projectScope: projectScope(),
    sessionId: props.sessionId,
    path: fileStore.store.currentPath,
    category: fileStore.store.currentCategory,
    visible: visible(),
  })
  // 请求版本号:旧请求晚于新请求返回时不能覆盖新数据,也不能提前关闭新请求的 Loading。
  const requestVersion = createArtifactRequestVersion()
  let lastSessionId = props.sessionId

  createEffect(on(resourceKey, () => {
    const sessionChanged = shouldResetSessionView(lastSessionId, props.sessionId, projectScope())
    lastSessionId = props.sessionId
    if (sessionChanged) {
      batch(() => {
        fileStore.navigateToTopLevel()
        fileStore.clearKindFilter()
        fileStore.setGeneratedFiles([])
        fileStore.setUploadedFiles([])
        fileStore.setPreviewFile(null)
      })
    }
    if (!visible()) return
    void refresh()
  }))

  // refreshKey 仅响应后续变化;首次挂载由上面的主 Effect 负责,避免首屏重复请求。
  createEffect(on(
    () => props.refreshKey,
    () => {
      if (!visible()) return
      void refresh()
    },
    { defer: true },
  ))

  // git remote -v 有输出(是代码仓且已关联远程)才启用拉取/提交按钮;非代码仓/无远程/spawn 失败均禁用
  createEffect(on(
    [() => sdk.directory, projectScope],
    () => {
      void detectGit()
    }
  ))

  const refresh = async () => {
    const category = fileStore.store.currentCategory
    const path = fileStore.store.currentPath
    const scope = projectScope() ? ("project" as const) : undefined
    // 记录本次请求的资源身份;返回时身份若已变化(切换 Session/目录/分类/Server),结果作废。
    const identity = resourceKey()
    const token = requestVersion.next()
    const isCurrent = () => requestVersion.isCurrent(token) && resourceKey() === identity

    fileStore.setLoading(true)
    fileStore.setError(null)
    try {
      if (!category) {
        if (scope) {
          const genResult = await fetchArtifactList(globalSDK.url, sdk.directory, props.sessionId, "generated", undefined, false, scope)
          if (!isCurrent()) return
          fileStore.setGeneratedFiles(genResult.files)
          fileStore.setUploadedFiles([])
        } else {
          const [genResult, uplResult] = await Promise.all([
            fetchArtifactList(globalSDK.url, sdk.directory, props.sessionId, "generated"),
            fetchArtifactList(globalSDK.url, sdk.directory, props.sessionId, "uploaded"),
          ])
          if (!isCurrent()) return
          fileStore.setGeneratedFiles(genResult.files)
          fileStore.setUploadedFiles(uplResult.files)
        }
      } else {
        const result = await fetchArtifactList(
          globalSDK.url,
          sdk.directory,
          props.sessionId,
          category,
          path,
          undefined,
          scope,
        )
        if (!isCurrent()) return
        if (category === "generated") {
          fileStore.setGeneratedFiles(result.files)
          fileStore.setUploadedFiles([])
        } else {
          fileStore.setUploadedFiles(result.files)
          fileStore.setGeneratedFiles([])
        }
      }
      fileStore.setError(null)
    } catch (err) {
      if (!isCurrent()) return
      console.error("[DesignFilesPanel] refresh failed:", err)
      const message = err instanceof Error ? err.message : String(err)
      fileStore.setError(message)
    } finally {
      // 只有最新请求才能关闭 Loading,避免旧请求结束时把新请求的加载态提前清掉。
      if (requestVersion.isCurrent(token)) fileStore.setLoading(false)
    }
  }

  const handleDelete = async (file: ArtifactFile) => {
    dialog.show(() => (
      <Dialog title={language.t("file.delete.title")} fit class="delete-dialog">
        <span class="text-[14px] leading-[22px] leading-[22px]" style={{ color: "rgba(0,0,0,0.9)" }}>
          {language.t("file.delete.confirm", { name: file.name })}
        </span>
        <div class="flex justify-end gap-2" style={{ "margin-top": "12px" }}>
          <Button variant="ghost" size="large" class="delete-dialog-btn" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="large"
            class="delete-dialog-btn delete-dialog-btn-primary"
            onClick={() => {
              void doDelete(file)
              dialog.close()
            }}
          >
            {language.t("file.delete.button")}
          </Button>
        </div>
      </Dialog>
    ))
  }

  const doDelete = async (file: ArtifactFile) => {
    try {
      await deleteArtifactFile(globalSDK.url, sdk.directory, file.path)
      void deletePanelStateFile(file.path)
      fileStore.deleteFile(file.path)

      const previewFile = fileStore.previewFile()
      if (previewFile?.path === file.path) {
        fileStore.setPreviewFile(null)
      }

      props.onCloseTabsByPath?.([file.path])
      props.onRemoveAttachmentsByPath?.([file.path])

      showOctoToast({ title: language.t("fileManager.toast.deleted"), description: file.name })
      tracker.interaction({ module: "design", name: "files-delete-file" })
      props.onFilesRefresh?.()
    } catch (err) {
      showOctoToast({
        title: language.t("fileManager.toast.deleteFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const handleBatchDelete = async () => {
    const files = fileStore.selectedUploadedFiles()
    if (files.length === 0) return

    dialog.show(() => (
      <Dialog title={language.t("file.delete.title")} fit class="delete-dialog">
        <span class="text-[14px] leading-[22px] leading-[22px]" style={{ color: "rgba(0,0,0,0.9)" }}>
          {language.t("file.delete.plural.confirm", { count: files.length })}
        </span>
        <div class="flex justify-end gap-2" style={{ "margin-top": "12px" }}>
          <Button variant="ghost" size="large" class="delete-dialog-btn" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="large"
            class="delete-dialog-btn delete-dialog-btn-primary"
            onClick={() => {
              void doBatchDelete(files)
              dialog.close()
            }}
          >
            {language.t("file.delete.button")}
          </Button>
        </div>
      </Dialog>
    ))
  }

  const doBatchDelete = async (paths: string[]) => {
    try {
      const result = await deleteArtifactBatch(globalSDK.url, sdk.directory, paths)
      for (const path of paths) {
        void deletePanelStateFile(path)
        fileStore.deleteFile(path)
      }
      fileStore.clearSelection()

      const previewFile = fileStore.previewFile()
      if (previewFile && paths.includes(previewFile.path)) {
        fileStore.setPreviewFile(null)
      }

      props.onCloseTabsByPath?.(paths)
      props.onRemoveAttachmentsByPath?.(paths)

      showOctoToast({
        title: language.t("fileManager.toast.deleted"),
        description: language.t("fileManager.toast.deletedCount", { count: result.deleted }),
      })
      tracker.interaction({ module: "design", name: "files-batch-delete", extend: JSON.stringify({ count: result.deleted }) })
      props.onFilesRefresh?.()
    } catch (err) {
      showOctoToast({
        title: language.t("fileManager.toast.deleteFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const handleBatchDownload = async () => {
    const files = Array.from(fileStore.store.selected)
    if (files.length === 0) return

    try {
      const blob = await archiveArtifacts(globalSDK.url, sdk.directory, files)
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `artifacts-${new Date().toISOString().slice(0, 10)}.zip`
      a.click()
      URL.revokeObjectURL(url)
      tracker.interaction({ module: "design", name: "files-batch-download", extend: JSON.stringify({ count: files.length }) })
    } catch (err) {
      showOctoToast({
        title: language.t("fileManager.toast.downloadFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  async function handleFolderDownload(file: ArtifactFile) {
    try {
      const blob = await archiveArtifacts(globalSDK.url, sdk.directory, [file.path])
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `${file.name}.zip`
      a.click()
      URL.revokeObjectURL(url)
      tracker.interaction({ module: "design", name: "files-download-folder" })
    } catch (err) {
      showOctoToast({
        title: language.t("fileManager.toast.downloadFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  async function handleDownload(file: ArtifactFile) {
    try {
      const content = await fetchArtifactContent(globalSDK.url, sdk.directory, file.path)
      const blob = content.encoding === "base64"
        ? await fetch(`data:${content.mimeType};base64,${content.content}`).then(r => r.blob())
        : new Blob([content.content], { type: content.mimeType })

      if ((window as any).api?.saveFilePicker) {
        const filePath = await (window as any).api.saveFilePicker({
          defaultPath: file.name,
        })
        if (!filePath) return
        await (window as any).api.writeFileBuffer(filePath, await blob.arrayBuffer())
        showOctoToast({ title: language.t("fileManager.toast.downloadDone"), description: file.name })
        tracker.interaction({ module: "design", name: "files-download-file" })
        return
      }

      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = file.name
      a.click()
      URL.revokeObjectURL(url)
      showOctoToast({ title: language.t("fileManager.toast.downloadDone"), description: file.name })
      tracker.interaction({ module: "design", name: "files-download-file" })
    } catch (err) {
      showOctoToast({
        title: language.t("fileManager.toast.downloadFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const handleOpenFile = (file: ArtifactFile) => {
    props.onOpenFile(file)
    tracker.interaction({ module: "design", name: "files-open-in-tab" })
  }

  const handlePreview = (file: ArtifactFile) => {
    if (file.isFolder) return
    fileStore.setPreviewFile(file)
    tracker.interaction({ module: "design", name: "files-preview-file" })
  }

  const handleOpenInExplorer = (file: ArtifactFile) => {
    const api = (window as any).api
    if (typeof api?.showItemInFolder !== "function") {
      showOctoToast({
        title: language.t("designFiles.openFailed"),
        description: language.t("designFiles.unsupported"),
        variant: "error",
      })
      return
    }
    api.showItemInFolder(file.path)
    tracker.interaction({ module: "design", name: "files-open-in-explorer" })
  }

  // git 执行入口:桌面端 git-command IPC;不可用(浏览器 dev/无目录)或 spawn 级失败返回 undefined。
  // IPC 报 GIT_NOT_FOUND(主进程没找到 git 二进制)时置 gitMissing 供置灰提示区分真因。
  async function runGit(args: string[]): Promise<{ ok: boolean; code: number; stdout: string; stderr: string } | undefined> {
    const api = getDesktopApi()
    const dir = sdk.directory
    if (!api?.gitCommand || !dir) return undefined
    try {
      return await api.gitCommand(dir, args)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message.startsWith("GIT_NOT_FOUND")) {
        setGitMissing(true)
        setGitAvailable(false)
        console.error("[DesignFilesPanel] git not found:", message)
        return undefined
      }
      console.error("[DesignFilesPanel] git spawn failed:", args.join(" "), err)
      return undefined
    }
  }

  async function detectGit() {
    if (!projectScope()) return
    setGitMissing(false)
    const result = await runGit(["remote", "-v"])
    if (gitMissing()) return
    setGitAvailable(!!result && result.ok && result.stdout.trim() !== "")
  }

  const gitBusyGuard = () => gitBusy() !== null || !gitAvailable()

  async function handleGitPull() {
    if (gitBusyGuard()) return
    setGitBusy("pull")
    try {
      const result = await runGit(["pull", "--rebase"])
      if (result?.ok) {
        showOctoToast({ title: language.t("designFiles.pullDone"), description: result.stdout.trim().split("\n")[0] || undefined })
        tracker.interaction({ module: "design", name: "files-git-pull" })
        await refresh()
        props.onFilesRefresh?.()
      } else {
        showOctoToast({
          title: language.t("designFiles.pullFailed"),
          description: result ? result.stderr.trim() || `exit ${result.code}` : language.t("designFiles.unsupported"),
          variant: "error",
        })
      }
    } finally {
      setGitBusy(null)
      void detectGit()
    }
  }

  async function handleGitCommitPush() {
    if (gitBusyGuard()) return
    setGitBusy("commit")
    try {
      const addResult = await runGit(["add", "."])
      if (!addResult?.ok) {
        showOctoToast({
          title: language.t("designFiles.commitFailed"),
          description: addResult ? addResult.stderr.trim() || `exit ${addResult.code}` : language.t("designFiles.unsupported"),
          variant: "error",
        })
        return
      }
      const commitResult = await runGit(["commit", "-m", "octoagent commit"])
      if (!commitResult) {
        showOctoToast({
          title: language.t("designFiles.commitFailed"),
          description: language.t("designFiles.unsupported"),
          variant: "error",
        })
        return
      }
      // nothing to commit:本地无新变更(可能存在未推送提交),继续 push
      if (!commitResult.ok && !/nothing to commit/i.test(commitResult.stderr + commitResult.stdout)) {
        showOctoToast({
          title: language.t("designFiles.commitFailed"),
          description: commitResult.stderr.trim() || `exit ${commitResult.code}`,
          variant: "error",
        })
        return
      }
      // push.default=upstream
      const pushResult = await runGit(["-c", "push.default=upstream", "push"])
      if (!pushResult?.ok) {
        showOctoToast({
          title: language.t("designFiles.pushFailed"),
          description: pushResult ? pushResult.stderr.trim() || `exit ${pushResult.code}` : language.t("designFiles.unsupported"),
          variant: "error",
        })
        return
      }
      showOctoToast({ title: language.t("designFiles.commitDone") })
      tracker.interaction({ module: "design", name: "files-git-commit-push" })
      await refresh()
      props.onFilesRefresh?.()
    } finally {
      setGitBusy(null)
      void detectGit()
    }
  }

  const handleUpload = async (files: FileList) => {
    const filtered = Array.from(files).filter(checkExternalFile)
    if (filtered.length === 0) return
    const currentPath = fileStore.isTopLevel() ? "" : fileStore.store.currentPath
    const desktopApi = (window as any).api
    const baseDir = sdk.directory
    if (
      baseDir &&
      projectScope() &&
      typeof desktopApi?.copyFileToProjectDir === "function" &&
      typeof desktopApi?.getPathForFile === "function"
    ) {
      let okCount = 0
      let failedCount = 0
      for (const file of filtered) {
        let srcPath = ""
        try {
          srcPath = desktopApi.getPathForFile(file)
        } catch {
          srcPath = ""
        }
        if (!srcPath) {
          failedCount++
          showOctoToast({
            title: language.t("designFiles.uploadFailed"),
            description: language.t("designFiles.pathUnavailable", { name: file.name }),
          })
          continue
        }
        try {
          await desktopApi.copyFileToProjectDir(srcPath, baseDir, currentPath, file.name)
          okCount++
          tracker.interaction({ module: "design", name: "files-upload-file", extend: JSON.stringify({ count: 1 }) })
        } catch (err) {
          failedCount++
          showOctoToast({
            title: language.t("designFiles.uploadFailed"),
            description: err instanceof Error ? err.message : String(err),
          })
        }
      }
      if (okCount > 0) {
        showOctoToast({
          title: language.t("designFiles.uploaded"),
          description: language.t("designFiles.fileCount", { count: okCount }),
        })
      }
      if (okCount > 0) {
        await refresh()
        props.onFilesRefresh?.()
      }
      return
    }
    if (
      baseDir &&
      typeof desktopApi?.copyFileToSessionUploads === "function" &&
      typeof desktopApi?.getPathForFile === "function"
    ) {
      let okCount = 0
      let failedCount = 0
      for (const file of filtered) {
        let srcPath = ""
        try {
          srcPath = desktopApi.getPathForFile(file)
        } catch {
          srcPath = ""
        }
        if (!srcPath) {
          failedCount++
          showOctoToast({
            title: language.t("designFiles.uploadFailed"),
            description: language.t("designFiles.pathUnavailable", { name: file.name }),
          })
          continue
        }
        try {
          await desktopApi.copyFileToSessionUploads(srcPath, baseDir, props.sessionId, currentPath, file.name)
          okCount++
          tracker.interaction({ module: "design", name: "files-upload-file", extend: JSON.stringify({ count: 1 }) })
        } catch (err) {
          failedCount++
          showOctoToast({
            title: language.t("designFiles.uploadFailed"),
            description: err instanceof Error ? err.message : String(err),
          })
        }
      }
      if (okCount > 0) {
        showOctoToast({
          title: language.t("designFiles.uploaded"),
          description: language.t("designFiles.fileCount", { count: okCount }),
        })
      }
      if (okCount > 0) {
        await refresh()
        props.onFilesRefresh?.()
      }
      return
    }

    for (const file of filtered) {
      const reader = new FileReader()
      reader.onload = async (ev) => {
        const base64 = ev.target?.result as string
        const content = base64.split(",")[1] || base64
        try {
          const result = await uploadArtifactFile(
            globalSDK.url,
            sdk.directory || "",
            props.sessionId,
            file.name,
            content,
            currentPath,
            projectScope() ? "project" : undefined,
          )
          showOctoToast({ title: language.t("designFiles.uploaded"), description: result.name })
          tracker.interaction({ module: "design", name: "files-upload-file", extend: JSON.stringify({ count: 1 }) })
          await refresh()
          props.onFilesRefresh?.()
        } catch (err) {
          showOctoToast({
            title: language.t("designFiles.uploadFailed"),
            description: err instanceof Error ? err.message : String(err),
          })
        }
      }
      reader.readAsDataURL(file)
    }
  }

  function handleDragOver(e: DragEvent) {
    if (e.currentTarget === props.fileDropDivider && !e.dataTransfer?.types.includes("Files")) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"
    setIsDragOver(true)
  }

  function handleDragLeave(e: DragEvent) {
    if (
      e.relatedTarget instanceof Node &&
      (fileDropArea?.contains(e.relatedTarget) || props.fileDropDivider?.contains(e.relatedTarget))
    ) return
    setIsDragOver(false)
  }

  createEffect(() => {
    const divider = props.fileDropDivider
    if (!divider) return
    divider.addEventListener("dragover", handleDragOver)
    divider.addEventListener("dragleave", handleDragLeave)
    divider.addEventListener("drop", handleDrop)
    onCleanup(() => {
      divider.removeEventListener("dragover", handleDragOver)
      divider.removeEventListener("dragleave", handleDragLeave)
      divider.removeEventListener("drop", handleDrop)
      setIsDragOver(false)
    })
  })

  function handleDrop(e: DragEvent) {
    if (e.currentTarget === props.fileDropDivider && !e.dataTransfer?.types.includes("Files")) return
    e.preventDefault()
    setIsDragOver(false)

    const items = e.dataTransfer?.items
    if (items) {
      const entries: FileSystemEntry[] = []
      let hasDir = false
      for (const item of Array.from(items)) {
        if (item.kind === "file") {
          const entry = (item as any).webkitGetAsEntry?.() as FileSystemEntry | null
          if (entry) {
            if (entry.isDirectory) hasDir = true
            entries.push(entry)
          }
        }
      }
      if (hasDir && isExternal()) {
        showInsightNotice("info", language.t("designFiles.externalNoFolderUpload"))
        if (entries.length === 0) return
      }
      request(() => void processEntries(entries))
    } else {
      const files = e.dataTransfer?.files
      if (files && files.length > 0) request(() => handleUpload(files))
    }
  }

  async function processEntries(entries: FileSystemEntry[]) {
    for (const entry of entries) {
      if (entry.isDirectory) {
        await processDirectoryEntry(entry as FileSystemDirectoryEntry)
      } else if (entry.isFile) {
        await processFileEntry(entry as FileSystemFileEntry)
      }
    }
  }

  async function processDirectoryEntry(dirEntry: FileSystemDirectoryEntry) {
    const folderName = dirEntry.name
    const fileEntries: FolderUploadFile[] = []
    const currentPath = fileStore.isTopLevel() ? "" : fileStore.store.currentPath

    async function collectFiles(entry: FileSystemEntry) {
      if (entry.isFile) {
        const file = await getFileFromEntry(entry as FileSystemFileEntry)
        if (!checkExternalFile(file)) return
        const relativePath = entry.fullPath.slice(1 + folderName.length)
        const base64 = await readFileAsBase64(file)
        fileEntries.push({ relativePath, content: base64 })
      } else if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader()
        const childEntries = await readAllDirectoryEntries(reader)
        for (const child of childEntries) {
          await collectFiles(child)
        }
      }
    }

    const reader = dirEntry.createReader()
    const entries = await readAllDirectoryEntries(reader)
    for (const entry of entries) {
      await collectFiles(entry)
    }

    if (fileEntries.length === 0) return

    try {
      const result = await uploadArtifactFolder(
        globalSDK.url,
        sdk.directory || "",
        props.sessionId,
        folderName,
        fileEntries,
        currentPath,
        projectScope() ? "project" : undefined,
      )
      showOctoToast({
        title: language.t("designFiles.uploadedFolder"),
        description: language.t("fileManager.toast.folderUploadDone", { folder: folderName, count: result.fileCount }),
      })
      tracker.interaction({ module: "design", name: "files-upload-folder", extend: JSON.stringify({ fileCount: result.fileCount }) })
      await refresh()
      props.onFilesRefresh?.()
    } catch (err) {
      showOctoToast({
            title: language.t("designFiles.uploadFailed"),
            description: err instanceof Error ? err.message : String(err),
          })
    }
  }

  async function processFileEntry(fileEntry: FileSystemFileEntry) {
    const file = await getFileFromEntry(fileEntry)
    await uploadSingleFile(file)
  }

  async function uploadSingleFile(file: File) {
    if (!checkExternalFile(file)) return
    const currentPath = fileStore.isTopLevel() ? "" : fileStore.store.currentPath
    const desktopApi = (window as any).api
    const baseDir = sdk.directory
    if (
      baseDir &&
      projectScope() &&
      typeof desktopApi?.copyFileToProjectDir === "function" &&
      typeof desktopApi?.getPathForFile === "function"
    ) {
      let srcPath = ""
      try {
        srcPath = desktopApi.getPathForFile(file)
      } catch {
        srcPath = ""
      }
      if (srcPath) {
        try {
          await desktopApi.copyFileToProjectDir(srcPath, baseDir, currentPath, file.name)
          showOctoToast({ title: language.t("designFiles.uploaded"), description: file.name })
          tracker.interaction({ module: "design", name: "files-upload-file", extend: JSON.stringify({ count: 1 }) })
          await refresh()
          props.onFilesRefresh?.()
          return
        } catch (err) {
          showOctoToast({
            title: language.t("designFiles.uploadFailed"),
            description: err instanceof Error ? err.message : String(err),
          })
          return
        }
      }
    }
    if (
      baseDir &&
      typeof desktopApi?.copyFileToSessionUploads === "function" &&
      typeof desktopApi?.getPathForFile === "function"
    ) {
      let srcPath = ""
      try {
        srcPath = desktopApi.getPathForFile(file)
      } catch {
        srcPath = ""
      }
      if (srcPath) {
        try {
          await desktopApi.copyFileToSessionUploads(srcPath, baseDir, props.sessionId, currentPath, file.name)
          showOctoToast({ title: language.t("designFiles.uploaded"), description: file.name })
          tracker.interaction({ module: "design", name: "files-upload-file", extend: JSON.stringify({ count: 1 }) })
          await refresh()
          props.onFilesRefresh?.()
          return
        } catch (err) {
          showOctoToast({
            title: language.t("designFiles.uploadFailed"),
            description: err instanceof Error ? err.message : String(err),
          })
          return
        }
      }
    }

    const base64 = await readFileAsBase64(file)
    try {
      const result = await uploadArtifactFile(
        globalSDK.url,
        sdk.directory || "",
        props.sessionId,
        file.name,
        base64,
        currentPath,
        projectScope() ? "project" : undefined,
      )
      showOctoToast({ title: language.t("designFiles.uploaded"), description: result.name })
      await refresh()
      props.onFilesRefresh?.()
    } catch (err) {
      showOctoToast({
            title: language.t("designFiles.uploadFailed"),
            description: err instanceof Error ? err.message : String(err),
          })
    }
  }

  async function readAllDirectoryEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
    const entries: FileSystemEntry[] = []
    while (true) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
        reader.readEntries(resolve, reject)
      })
      if (batch.length === 0) break
      entries.push(...batch)
    }
    return entries
  }

  function getFileFromEntry(fileEntry: FileSystemFileEntry): Promise<File> {
    return new Promise((resolve) => fileEntry.file(resolve))
  }

  function readFileAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const result = reader.result as string
        resolve(result.split(",")[1] || result)
      }
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
  }

  const handleFolderUpload = async (files: FileList) => {
    if (!files || files.length === 0) return
    if (isExternal()) {
      showInsightNotice("info", language.t("designFiles.externalNoFolderUpload"))
      return
    }

    const firstFile = files[0]
    const folderName = firstFile.webkitRelativePath?.split("/")[0]
    if (!folderName) {
      showOctoToast({ title: language.t("designFiles.uploadFailed"), description: language.t("designFiles.folderNameUnknown") })
      return
    }

    const fileEntries: FolderUploadFile[] = []
    const currentPath = fileStore.isTopLevel() ? "" : fileStore.store.currentPath

    for (const file of Array.from(files).filter(checkExternalFile)) {
      const relativePath = file.webkitRelativePath.slice(folderName.length + 1)
      const reader = new FileReader()
      const base64 = await new Promise<string>((resolve) => {
        reader.onload = (ev) => {
          const result = ev.target?.result as string
          resolve(result.split(",")[1] || result)
        }
        reader.readAsDataURL(file)
      })
      fileEntries.push({ relativePath, content: base64 })
    }

    try {
      const result = await uploadArtifactFolder(
        globalSDK.url,
        sdk.directory || "",
        props.sessionId,
        folderName,
        fileEntries,
        currentPath,
        projectScope() ? "project" : undefined,
      )
      showOctoToast({
        title: language.t("designFiles.uploadedFolder"),
        description: language.t("fileManager.toast.folderUploadDone", { folder: folderName, count: result.fileCount }),
      })
      tracker.interaction({ module: "design", name: "files-upload-folder", extend: JSON.stringify({ fileCount: result.fileCount }) })
      await refresh()
      props.onFilesRefresh?.()
    } catch (err) {
      showOctoToast({
            title: language.t("designFiles.uploadFailed"),
            description: err instanceof Error ? err.message : String(err),
          })
    }
  }

  const handleSelectAllPage = () => {
    if (fileStore.allPageSelected()) {
      fileStore.clearSelection()
    } else {
      fileStore.selectAllPage()
    }
  }

  const hasAnyFiles = createMemo(() =>
    fileStore.store.generatedFiles.length > 0 || fileStore.store.uploadedFiles.length > 0)

  const showHeader = createMemo(() => hasAnyFiles() || !fileStore.isTopLevel())

  // 把分组/排序后的完整列表展平为 [分组头, 文件行] 序列;切换分组模式、排序、折叠时整体重算。
  // 列表内容与选中态解耦——勾选复选框不会触发展平重建,可见行无需重挂。
  const flatRows = createMemo(() => {
    const rows: PanelRow[] = []
    const pushGroup = (computed: typeof fileStore.generated, category: ArtifactCategory, canDelete: boolean) => {
      if (fileStore.store.groupMode === "kind") {
        for (const [kind, files] of computed.kindGroupEntries()) {
          rows.push({ type: "section", key: `s:${category}:kind:${kind}`, title: language.t(kindToI18nKey(kind)), collapsed: false })
          for (const file of files) rows.push({ type: "file", key: `f:${category}:${file.path}`, file, category, canDelete })
        }
        return
      }
      const groups = computed.modifiedGroups()
      for (const section of computed.visibleModifiedSections()) {
        rows.push({ type: "section", key: `s:${category}:modified:${section}`, title: language.t(modifiedSectionToI18nKey(section)), collapsed: false })
        for (const file of groups[section]) rows.push({ type: "file", key: `f:${category}:${file.path}`, file, category, canDelete })
      }
    }

    if (fileStore.isTopLevel()) {
      if (projectScope()) {
        pushGroup(fileStore.generated, "generated", false)
        return rows
      }
      rows.push({ type: "section", key: "s:top:generated", title: language.t("fileManager.section.generated"), collapsed: fileStore.store.collapsedGenerated, onToggle: () => fileStore.toggleGeneratedSection() })
      if (!fileStore.store.collapsedGenerated) pushGroup(fileStore.generated, "generated", false)
      rows.push({ type: "section", key: "s:top:uploaded", title: language.t("fileManager.section.uploaded"), collapsed: fileStore.store.collapsedUploaded, onToggle: () => fileStore.toggleUploadedSection() })
      if (!fileStore.store.collapsedUploaded) pushGroup(fileStore.uploaded, "uploaded", true)
      return rows
    }
    const category = fileStore.store.currentCategory
    if (category) pushGroup(category === "generated" ? fileStore.generated : fileStore.uploaded, category, !projectScope() && category === "uploaded")
    return rows
  })

  return (
    <div class="flex flex-col h-full overflow-hidden" style={{ background: "var(--octo-surface-page)" }}>
      <Show when={showHeader()}>
        <DesignFilesToolbar
          fileStore={fileStore}
          isExternal={isExternal}
          onRefresh={refresh}
          onUploadFile={requestUploadFile}
          onUploadFolder={requestUploadFolder}
          onBatchDownload={handleBatchDownload}
          onBatchDelete={handleBatchDelete}
          showDelete={!projectScope()}
          gitEnabled={projectScope() ? gitAvailable : undefined}
          gitMissing={projectScope() ? gitMissing : undefined}
          gitBusy={projectScope() ? gitBusy : undefined}
          onGitPull={projectScope() ? handleGitPull : undefined}
          onGitPush={projectScope() ? handleGitCommitPush : undefined}
        />
      </Show>

      <div ref={rowRef} class="flex flex-1 min-h-0 overflow-hidden">
        <div
          class="flex flex-col flex-1 min-w-0 overflow-hidden relative"
          ref={fileDropArea}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <Show when={isDragOver()}>
            <div
              class="absolute inset-0 z-50 flex flex-col items-center justify-center pointer-events-none"
              style={{
                background: "rgba(194, 214, 255, 0.11)",
                border: "2px dashed rgba(10, 89, 247, 1)",
              }}
            >
              <img src={emptyFolderPng} style={{ width: "52px", height: "52px", "user-select": "none", "-webkit-user-drag": "none" }} alt="" draggable={false} />
              <span
                class="text-[16px]"
                style={{ color: "#191919", "line-height": "24px", "margin-top": "12px" }}
              >
                {language.t("fileManager.dropToUpload")}
              </span>
            </div>
          </Show>
          <input
            type="file"
            multiple
            ref={fileInputRef}
            onChange={(e) => {
              if (e.currentTarget.files) {
                handleUpload(e.currentTarget.files)
                e.currentTarget.value = ""
              }
            }}
            class="hidden"
          />
          <input
            type="file"
            ref={folderInputRef}
            // @ts-ignore - webkitdirectory is non-standard but widely supported
            webkitdirectory=""
            onChange={(e) => {
              if (e.currentTarget.files) {
                void handleFolderUpload(e.currentTarget.files)
                e.currentTarget.value = ""
              }
            }}
            class="hidden"
          />

          <div class="flex-1 min-h-0 flex flex-col">
          <Show when={showHeader()}>
            <Breadcrumb
              currentPath={fileStore.store.currentPath}
              currentCategory={fileStore.store.currentCategory}
              onNavigate={(path) => {
                if (path === "") {
                  fileStore.navigateToTopLevel()
                } else {
                  fileStore.setCurrentPath(path)
                }
              }}
            />
          </Show>
          <ScrollView class="flex-1 min-h-0" style={{ padding: "0 24px 24px" }}>
            
            <Show when={fileStore.store.loading && fileStore.store.generatedFiles.length === 0 && fileStore.store.uploadedFiles.length === 0}>
            <div class="flex items-center justify-center h-full">
              <Spinner class="size-[20px]" />
            </div>
          </Show>

          <Show when={fileStore.store.error}>
            <div class="flex items-center gap-2 p-4 text-text-diff-delete-base text-[14px] leading-[22px]">
              <span>Error: {fileStore.store.error}</span>
              <button
                type="button"
                onClick={() => {
                  refresh()
                  tracker.interaction({ module: "design", name: "files-refresh" })
                }}
                disabled={fileStore.store.loading}
                class="flex items-center justify-center p-0 bg-transparent transition-colors cursor-pointer active:text-[#0a59f7]"
                title={language.t("fileManager.refresh")}
              >
                <Show when={fileStore.store.loading} fallback={<IconRefresh size={16} />}>
                  <Spinner class="size-[16px]" />
                </Show>
              </button>
            </div>
          </Show>

          <Show when={!fileStore.store.loading && fileStore.store.generatedFiles.length === 0 && fileStore.store.uploadedFiles.length === 0 && fileStore.isTopLevel()}>
            <div class="flex flex-col h-full">
              <div class="flex items-center px-6 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    refresh()
                    tracker.interaction({ module: "design", name: "files-refresh" })
                  }}
                  disabled={fileStore.store.loading}
                  class="flex items-center justify-center p-0 bg-transparent transition-colors cursor-pointer active:text-[#0a59f7]"
                  title={language.t("fileManager.refresh")}
                >
                  <Show when={fileStore.store.loading} fallback={<IconRefresh size={16} />}>
                    <Spinner class="size-[16px]" />
                  </Show>
                </button>
              </div>
              <div class="flex flex-col items-center justify-center flex-1 text-center px-8">
                <img src={emptyPng} style={{ width: "150px", height: "150px" }} alt="" draggable={false} />
                <span
                  class="text-[14px] leading-[22px]"
                  style={{ color: "#666", "margin-bottom": "20px" }}
                >
                  {language.t("fileManager.emptyTitle")}
                </span>
                <span
                  class="text-[14px] leading-[22px]"
                  style={{ color: "#191919", "margin-bottom": "20px" }}
                >
                  {language.t("designFiles.emptyHint")}
                </span>
                <Kobalte open={emptyUploadOpen()} onOpenChange={setEmptyUploadOpen} modal={false} placement="bottom" gutter={4}>
                <Kobalte.Trigger
                  as="button"
                  type="button"
                  class="flex items-center justify-center gap-2 transition-colors"
                  style={{
                    background: "#0a59F7",
                    color: "white",
                    "border-radius": "999px",
                    height: "32px",
                    width: "108px",
                    "font-size": "14px",
                    "line-height": "22px",
                    cursor: "pointer",
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.setProperty("background-color", "#0950de") }}
                  onMouseLeave={(e) => { e.currentTarget.style.setProperty("background-color", "#0a59F7") }}
                  onMouseDown={(e) => { e.currentTarget.style.setProperty("background-color", "#0a55eb") }}
                  onMouseUp={(e) => { e.currentTarget.style.setProperty("background-color", "#0a55eb") }}
                >
                  <IconUpload size={16} />
                  <span>{language.t("designFiles.uploadFileAction")}</span>
                </Kobalte.Trigger>
                <Kobalte.Portal>
                  <Kobalte.Content
                    class="z-50 flex flex-col gap-1 bg-surface-raised-stronger-non-alpha rounded-md p-2"
                    style={{ "box-shadow": "0 4px 12px rgba(0,0,0,0.16)", "min-width": "122px" }}
                  >
                    <Show when={!isExternal()}>
                      <button
                        type="button"
                        onClick={() => { requestUploadFolder(); setEmptyUploadOpen(false) }}
                        class="w-full px-2 text-left transition-colors flex items-center gap-1 hover:bg-[rgba(0,0,0,0.1)] active:bg-[rgba(0,0,0,0.15)]"
                        style={{
                          height: "36px",
                          "border-radius": "6px",
                          "font-size": "14px",
                          "line-height": "22px",
                          color: "#191919",
                        }}
                      >
                        <IconFolder size={16} />
                        <span>{language.t("designFiles.uploadFolder")}</span>
                      </button>
                    </Show>
                    <button
                      type="button"
                      onClick={() => { requestUploadFile(); setEmptyUploadOpen(false) }}
                      class="w-full px-2 text-left transition-colors flex items-center gap-1 hover:bg-[rgba(0,0,0,0.1)] active:bg-[rgba(0,0,0,0.15)]"
                      style={{
                        height: "36px",
                        "border-radius": "6px",
                        "font-size": "14px",
                        "line-height": "22px",
                        color: "#191919",
                      }}
                    >
                      <IconFile size={16} />
                      <span>{language.t("designFiles.uploadFile")}</span>
                    </button>
                  </Kobalte.Content>
                </Kobalte.Portal>
              </Kobalte>
              </div>
            </div>
          </Show>

          <Show when={!fileStore.isTopLevel() && !fileStore.store.loading && fileStore.store.generatedFiles.length === 0 && fileStore.store.uploadedFiles.length === 0}>
            <div class="flex flex-col items-center justify-center h-full gap-3 text-center px-8">
              <span class="text-[12px]" style={{ color: "var(--octo-text-secondary)" }}>{language.t("fileManager.emptyTitle")}</span>
              <Kobalte open={emptyUploadOpen()} onOpenChange={setEmptyUploadOpen} modal={false} placement="bottom" gutter={4}>
                <Kobalte.Trigger
                  as="button"
                  type="button"
                  class="flex items-center gap-2 px-4 py-2 text-[14px] font-medium transition-colors"
                  style={{
                    background: "var(--octo-brand)",
                    color: "white",
                    "border-radius": "999px",
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.setProperty("background-color", "#0950de") }}
                  onMouseLeave={(e) => { e.currentTarget.style.setProperty("background-color", "var(--octo-brand)") }}
                  onMouseDown={(e) => { e.currentTarget.style.setProperty("background-color", "#0a55eb") }}
                  onMouseUp={(e) => { e.currentTarget.style.setProperty("background-color", "#0a55eb") }}
                >
                  <IconUpload size={16} />
                  <span>{language.t("designFiles.uploadFileAction")}</span>
                </Kobalte.Trigger>
                <Kobalte.Portal>
                  <Kobalte.Content
                    class="z-50 flex flex-col gap-1 bg-surface-raised-stronger-non-alpha rounded-md p-2"
                    style={{ "box-shadow": "0 4px 12px rgba(0,0,0,0.16)", "min-width": "122px" }}
                  >
                    <Show when={!isExternal()}>
                      <button
                        type="button"
                        onClick={() => { requestUploadFolder(); setEmptyUploadOpen(false) }}
                        class="w-full px-2 text-left transition-colors flex items-center gap-1 hover:bg-[rgba(0,0,0,0.1)] active:bg-[rgba(0,0,0,0.15)]"
                        style={{
                          height: "36px",
                          "border-radius": "6px",
                          "font-size": "14px",
                          "line-height": "22px",
                          color: "#191919",
                        }}
                      >
                        <IconFolder size={16} />
                        <span>{language.t("designFiles.uploadFolder")}</span>
                      </button>
                    </Show>
                    <button
                      type="button"
                      onClick={() => { requestUploadFile(); setEmptyUploadOpen(false) }}
                      class="w-full px-2 text-left transition-colors flex items-center gap-1 hover:bg-[rgba(0,0,0,0.1)] active:bg-[rgba(0,0,0,0.15)]"
                      style={{
                        height: "36px",
                        "border-radius": "6px",
                        "font-size": "14px",
                        "line-height": "22px",
                        color: "#191919",
                      }}
                    >
                      <IconFile size={16} />
                      <span>{language.t("designFiles.uploadFile")}</span>
                    </button>
                  </Kobalte.Content>
                </Kobalte.Portal>
              </Kobalte>
            </div>
          </Show>

          <Show when={hasAnyFiles()}>
            <div
              class="w-full text-[14px] leading-[22px]"
              style={{
                display: "grid",
                "grid-template-columns": ROW_COLUMNS,
                "align-items": "center",
                background: "rgba(0, 0, 0, 0.03)",
                height: `${HEADER_ROW_HEIGHT}px`,
                "box-sizing": "border-box",
                "border-radius": "8px 8px 0 0",
              }}
            >
              <div style={{ width: "48px", "min-width": "48px", "max-width": "48px", padding: "12px 16px", "box-sizing": "border-box" }}>
                <input
                  type="checkbox"
                  checked={fileStore.allPageSelected()}
                  ref={(el) => { el.indeterminate = fileStore.somePageSelected() }}
                  onChange={handleSelectAllPage}
                  style={{
                    width: "16px",
                    height: "16px",
                    "border-radius": "2px",
                    border: "1px solid rgba(147, 147, 147, 1)",
                    cursor: "pointer",
                    "accent-color": "#0a59f7",
                    "vertical-align": "middle",
                  }}
                />
              </div>
              <div class="px-4" style={{ color: "rgba(0, 0, 0, 0.9)", "font-weight": "normal" }}>
                <span class="flex items-center gap-1">{language.t("designFiles.columnName")}</span>
              </div>
              <div class="px-4">
                <button
                  type="button"
                  onClick={() => {
                    if (fileStore.store.sortKey === "kind") {
                      fileStore.setSortDir(fileStore.store.sortDir === "asc" ? "desc" : "asc")
                    } else {
                      fileStore.setSortKey("kind")
                      fileStore.setSortDir("asc")
                    }
                  }}
                  class="flex items-center gap-1 hover:text-text-interactive-base transition-colors"
                  style={{ color: "rgba(0, 0, 0, 0.9)", "font-weight": "normal" }}
                >
                  {language.t("designFiles.columnKind")}
                </button>
              </div>
              <div class="px-4">
                <button
                  type="button"
                  onClick={() => {
                    if (fileStore.store.sortKey === "mtime") {
                      fileStore.setSortDir(fileStore.store.sortDir === "asc" ? "desc" : "asc")
                    } else {
                      fileStore.setSortKey("mtime")
                      fileStore.setSortDir("desc")
                    }
                  }}
                  class="flex items-center gap-1 hover:text-text-interactive-base transition-colors"
                  style={{ color: "rgba(0, 0, 0, 0.9)", "font-weight": "normal", "min-width": "0" }}
                >
                  <span style={{ "white-space": "nowrap", overflow: "hidden", "text-overflow": "ellipsis" }}>{language.t("designFiles.columnModified")}</span>
                  <IconSortArrow size={14} dir={fileStore.store.sortDir} active={fileStore.store.sortKey === "mtime"} />
                </button>
              </div>
              <div style={{ width: "60px" }}></div>
            </div>

            <Virtualizer data={flatRows()} startMargin={HEADER_ROW_HEIGHT} overscan={6} itemSize={FILE_ROW_HEIGHT}>
              {(row) =>
                row.type === "section" ? (
                  <SectionRow
                    title={row.title}
                    collapsed={row.collapsed}
                    onToggle={row.onToggle}
                  />
                ) : (
                  <FileRow
                    file={row.file}
                    selected={fileStore.store.selected.has(row.file.path)}
                    onToggleSelection={() => fileStore.toggleFileSelection(row.file.path)}
                    onPreview={() => handlePreview(row.file)}
                    onOpen={() => handleOpenFile(row.file)}
                    onDelete={row.canDelete ? () => handleDelete(row.file) : undefined}
                    onDownload={row.file.isFolder ? () => handleFolderDownload(row.file) : () => handleDownload(row.file)}
                    onOpenInExplorer={() => handleOpenInExplorer(row.file)}
                    onNavigateFolder={row.file.isFolder ? () => fileStore.navigateToFolder(row.file, row.category) : undefined}
                    onAddToSession={props.onAddToSession && !row.file.isFolder ? () => props.onAddToSession!(row.file) : undefined}
                    onAddToNewSession={props.onAddToNewSession && !row.file.isFolder ? () => props.onAddToNewSession!(row.file) : undefined}
                    requestAddToSession={request}
                    requestAddToNewSession={request}
                    language={language}
                  />
                )
              }
            </Virtualizer>
          </Show>
          </ScrollView>
        </div>
        </div>

        <Show when={fileStore.previewFile()}>
          {(file) => (
            <>
              <div
                class="octo-split-handle shrink-0"
                style={{ width: "8px" }}
                onMouseDown={handlePreviewDividerMouseDown}
              />
              <PreviewPane
                file={file()}
                width={previewWidth()}
                sdkUrl={globalSDK.url}
                sdkDirectory={sdk.directory || ""}
                scope={projectScope() ? "project" : undefined}
                onClose={() => fileStore.setPreviewFile(null)}
                onOpen={() => handleOpenFile(file())}
                onDownload={() => handleDownload(file())}
              />
            </>
          )}
        </Show>
      </div>
      {gate}
    </div>
  )
}

function SectionRow(props: {
  title: string
  collapsed: boolean
  onToggle?: () => void
}): JSX.Element {
  return (
    <div
      class="df-section-row"
      style={{
        background: "var(--octo-surface-page)",
        height: "54px",
        "box-sizing": "border-box",
        display: "flex",
        "align-items": "center",
        padding: "0 8px",
        "border-bottom": props.onToggle ? "none" : "1px solid rgba(0, 0, 0, 0.1)",
        "box-shadow": props.onToggle && props.collapsed ? "inset 0 -1px 0 rgba(0, 0, 0, 0.1)" : "none",
      }}
    >
      <Show
        when={props.onToggle}
        fallback={
          <div class="flex items-center gap-2 w-full" style={{ color: "rgba(0, 0, 0, 0.6)", "font-size": "14px", "line-height": "22px" }}>
            <span class="font-medium">{props.title}</span>
          </div>
        }
      >
        <button
          type="button"
          onClick={() => props.onToggle?.()}
          class="flex items-center gap-2 w-full"
          style={{ color: "rgba(0, 0, 0, 0.9)", "font-size": "14px", "line-height": "22px" }}
        >
          <span style={{ width: "16px", height: "16px", display: "flex", "align-items": "center", "justify-content": "center", "flex-shrink": "0" }}>
            <IconChevronDown
              size={16}
              style={{ transform: props.collapsed ? "rotate(-90deg)" : "none" }}
            />
          </span>
          <span class="font-medium">{props.title}</span>
        </button>
      </Show>
    </div>
  )
}

function FileRow(props: {
  file: ArtifactFile
  selected: boolean
  onToggleSelection: () => void
  onPreview: () => void
  onOpen: () => void
  onDelete?: () => void
  onDownload?: () => void
  onOpenInExplorer: () => void
  onNavigateFolder?: () => void
  onAddToSession?: () => void
  onAddToNewSession?: () => void
  requestAddToSession: (action: () => void) => void
  requestAddToNewSession: (action: () => void) => void
  language: ReturnType<typeof useLanguage>
}): JSX.Element {
  const [showMenu, setShowMenu] = createSignal(false)
  const [imageError, setImageError] = createSignal(false)

  return (
    <div
      class="transition-colors cursor-pointer"
      style={{
        display: "grid",
        "grid-template-columns": ROW_COLUMNS,
        "align-items": "center",
        background: props.selected ? "rgba(10, 89, 247, 0.05)" : "transparent",
        height: "78px",
        "border-bottom": "1px solid rgba(0, 0, 0, 0.1)",
      }}
      onMouseEnter={(e) => {
        if (!props.selected) e.currentTarget.style.background = "rgba(10, 89, 247, 0.05)"
      }}
      onMouseLeave={(e) => {
        if (!props.selected) e.currentTarget.style.background = "transparent"
      }}
      onClick={(e) => {
        if (e.target instanceof HTMLInputElement) return
        if (e.target instanceof HTMLButtonElement) return
        if (props.file.isFolder) {
          props.onNavigateFolder?.()
          tracker.interaction({ module: "design", name: "files-navigate-folder" })
        } else {
          props.onPreview()
        }
      }}
    >
      <div style={{ width: "48px", "min-width": "48px", "max-width": "48px", padding: "12px 16px", "box-sizing": "border-box" }}>
        <input
          type="checkbox"
          checked={props.selected}
          onChange={props.onToggleSelection}
          onClick={(e) => e.stopPropagation()}
          style={{
            width: "16px",
            height: "16px",
            "border-radius": "2px",
            border: "1px solid rgba(147, 147, 147, 1)",
            cursor: "pointer",
            "vertical-align": "middle",
            "accent-color": "#0a59f7",
          }}
        />
      </div>
      <div class="px-4 truncate" title={props.file.name} style={{ color: "rgba(0, 0, 0, 0.9)" }}>
          <div class="flex items-center" style={{ gap: "10px" }}>
            {(() => {
              if ((props.file.kind === "image" || props.file.kind === "svg") && !imageError()) {
                const imgSrc = `${pathToLocalUrl(props.file.path)}?v=${props.file.mtime}`
                return (
                  // 尺寸必须用内联 CSS:全局 preflight(base.css)的 `img{height:auto}`
                  // 会覆盖 height 属性——长截图等极端比例图会渲染成 32×N00px 溢出盖住
                  // 其它行。object-fit 用 scale-down:极端比例图保留完整形状可辨认。
                  <img
                    src={imgSrc}
                    loading="lazy"
                    decoding="async"
                    style={{ width: "32px", height: "32px", "object-fit": "scale-down", "border-radius": "4px", "flex-shrink": "0" }}
                    alt={props.file.name}
                    onError={() => setImageError(true)}
                  />
                )
              }
              const FileIcon = getFileIcon(props.file.kind, props.file.name)
              return <FileIcon size={32} />
            })()}
            <div class="flex flex-col gap-0.5 min-w-0">
              <span class="truncate">{props.file.name}</span>
              <Show when={!props.file.isFolder}>
                <span class="text-[14px]" style={{ color: "var(--octo-text-secondary)" }}>
                  {formatFileSize(props.file.size)}
                </span>
              </Show>
            </div>
          </div>
        </div>
      <div class="px-4 text-[14px] leading-[22px]" style={{ color: "rgba(0, 0, 0, 0.9)" }}>
        {props.language.t(kindToI18nKey(props.file.kind))}
      </div>
      <div class="px-4 text-[14px] leading-[22px]" style={{ color: "rgba(0,0,0,0.9)", "white-space": "nowrap", overflow: "hidden", "text-overflow": "ellipsis" }}>
        {formatTimestamp(props.file.mtime, props.language.t)}
      </div>
      <div class="px-4">
        <Kobalte open={showMenu()} onOpenChange={setShowMenu} modal={false} placement="bottom-end" gutter={4}>
          <Kobalte.Trigger
            as="button"
            type="button"
            onClick={(e) => e.stopPropagation()}
            class="flex items-center justify-center size-7 rounded-[4px] transition-colors hover:bg-[rgba(0,0,0,0.03)]"
            classList={{ "bg-[rgba(0,0,0,0.03)]": showMenu() }}
            style={{ color: "rgba(0,0,0,0.6)" }}
          >
            <IconTableEllipsis size={16} />
          </Kobalte.Trigger>
          <Kobalte.Portal>
            <Kobalte.Content
              class="z-50 rounded-[12px] p-2"
              style={{ "box-shadow": "0 4px 12px 0 rgba(0,0,0,0.16)", width: "183px", "background-color": "#fff" }}
            >
              <Show when={props.onAddToSession}>
                <button
                  type="button"
                  onClick={() => {
                    setShowMenu(false)
                    props.requestAddToSession(() => {
                      props.onAddToSession!()
                      tracker.interaction({ module: "design", name: "files-add-to-session" })
                    })
                  }}
                  class="w-full h-[36px] px-3 rounded-[8px] text-left text-[14px] leading-[22px] hover:bg-[#eee] transition-colors"
                  style={{ color: "rgba(0,0,0,0.9)" }}
                >
                  {props.language.t("fileManager.menu.addToSession")}
                </button>
                <div style={{ height: "1px", background: "rgba(0, 0, 0, 0.1)", margin: "4px 0" }} />
              </Show>
              <Show when={!props.file.isFolder}>
                <button
                  type="button"
                  onClick={() => {
                    props.onOpen()
                    setShowMenu(false)
                  }}
                  class="w-full h-[36px] px-3 rounded-[8px] text-left text-[14px] leading-[22px] hover:bg-[#eee] transition-colors"
                  style={{ color: "rgba(0,0,0,0.9)" }}
                >
                  {props.language.t("fileManager.menu.openInTab")}
                </button>
              </Show>
              <Show when={props.onAddToNewSession}>
                <button
                  type="button"
                  onClick={() => {
                    setShowMenu(false)
                    props.requestAddToNewSession(() => {
                      props.onAddToNewSession!()
                      tracker.interaction({ module: "design", name: "files-add-to-new-session" })
                    })
                  }}
                  class="w-full h-[36px] px-3 rounded-[8px] text-left text-[14px] leading-[22px] hover:bg-[#eee] transition-colors"
                  style={{ color: "rgba(0,0,0,0.9)" }}
                >
                  添加至新会话区
                </button>
              </Show>
              <Show when={typeof (window as any).api?.showItemInFolder === "function"}>
                <button
                  type="button"
                  onClick={() => {
                    props.onOpenInExplorer()
                    setShowMenu(false)
                  }}
                  class="w-full h-[36px] px-3 rounded-[8px] text-left text-[14px] leading-[22px] hover:bg-[#eee] transition-colors"
                  style={{ color: "rgba(0,0,0,0.9)" }}
                >
                  {props.language.t("fileManager.menu.openInFolder")}
                </button>
              </Show>
              <Show when={props.onDownload}>
                <button
                  type="button"
                  onClick={() => {
                    props.onDownload!()
                    setShowMenu(false)
                  }}
                  class="w-full h-[36px] px-3 rounded-[8px] text-left text-[14px] leading-[22px] hover:bg-[#eee] transition-colors"
                  style={{ color: "rgba(0,0,0,0.9)" }}
                >
                  {props.language.t("designFiles.download")}
                </button>
              </Show>
              <Show when={props.onDelete}>
                <div style={{ height: "1px", background: "rgba(0, 0, 0, 0.1)", margin: "4px 0" }} />
                <button
                  type="button"
                  onClick={() => {
                    props.onDelete!()
                    setShowMenu(false)
                  }}
                  class="w-full h-[36px] px-3 rounded-[8px] text-left text-[14px] leading-[22px] hover:bg-[#eee] transition-colors"
                  style={{ color: "#E02128", "margin-bottom": "4px" }}
                >
                  {props.language.t("fileManager.menu.delete")}
                </button>
              </Show>
            </Kobalte.Content>
          </Kobalte.Portal>
        </Kobalte>
      </div>
    </div>
  )
}
