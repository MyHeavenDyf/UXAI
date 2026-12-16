import { createSignal, createMemo, createEffect, createRenderEffect, For, Show, on, onCleanup, onMount, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { Virtualizer, type VirtualizerHandle } from "virtua/solid"
import { Icon } from "@opencode-ai/ui/icon"
import type { PanelSkill, SkillConfigEntry } from "../skill-config-types"
import { pathToLocalUrl, formatFileSize, type ArtifactFile, type ArtifactFiles } from "../../utils/artifact-file-api"
import { PlatformSkillIcon, CustomSkillIcon, DesignAssetIcon } from "./icons"
import { ProductAssetIcon } from "../addon-menu/icons"
import { useUploadRiskGate } from "@/components/upload-risk-gate"
import { useWorkspaceKind } from "@/hooks/use-workspace-kind"
import { getFileIcon } from "../../icons/file-type-icons"
import emptyPng from "../../icons/empty.png"
import {
  fetchTeamTree,
  fetchAssetFiles,
  joinUrl,
  inferKindFromUrl,
  assetFileId,
  getAssetDisplayName,
  getAssetThumb,
  getAssetThumbKind,
  isAssetThumbImage,
  getAssetIconByExtension,
  encodeAssetUrl,
  type AssetFolder,
  type AssetFile,
} from "../addon-menu/asset-library"
import { getDesktopApi } from "../../lib/electron-api"
import "./styles.css"

export type MentionTab = 'skills' | 'product-assets' | 'files'

// 文件列表虚拟化行(分组头 + 文件行展平;行高 = 内容高 + 4px 列表间距)
type FileRow =
  | { type: "section"; key: string; title: string }
  | { type: "file"; key: string; file: ArtifactFile }
const FILE_ROW_HEIGHT = 44    // .mention-secondary-item 40px + 4px gap
const FILE_SECTION_ROW_HEIGHT = 42 // .mention-section-title 38px + 4px gap

export type MentionSelection =
  | { type: 'skill'; name: string; label: string }
  | { type: 'file'; filename: string; path: string; id?: string; isFolder?: boolean; realPathName?: string }
  | { type: 'product-asset'; filename: string; path: string; s3BaseUrl: string; convertHtmlUrl: string; snapshot: string }

interface MentionPopoverProps {
  query: string
  sessionId: string
  onClose: () => void
  onSelect: (selection: MentionSelection, opts?: { closeAfter?: boolean }) => void
  onDeselect: (selection: MentionSelection) => void
  selections: MentionSelection[]
  skillConfig: {
    skill?: Record<string, SkillConfigEntry>
    panel?: {
      common?: PanelSkill[]
      octo_make?: PanelSkill[]
    }
  }
  artifactFiles: ArtifactFiles | null | undefined
  productId?: number
  onDownloadProductAsset?: (file: AssetFile, onProgress: (pct: number) => void, signal?: AbortSignal) => Promise<string>
  onUpdateMentionPath?: (id: string, path: string) => void
  onFilesTabOpen?: () => void
}

export function MentionPopover(props: MentionPopoverProps): JSX.Element {
  const [activeTab, setActiveTab] = createSignal<MentionTab>('skills')
  const [selectedCategory, setSelectedCategory] = createSignal<'platform' | 'custom' | 'design'>('platform')
  const [positionLeft, setPositionLeft] = createSignal(false)
  const [secondaryLeftOffset, setSecondaryLeftOffset] = createSignal<number | null>(null)
  const [sessionFileSelections, setSessionFileSelections] = createSignal<MentionSelection[]>([])

  // 外网模型:点击「设计资产」或「产品资产库」中文件夹(如「页面资产」)时先弹风险提示,
  // 确认后才展示资产/文件列表。tab 点击不拦截。
  const { request, gate } = useUploadRiskGate({ module: "design" })
  // 代码工作区:设计文件列表为项目级,标题显示「项目文件」
  const workspaceKind = useWorkspaceKind()
  
  // 产品资产库状态
  const [assetTopFolders, setAssetTopFolders] = createSignal<AssetFolder[]>([])
  const [selectedTopFolderId, setSelectedTopFolderId] = createSignal<string | null>(null)
  const [assetSubStack, setAssetSubStack] = createSignal<Array<{
    folder: AssetFolder
    children: AssetFolder[]
    files: AssetFile[]
    loadingFiles: boolean
    selectedFolderId: string | null
  }>>([])
  const [assetLoading, setAssetLoading] = createSignal(false)
  const [assetError, setAssetError] = createSignal<string | null>(null)
  const [assetPreview, setAssetPreview] = createSignal<AssetFile | null>(null)
  const [assetPreviewLevel, setAssetPreviewLevel] = createSignal<number | null>(null)
  const [assetPreviewLeft, setAssetPreviewLeft] = createSignal<number>(0)
  const [assetPreviewBottom, setAssetPreviewBottom] = createSignal<number | null>(null)
  const [assetPreviewTop, setAssetPreviewTop] = createSignal<number | null>(null)
  const [assetDownloadOpen, setAssetDownloadOpen] = createSignal(false)
  const [assetDownloadCancelled, setAssetDownloadCancelled] = createSignal(false)
  const [assetDownloadCurrent, setAssetDownloadCurrent] = createSignal<string>("")

  // 设计文件项 hover 预览(图片用 img,html 用 iframe,其它显示"暂不支持预览")
  // 参照 addon-menu 的 designFilePreview 实现,但用 Portal + position:fixed (与现有 asset preview 一致)
  const [designFilePreview, setDesignFilePreview] = createSignal<ArtifactFile | null>(null)
  const [designPreviewLeft, setDesignPreviewLeft] = createSignal<number>(0)
  const [designPreviewBottom, setDesignPreviewBottom] = createSignal<number | null>(null)
  const [designPreviewTop, setDesignPreviewTop] = createSignal<number | null>(null)
  let designPreviewTimer: ReturnType<typeof setTimeout> | undefined

  const designPreviewKind = (file: ArtifactFile): "image" | "html" | "unsupported" => {
    if (file.kind === "svg" || file.kind === "image") return "image"
    if (file.kind === "html") return "html"
    return "unsupported"
  }

  const handleDesignFileMouseEnter = (e: MouseEvent, file: ArtifactFile) => {
    if (designPreviewTimer) { clearTimeout(designPreviewTimer); designPreviewTimer = undefined }
    const target = e.currentTarget as HTMLElement
    const itemRect = target.getBoundingClientRect()
    setDesignFilePreview(file)

    const previewWidth = 256
    const defaultLeft = itemRect.right + 12
    const rightEdge = defaultLeft + previewWidth
    let left: number
    if (rightEdge > window.innerWidth - 16) {
      left = itemRect.left - previewWidth - 12
      if (left < 16) {
        left = 16
      }
    } else {
      left = defaultLeft
    }
    setDesignPreviewLeft(left)

    const previewHeight = 330
    const bottom = window.innerHeight - itemRect.bottom
    const popupTopInViewport = itemRect.bottom - previewHeight
    let top: number | null = null
    if (popupTopInViewport < 16) {
      top = itemRect.top
    }
    setDesignPreviewBottom(top ? null : bottom)
    setDesignPreviewTop(top)
  }

  const handleDesignFileMouseLeave = () => {
    // 延迟 100ms 关闭,让用户能从文件项移动到预览弹窗上 (iframe 内容可交互/滚动)
    designPreviewTimer = setTimeout(() => {
      setDesignFilePreview(null)
      setDesignPreviewBottom(null)
      setDesignPreviewTop(null)
    }, 100)
  }

  let containerRef: HTMLDivElement | undefined
  let assetSecondaryRef: HTMLDivElement | undefined

  const updateSecondaryPosition = () => {
    if (!containerRef) return
    const selectedEl = containerRef.querySelector('.mention-primary-item--selected') as HTMLElement | null
    const secondaryPanel = containerRef.querySelector('.mention-secondary-panel') as HTMLElement | null
    if (!selectedEl || !secondaryPanel) return
    const primaryItems = containerRef.querySelectorAll('.mention-primary-item')
    const isLast = primaryItems.length > 0 && primaryItems[primaryItems.length - 1] === selectedEl
    if (isLast) {
      secondaryPanel.style.bottom = '0px'
      return
    }
    const containerRect = containerRef.getBoundingClientRect()
    const itemRect = selectedEl.getBoundingClientRect()
    secondaryPanel.style.bottom = `${containerRect.bottom - itemRect.bottom}px`
  }

  const checkPosition = () => {
    if (!containerRef) return
    const rect = containerRef.getBoundingClientRect()
    const spaceRight = window.innerWidth - rect.right
    const panelWidth = activeTab() === 'skills' ? 257 : activeTab() === 'product-assets' ? 248 : 400
    const shouldFlip = spaceRight < panelWidth + 16
    setPositionLeft(shouldFlip)
    // Left-edge clamp when flipped: keep the panel inside the viewport's left margin.
    // Panel's desired left edge (viewport) = rect.left - 4 - panelWidth. If < 16, clamp.
    if (shouldFlip && rect.left - 4 - panelWidth < 16) {
      setSecondaryLeftOffset(16 - rect.left)
    } else {
      setSecondaryLeftOffset(null)
    }
  }

  // Re-run checkPosition + updateSecondaryPosition on:
  // 1) tab/category change (reactive deps)
  // 2) container size change (ResizeObserver — primary panel grows with content/folder names)
  // 3) window resize (available space changes)
  createEffect(() => {
    activeTab()
    selectedCategory()
    if (!containerRef) return
    const measure = () => {
      checkPosition()
      updateSecondaryPosition()
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(containerRef)
    window.addEventListener("resize", measure)
    onCleanup(() => {
      ro.disconnect()
      window.removeEventListener("resize", measure)
    })
  })

  const platformSkills = createMemo(() => {
    const panel = props.skillConfig.panel
    if (!panel) return []
    
    const commonLabels = new Set((panel.common ?? []).map(s => s.label))
    return (panel.octo_make ?? []).filter(s => !commonLabels.has(s.label))
  })

  const customSkills = createMemo(() => {
    return props.skillConfig.panel?.common ?? []
  })

  const filteredPlatformSkills = createMemo(() => {
    const q = props.query.toLowerCase()
    if (!q) return platformSkills()
    return platformSkills().filter(s => s.label.toLowerCase().includes(q))
  })

  const filteredCustomSkills = createMemo(() => {
    const q = props.query.toLowerCase()
    if (!q) return customSkills()
    return customSkills().filter(s => s.label.toLowerCase().includes(q))
  })

  const filteredFiles = createMemo(() => {
    const q = props.query.toLowerCase()
    const files = props.artifactFiles
    if (!files) return { generated: [], uploaded: [] }

    const generated = files.generated.filter(f => f.name.toLowerCase().includes(q))
    const uploaded = files.uploaded.filter(f => f.name.toLowerCase().includes(q))

    return { generated, uploaded }
  })

  // 虚拟化行:分组头 + 文件行展平为单一数组,
  const fileRows = createMemo<FileRow[]>(() => {
    const { generated, uploaded } = filteredFiles()
    const rows: FileRow[] = []
    if (generated.length > 0) {
      if (workspaceKind() !== "code") rows.push({ type: "section", key: "s:generated", title: "生成文件" })
      for (const file of generated) rows.push({ type: "file", key: `f:generated:${file.path}`, file })
    }
    if (uploaded.length > 0) {
      rows.push({ type: "section", key: "s:uploaded", title: "上传文件" })
      for (const file of uploaded) rows.push({ type: "file", key: `f:uploaded:${file.path}`, file })
    }
    return rows
  })

  // 搜索词变化 → 过滤结果变化,滚动复位到顶部(否则窗口停在旧偏移显示空白)
  let filesVirtualizer: VirtualizerHandle | undefined
  createEffect(on(() => props.query, () => filesVirtualizer?.scrollTo(0)))

  // 产品资产库数据加载
  createEffect(() => {
    if (activeTab() !== 'product-assets') return
    if (assetTopFolders().length > 0) return // 已加载
    
    setAssetLoading(true)
    setAssetError(null)
    
    fetchTeamTree(props.productId)
      .then((folders) => {
        setAssetTopFolders(folders)
      })
      .catch((err) => {
        setAssetError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        setAssetLoading(false)
      })
  })

  // 产品资源库: 子菜单定位和翻转逻辑
  createRenderEffect(() => {
    const stack = assetSubStack()
    if (stack.length <= 1) return
    if (!assetSecondaryRef) return
    const containerRect = assetSecondaryRef.getBoundingClientRect()
    const levelEls = assetSecondaryRef.querySelectorAll(':scope > div')
    
    let prevRightEdge = containerRect.right
    let prevLeftEdge = containerRect.left
    
    for (let i = 1; i < stack.length; i++) {
      const prevLevelEl = levelEls[i - 1] as HTMLElement | null
      const curLevelEl = levelEls[i] as HTMLElement | null
      if (!prevLevelEl || !curLevelEl) continue
      
      const activeItem = prevLevelEl.querySelector('.mention-asset-folder--selected') as HTMLElement | null
      if (!activeItem) continue
      
      // 垂直定位
      const itemRect = activeItem.getBoundingClientRect()
      const bottomOffset = containerRect.bottom - itemRect.bottom
      const panelMaxHeight = 420
      const panelTopIfBottom = itemRect.bottom - panelMaxHeight
      if (panelTopIfBottom < 8) {
        curLevelEl.style.top = `${itemRect.top - containerRect.top}px`
        curLevelEl.style.bottom = 'auto'
      } else {
        curLevelEl.style.bottom = `${bottomOffset}px`
        curLevelEl.style.top = 'auto'
      }
      
      // 水平定位
      const rightPos = prevRightEdge + 4
      const rightEdgeIfRight = rightPos + 248
      if (rightEdgeIfRight > window.innerWidth - 16) {
        // 翻转到左侧
        const leftPos = prevLeftEdge - 4 - 248
        curLevelEl.style.left = `${leftPos - containerRect.left}px`
        prevLeftEdge = leftPos
        prevRightEdge = leftPos + 248
      } else {
        curLevelEl.style.left = `${rightPos - containerRect.left}px`
        prevLeftEdge = rightPos
        prevRightEdge = rightPos + 248
      }
    }
  })

  // 点击顶级文件夹（一级菜单项）
  const handleTopFolderClick = async (folder: AssetFolder) => {
    if (selectedTopFolderId() === folder.id.toString()) {
      // 已选中，无操作
      return
    }
    
    setSelectedTopFolderId(folder.id.toString())
    setAssetSubStack([])
    
    // 加载子文件夹和文件
    try {
      const files = await fetchAssetFiles(folder.id)
      setAssetSubStack([{
        folder,
        children: folder.children ?? [],
        files,
        loadingFiles: false,
        selectedFolderId: null,
      }])
    } catch (err) {
      setAssetError(err instanceof Error ? err.message : String(err))
    }
  }

  // 点击子文件夹（二级及以下面板）
  const handleSubFolderClick = async (levelIndex: number, folder: AssetFolder) => {
    const stack = assetSubStack()
    if (levelIndex >= stack.length) return
    
    const level = stack[levelIndex]
    if (level.selectedFolderId === folder.id.toString()) {
      return
    }
    
    // 截断更深层级，并更新当前层的选中状态
    setAssetSubStack(prev => {
      if (levelIndex >= prev.length) return prev
      const next = prev.slice(0, levelIndex + 1)
      next[levelIndex] = { ...next[levelIndex], selectedFolderId: folder.id.toString() }
      return next
    })
    
    // 添加新层（先显示 loading）
    setAssetSubStack(prev => [...prev, {
      folder,
      children: folder.children ?? [],
      files: [],
      loadingFiles: true,
      selectedFolderId: null,
    }])
    
    // 加载文件
    try {
      const files = await fetchAssetFiles(folder.id)
      setAssetSubStack(prev => {
        const next = [...prev]
        if (next.length > 0) {
          next[next.length - 1] = { ...next[next.length - 1], files, loadingFiles: false }
        }
        return next
      })
    } catch (err) {
      setAssetError(err instanceof Error ? err.message : String(err))
    }
  }

  // 产品资产库文件选中态:基于 props.selections (doc 里的 chip),按 id 匹配
  // chip id = assetFileId(file) (唯一标识,下载后不变,即使 path 被改成本地路径)
  // 参照 addon-menu 的 isAssetFileSelected,用 id 而不是 filename 匹配,避免同名文件误判
  const isAssetFileSelected = (file: AssetFile) => {
    const id = assetFileId(file)
    return props.selections.some(s =>
      s.type === 'file' && (s as any).id === id
    )
  }

  // 在 assetSubStack 里按 id 查找 AssetFile (用于下载时从 chip id 反查文件元数据)
  const findAssetFileInStackByUrl = (url: string): AssetFile | undefined => {
    for (const level of assetSubStack()) {
      const f = level.files.find(file => assetFileId(file) === url)
      if (f) return f
    }
    return undefined
  }

  // 产品资产文件点击:chip path = assetFileId(file) 作唯一标识
  // (insertMention 会把 selection.path 存为 chip.attrs.id;sync plugin 提取时 selection.id = chip.attrs.id)
  // zip 资产下载后解压为文件夹,chip 标记 isFolder,发送时文案用"这个文件夹"
  // 关闭面板时批量下载,updateMentionPath 把本地路径补到 chip (按 id 匹配)
  const handleProductAssetClick = (file: AssetFile) => {
    const id = assetFileId(file)
    const isZip = (file.versionInfo?.[0]?.fileName ?? "").toLowerCase().endsWith(".zip")
    const selection: MentionSelection = {
      type: 'file',
      filename: getAssetDisplayName(file),
      path: id,
      isFolder: isZip || undefined,
      realPathName: file.realPathName,
    }
    if (isAssetFileSelected(file)) {
      props.onDeselect(selection)
    } else {
      props.onSelect(selection)
    }
  }

  // 收集选中的产品资产库文件:从 props.selections 反查 AssetFile
  // "未下载"判据:path === id(下载后 path 被补成本地路径 ≠ id,避免重复下载)
  const collectSelectedAssetFiles = (): AssetFile[] => {
    const result: AssetFile[] = []
    const seen = new Set<string>()
    for (const sel of props.selections) {
      if (sel.type !== 'file') continue
      const id = (sel as any).id as string | undefined
      const path = (sel as any).path as string
      if (!id || !path) continue
      if (path !== id) continue
      if (seen.has(id)) continue
      seen.add(id)
      const found = findAssetFileInStackByUrl(id)
      if (found) result.push(found)
    }
    return result
  }

  // 批量下载选中的产品资产库文件
  let assetDownloadAbortController: AbortController | undefined
  const downloadSelectedAssetFiles = async (selected: AssetFile[]) => {
    if (selected.length === 0) return
    setAssetDownloadCancelled(false)
    assetDownloadAbortController = new AbortController()
    setAssetDownloadOpen(true)
    try {
      for (const file of selected) {
        if (assetDownloadCancelled()) break
        setAssetDownloadCurrent(file.fileName)
        const localPath = await props.onDownloadProductAsset?.(file, () => {}, assetDownloadAbortController.signal)
        if (assetDownloadCancelled()) break
        // 用 chip id (assetFileId) 调 updateMentionPath,prosemirror 按 node.attrs.id 匹配后把 path 改成本地路径
        if (localPath) {
          props.onUpdateMentionPath?.(assetFileId(file), localPath)
        }
      }
      setAssetDownloadOpen(false)
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setAssetDownloadOpen(false)
        return
      }
      setAssetError(err instanceof Error ? err.message : String(err))
      setAssetDownloadOpen(false)
    } finally {
      assetDownloadAbortController = undefined
    }
  }

  // 关闭下载弹窗:移除未下载完成的 chip (path === id 即本地路径未补)
  const closeAssetDownload = () => {
    setAssetDownloadCancelled(true)
    assetDownloadAbortController?.abort()
    setAssetDownloadOpen(false)
    for (const sel of props.selections) {
      const id = (sel as any).id as string | undefined
      const path = (sel as any).path as string
      if (sel.type === 'file' && id && path && path === id) {
        props.onDeselect(sel)
      }
    }
  }

  const cancelDesignFileSelections = () => {
    for (const sel of sessionFileSelections()) {
      props.onDeselect(sel)
    }
    setSessionFileSelections([])
  }

  const closePopover = () => {
    cancelDesignFileSelections()
    props.onClose()
  }

  const confirmAndClose = () => {
    setSessionFileSelections([])
    props.onClose()
  }

  // 组件卸载时触发下载
  onCleanup(() => {
    const selectedFiles = collectSelectedAssetFiles()
    if (selectedFiles.length > 0) {
      void downloadSelectedAssetFiles(selectedFiles)
    }
  })

  // 产品资产库: 顶级文件夹筛选 — 仅在未打开任何文件夹时(一级菜单本身是最深层)才筛选
  // 一旦展开了文件夹,一级菜单变为父级导航,不再筛选,保证用户随时能切换到其他顶级文件夹
  const filteredAssetTopFolders = createMemo(() => {
    if (selectedTopFolderId()) return assetTopFolders()
    const q = props.query.toLowerCase()
    if (!q) return assetTopFolders()
    return assetTopFolders().filter(f => f.name.toLowerCase().includes(q))
  })

  // 产品资产库: 仅筛选"当前打开的最深层"的辅助函数
  // isDeepest = 当前 level 是 assetSubStack 的最后一项 (用户打开的最深层)
  // 父级层级不筛选,保留完整的导航上下文
  const filterAssetFolders = (folders: AssetFolder[], isDeepest: boolean) => {
    if (!isDeepest) return folders
    const q = props.query.toLowerCase()
    if (!q) return folders
    return folders.filter(c => c.name.toLowerCase().includes(q))
  }
  const filterAssetFiles = (files: AssetFile[], isDeepest: boolean) => {
    if (!isDeepest) return files
    const q = props.query.toLowerCase()
    if (!q) return files
    return files.filter(f => f.fileName.toLowerCase().includes(q))
  }

  // 取消下载
  const cancelAssetDownload = () => {
    setAssetDownloadCancelled(true)
  }

  onMount(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault()
        e.stopPropagation()
        if (activeTab() === 'skills') {
          if (selectedCategory() === 'platform') {
            setSelectedCategory('custom')
          } else if (selectedCategory() === 'custom') {
            setSelectedCategory('platform')
          }
        }
      }
      if (e.key === "Enter") {
        e.preventDefault()
        e.stopPropagation()
        if (activeTab() === 'skills') {
          const skills = selectedCategory() === 'platform' ? filteredPlatformSkills() : filteredCustomSkills()
          if (skills.length > 0) {
            handleSkillClick(skills[0])
          }
        } else if (activeTab() === 'files' && selectedCategory() === 'design') {
          const files = filteredFiles()
          if (files.generated.length > 0 || files.uploaded.length > 0) {
            const firstFile = files.generated[0] || files.uploaded[0]
            handleFileClick({ name: firstFile.name, path: firstFile.path })
          }
        }
      }
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        closePopover()
      }
    }
    document.addEventListener("keydown", handler, true)
    onCleanup(() => document.removeEventListener("keydown", handler, true))
  })

  const isSelected = (selection: MentionSelection) => {
    return props.selections.some(s => {
      if (s.type !== selection.type) return false
      if (s.type === 'skill') return s.name === (selection as any).name
      return s.filename === (selection as any).filename && s.path === (selection as any).path
    })
  }

  // onboarding 版本选择支持「不选择」后 product 可为 undefined：
  // 禁用产品资产库 Tab 并给 hover 提示（与附件面板/Insight 同一套）
  const productAssetsDisabledReason = () =>
    !props.productId
      ? "请先选择关联产品的项目"
      : !getDesktopApi()?.writeFileBuffer || !getDesktopApi()?.movePendingUploadToSession
        ? "请在桌面端导入产品资产"
        : undefined

  const handleSkillClick = (skill: PanelSkill) => {
    const selection: MentionSelection = { type: 'skill', name: skill.label, label: skill.label }
    if (isSelected(selection)) {
      props.onDeselect(selection)
    } else {
      props.onSelect(selection, { closeAfter: true })
      closePopover()
    }
  }

  const handleFileClick = (file: { name: string; path: string }) => {
    const selection: MentionSelection = { type: 'file', filename: file.name, path: file.path }
    if (isSelected(selection)) {
      props.onDeselect(selection)
      setSessionFileSelections(prev => prev.filter(s => !((s as any).filename === file.name && (s as any).path === file.path)))
    } else {
      props.onSelect(selection)
      setSessionFileSelections(prev => [...prev, selection])
    }
  }

  const secondaryPanelStyle = () => {
    const left = positionLeft()
    const bottom = '0'
    const sideStyle = left
      ? (secondaryLeftOffset() !== null
          ? { left: `${secondaryLeftOffset()}px`, right: 'auto', marginLeft: '0', marginRight: '0' }
          : { right: '100%', left: 'auto', marginLeft: '0', marginRight: '4px' })
      : { left: '100%', right: 'auto', marginLeft: '4px' }
    if (activeTab() === 'skills') {
      return { width: '257px', bottom, ...sideStyle }
    }
    if (activeTab() === 'product-assets') {
      return { width: '248px', bottom, ...sideStyle }
    }
    return { width: '400px', bottom, ...sideStyle }
  }

  return (
    <>
    <Portal>
      <div class="mention-popover-overlay" onMouseDown={(e) => e.preventDefault()} onClick={closePopover} />
    </Portal>
    <div class="mention-popover-container" ref={containerRef} onMouseDown={(e) => { if ((e.target as HTMLElement).closest("button")) e.preventDefault() }}>
      {/* Tab Switch */}
      <div class="mention-tab-container">
        <button
          type="button"
          class={`mention-tab-btn ${activeTab() === 'skills' ? 'mention-tab-btn--active' : ''}`}
          onClick={() => { setActiveTab('skills'); setSelectedCategory('platform') }}
        >
          技能库
        </button>
        <button
          type="button"
          class={`mention-tab-btn ${activeTab() === 'product-assets' ? 'mention-tab-btn--active' : ''}`}
          disabled={!!productAssetsDisabledReason()}
          title={productAssetsDisabledReason() ?? ""}
          onClick={() => { setActiveTab('product-assets') }}
        >
          产品资产库
        </button>
        <button
          type="button"
          class={`mention-tab-btn ${activeTab() === 'files' ? 'mention-tab-btn--active' : ''}`}
          onClick={() => {
            if (activeTab() !== 'files') props.onFilesTabOpen?.()
            setActiveTab('files'); setSelectedCategory('platform')
          }}
        >
          设计文件
        </button>
      </div>

      {/* Primary Panel */}
      <div class="mention-primary-panel">
        <Show when={activeTab() === 'skills'}>
          <button
            type="button"
            class={`mention-primary-item ${selectedCategory() === 'platform' ? 'mention-primary-item--selected' : ''}`}
            onClick={() => { setSelectedCategory('platform') }}
          >
            <PlatformSkillIcon />
            <span class="mention-primary-item-text">平台技能</span>
            <Icon name="chevron-right" size="small" class="mention-primary-item-arrow" />
          </button>
          <button
            type="button"
            class={`mention-primary-item ${selectedCategory() === 'custom' ? 'mention-primary-item--selected' : ''}`}
            onClick={() => { setSelectedCategory('custom') }}
          >
            <CustomSkillIcon />
            <span class="mention-primary-item-text">自定义技能</span>
            <Icon name="chevron-right" size="small" class="mention-primary-item-arrow" />
          </button>
        </Show>

        <Show when={activeTab() === 'files'}>
          <button
            type="button"
            class={`mention-primary-item ${selectedCategory() === 'design' ? 'mention-primary-item--selected' : ''}`}
            onClick={() => request(() => setSelectedCategory('design'), true)}
          >
            <DesignAssetIcon />
            <span class="mention-primary-item-text">设计资产</span>
            <Icon name="chevron-right" size="small" class="mention-primary-item-arrow" />
          </button>
        </Show>

        <Show when={activeTab() === 'product-assets'}>
          <Show when={assetLoading()}>
            <div class="mention-loading-state" style={{ padding: '16px' }}>
              加载中...
            </div>
          </Show>
          <Show when={assetError()}>
            <div class="mention-error-state" style={{ padding: '16px' }}>
              {assetError()}
            </div>
          </Show>
          <Show when={!assetLoading() && !assetError()}>
            <Show when={filteredAssetTopFolders().length === 0}>
              <div class="mention-empty-state">
                <img src={emptyPng} style={{ width: "80px", height: "80px", "user-select": "none", "-webkit-user-drag": "none" }} alt="" draggable={false} />
                <span class="mention-empty-state-text">暂无内容</span>
              </div>
            </Show>
            <For each={filteredAssetTopFolders()}>
              {(folder) => (
                <button
                  type="button"
                  class={`mention-primary-item ${selectedTopFolderId() === folder.id.toString() ? 'mention-primary-item--selected' : ''}`}
                  onClick={() => request(() => handleTopFolderClick(folder), true)}
                >
                  <Icon name="folder" size="small" />
                  <span class="mention-primary-item-text" title={folder.name}>{folder.name}</span>
                  <Icon name="chevron-right" size="small" class="mention-primary-item-arrow" />
                </button>
              )}
            </For>
          </Show>
        </Show>
      </div>

      {/* Secondary Panel - Skills */}
      <Show when={activeTab() === 'skills' && selectedCategory() === 'platform'}>
        <div class="mention-secondary-panel" style={secondaryPanelStyle()}>
          <div class="mention-secondary-content">
            <Show when={filteredPlatformSkills().length === 0}>
              <div class="mention-empty-state">
                <img src={emptyPng} style={{ width: "80px", height: "80px", "user-select": "none", "-webkit-user-drag": "none" }} alt="" draggable={false} />
                <span class="mention-empty-state-text">暂无内容</span>
              </div>
            </Show>
            <For each={filteredPlatformSkills()}>
              {(skill, i) => {
                const sel: MentionSelection = { type: 'skill', name: skill.label, label: skill.label }
                return (
                  <button
                    type="button"
                    class={`mention-secondary-item ${isSelected(sel) ? 'mention-secondary-item--selected' : ''}`}
                    onClick={() => handleSkillClick(skill)}
                  >
                    <Show when={isSelected(sel)}>
                      <Icon name="check" size="small" style="color: #0A59F7" />
                    </Show>
                    <span class="mention-secondary-item-text">{skill.label}</span>
                  </button>
                )
              }}
            </For>
          </div>
        </div>
      </Show>

      <Show when={activeTab() === 'skills' && selectedCategory() === 'custom'}>
        <div class="mention-secondary-panel" style={secondaryPanelStyle()}>
          <div class="mention-secondary-content">
            <Show when={filteredCustomSkills().length === 0}>
              <div class="mention-empty-state">
                <img src={emptyPng} style={{ width: "80px", height: "80px", "user-select": "none", "-webkit-user-drag": "none" }} alt="" draggable={false} />
                <span class="mention-empty-state-text">暂无内容</span>
              </div>
            </Show>
            <For each={filteredCustomSkills()}>
              {(skill, i) => {
                const sel: MentionSelection = { type: 'skill', name: skill.label, label: skill.label }
                return (
                  <button
                    type="button"
                    class={`mention-secondary-item ${isSelected(sel) ? 'mention-secondary-item--selected' : ''}`}
                    onClick={() => handleSkillClick(skill)}
                  >
                    <Show when={isSelected(sel)}>
                      <Icon name="check" size="small" style="color: #0A59F7" />
                    </Show>
                    <span class="mention-secondary-item-text">{skill.label}</span>
                  </button>
                )
              }}
            </For>
          </div>
        </div>
      </Show>

      {/* Secondary Panel - Files */}
      <Show when={activeTab() === 'files' && selectedCategory() === 'design' && filteredFiles()}>
        {(files) => (
          <div class="mention-secondary-panel" style={secondaryPanelStyle()}>
            <div class="mention-files-header">{workspaceKind() === "code" ? "项目文件" : "当前会话"}</div>
            <Show when={props.artifactFiles?.truncated}>
              <div class="mention-files-truncated">文件过多，仅显示部分结果，可能不完整</div>
            </Show>
            <div class="mention-secondary-content mention-secondary-content--files">
              <Show when={files().generated.length === 0 && files().uploaded.length === 0}>
                <div class="mention-empty-state">
                  <img src={emptyPng} style={{ width: "80px", height: "80px", "user-select": "none", "-webkit-user-drag": "none" }} alt="" draggable={false} />
                  <span class="mention-empty-state-text">暂无内容</span>
                </div>
              </Show>
              <Virtualizer
                data={fileRows()}
                overscan={6}
                itemSize={FILE_ROW_HEIGHT}
                ref={(handle) => { filesVirtualizer = handle }}
              >
                {(row) => {
                  if (row.type === "section") {
                    return (
                      <div style={{ height: `${FILE_SECTION_ROW_HEIGHT}px`, "padding-bottom": "4px" }}>
                        <div class="mention-section-title">{row.title}</div>
                      </div>
                    )
                  }
                  const file = row.file
                  const sel: MentionSelection = { type: 'file', filename: file.name, path: file.path }
                  const FileIcon = getFileIcon(file.kind, file.name)
                  return (
                    <div style={{ height: `${FILE_ROW_HEIGHT}px`, "padding-bottom": "4px" }}>
                      <button
                        type="button"
                        class={`mention-secondary-item ${isSelected(sel) ? 'mention-secondary-item--selected' : ''}`}
                        onClick={() => handleFileClick(file)}
                        onMouseEnter={(e) => handleDesignFileMouseEnter(e, file)}
                        onMouseLeave={handleDesignFileMouseLeave}
                      >
                        <div class={`mention-checkbox ${isSelected(sel) ? 'mention-checkbox--checked' : ''}`}>
                          <Show when={isSelected(sel)}>
                            <Icon name="check" size="small" style="color: white" />
                          </Show>
                        </div>
                        <FileIcon size={20} />
                        <span class="mention-secondary-item-text" title={file.name}>{file.name}</span>
                        <span class="mention-secondary-item-path" title={file.path}>{file.path}</span>
                      </button>
                    </div>
                  )
                }}
              </Virtualizer>
            </div>
            <div class="mention-files-footer">
              <button type="button" class="mention-files-footer-btn" onClick={closePopover}>取消</button>
              <button type="button" class="mention-files-footer-btn mention-files-footer-btn--primary" onClick={confirmAndClose}>确认</button>
            </div>
          </div>
        )}
      </Show>

      {/* Product Assets Secondary Panel */}
      <Show when={activeTab() === 'product-assets' && selectedTopFolderId()}>
        <div class="mention-secondary-panel" ref={assetSecondaryRef} style={{ ...secondaryPanelStyle(), overflow: 'visible' }}>
          <For each={assetSubStack()}>
            {(level, levelIndex) => {
              const isDeepest = () => levelIndex() === assetSubStack().length - 1
              const visibleChildren = () => filterAssetFolders(level.children, isDeepest())
              const visibleFiles = () => filterAssetFiles(level.files, isDeepest())
              return (
                <div
                  class={levelIndex() === 0 ? 'mention-asset-root' : 'mention-asset-level'}
                  style={{
                    position: levelIndex() === 0 ? 'static' : 'absolute',
                    left: levelIndex() === 0 ? undefined : `${levelIndex() * 252}px`,
                    top: levelIndex() === 0 ? undefined : 0,
                    width: levelIndex() === 0 ? undefined : '248px',
                    'max-height': '420px',
                    'overflow-y': 'auto',
                    'overflow-x': 'hidden',
                  }}
                >
                  {/* 子文件夹列表 */}
                  <For each={visibleChildren()}>
                    {(folder) => (
                      <button
                        type="button"
                        class={`mention-asset-folder ${level.selectedFolderId === folder.id.toString() ? 'mention-asset-folder--selected' : ''}`}
                        onClick={() => handleSubFolderClick(levelIndex(), folder)}
                      >
                        <Icon name="folder" size="small" />
                        <span class="mention-asset-folder-name" title={folder.name}>{folder.name}</span>
                        <Icon name="chevron-right" size="small" />
                      </button>
                    )}
                  </For>

                  {/* 文件列表 */}
                  <Show when={visibleFiles().length > 0}>
                    <For each={visibleFiles()}>
                      {(file) => {
                        // type 40 走 getAssetThumb(snapshot 优先/图片类下载路径真图/后缀图标);
                        // type 30 与附件面板弹窗一致:snapshot 有值显示真图,否则显示类型图标
                        const thumbUrl = file.type === 40
                          ? getAssetThumb(file)
                          : (file.snapshot ? encodeAssetUrl(joinUrl(file.s3BaseUrl, file.snapshot)) : undefined)
                        const FileIcon = thumbUrl
                          ? undefined
                          : getFileIcon(inferKindFromUrl(file.convertHtmlUrl), file.fileName)
                        return (
                          <button
                            type="button"
                            class={`mention-secondary-item mention-secondary-item--asset ${isAssetFileSelected(file) ? 'mention-secondary-item--selected' : ''}`}
                            onClick={() => handleProductAssetClick(file)}
                            onMouseEnter={(e) => {
                              const itemRect = e.currentTarget.getBoundingClientRect()

                              setAssetPreview(file)
                              setAssetPreviewLevel(levelIndex())

                              // hover 弹窗使用 Portal，使用视口坐标
                              const previewWidth = 256
                              const previewHeight = 330

                              // 默认：文件项右侧
                              const defaultLeft = itemRect.right + 12
                              const rightEdge = defaultLeft + previewWidth
                              let left: number

                              if (rightEdge > window.innerWidth - 16) {
                                // 溢出右侧 → 定位在文件项左侧
                                left = itemRect.left - previewWidth - 12
                                if (left < 16) {
                                  left = 16
                                }
                              } else {
                                left = defaultLeft
                              }

                              // 垂直定位：下边对齐
                              const bottom = window.innerHeight - itemRect.bottom
                              const popupTopInViewport = itemRect.bottom - previewHeight

                              let top: number | null = null

                              if (popupTopInViewport < 16) {
                                top = itemRect.top
                              }

                              setAssetPreviewLeft(Math.max(16, left))
                              setAssetPreviewBottom(top ? null : bottom)
                              setAssetPreviewTop(top)
                            }}
                            onMouseLeave={() => setAssetPreview(null)}
                          >
                            <div class={`mention-checkbox ${isAssetFileSelected(file) ? 'mention-checkbox--checked' : ''}`}>
                              <Show when={isAssetFileSelected(file)}>
                                <Icon name="check" size="small" style="color: white" />
                              </Show>
                            </div>
                            <Show when={thumbUrl} fallback={
                              <img src={getAssetIconByExtension(file.fileName)} alt="" draggable={false} style="width: 20px; height: 20px; object-fit: contain;" />
                            }>
                              <img class="asset-grid-icon" src={thumbUrl} alt="" draggable={false} style="width: 20px; height: 20px; object-fit: cover; border-radius: 4px;" />
                            </Show>
                            <span class="mention-secondary-item-text" title={file.fileName}>{file.fileName}</span>
                          </button>
                        )
                      }}
                    </For>
                  </Show>

                  {/* 加载中 */}
                  <Show when={level.loadingFiles}>
                    <div class="mention-loading-state">
                      加载中...
                    </div>
                  </Show>

                  {/* 空状态 */}
                  <Show when={visibleChildren().length === 0 && visibleFiles().length === 0 && !level.loadingFiles}>
                    <div class="mention-empty-state">
                      <img src={emptyPng} style={{ width: "80px", height: "80px", "user-select": "none", "-webkit-user-drag": "none" }} alt="" draggable={false} />
                      <span class="mention-empty-state-text">暂无内容</span>
                    </div>
                  </Show>
                </div>
              )
            }}
          </For>
        </div>
      </Show>
    </div>
    
    {/* hover 预览弹窗 */}
    <Portal>
      <Show when={assetPreview()}>
        <div
          class="mention-asset-preview"
          style={{
            position: 'fixed',
            left: `${assetPreviewLeft()}px`,
            bottom: assetPreviewBottom() !== null ? `${assetPreviewBottom()}px` : undefined,
            top: assetPreviewTop() !== null ? `${assetPreviewTop()}px` : undefined,
          }}
          onMouseEnter={() => {
            // 可以添加逻辑让用户可以移动到弹窗上
          }}
          onMouseLeave={() => {
            setAssetPreview(null)
            setAssetPreviewLevel(null)
            setAssetPreviewBottom(null)
          }}
        >
          <div class="mention-asset-preview-header">{assetPreview()!.fileName}</div>
          <div class="mention-asset-preview-image">
            <Show
              when={assetPreview()!.type === 40}
              fallback={
                <img
                  src={joinUrl(assetPreview()!.s3BaseUrl, assetPreview()!.snapshot)}
                  alt={assetPreview()!.fileName}
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = 'none'
                  }}
                />
              }
            >
              {/* type 40:png/jpeg/jpg/svg 显示下载路径图片,其他后缀显示对应图标 */}
              <Show when={getAssetThumbKind(assetPreview()!) === "image"}>
                <img
                  src={getAssetThumb(assetPreview()!)}
                  alt={assetPreview()!.fileName}
                  style="width: 100%; height: 100%; object-fit: scale-down;"
                />
              </Show>
              <Show when={getAssetThumbKind(assetPreview()!) === "icon"}>
                <img
                  src={getAssetThumb(assetPreview()!)}
                  alt={assetPreview()!.fileName}
                  style="width: 48px; height: 48px; object-fit: contain;"
                />
              </Show>
            </Show>
          </div>
        </div>
      </Show>
    </Portal>

    {/* 设计文件 hover 预览弹窗 — 图片用 img,html 用 iframe(居中),其它显示"暂不支持预览" */}
    <Portal>
      <Show when={designFilePreview()}>
        <div
          class="mention-design-preview"
          style={{
            position: 'fixed',
            left: `${designPreviewLeft()}px`,
            bottom: designPreviewBottom() !== null ? `${designPreviewBottom()}px` : undefined,
            top: designPreviewTop() !== null ? `${designPreviewTop()}px` : undefined,
          }}
          onMouseEnter={() => {
            // 用户移到弹窗上:取消关闭定时器,让 iframe 内容可交互/滚动
            if (designPreviewTimer) { clearTimeout(designPreviewTimer); designPreviewTimer = undefined }
          }}
          onMouseLeave={() => {
            setDesignFilePreview(null)
            setDesignPreviewBottom(null)
            setDesignPreviewTop(null)
          }}
        >
          <div class="mention-design-preview-name">{designFilePreview()!.name}</div>
          <div class="mention-design-preview-size">文件大小: {formatFileSize(designFilePreview()!.size)}</div>
          <div class="mention-design-preview-stage">
            <Show when={designPreviewKind(designFilePreview()!) === "image"}>
              <img
                src={`${pathToLocalUrl(designFilePreview()!.path)}?v=${designFilePreview()!.mtime}`}
                alt=""
                class="mention-design-preview-img"
                draggable={false}
              />
            </Show>
            <Show when={designPreviewKind(designFilePreview()!) === "html"}>
              <div class="mention-design-preview-html">
                <iframe
                  src={`${pathToLocalUrl(designFilePreview()!.path)}?v=${designFilePreview()!.mtime}`}
                  sandbox="allow-scripts"
                />
              </div>
            </Show>
            <Show when={designPreviewKind(designFilePreview()!) === "unsupported"}>
              <div class="mention-design-preview-unsupported">
                <img src={emptyPng} style={{ width: "80px", height: "80px", "user-select": "none", "-webkit-user-drag": "none" }} alt="" draggable={false} />
                <span class="mention-design-preview-unsupported-text">当前文件格式暂不支持预览</span>
              </div>
            </Show>
          </div>
        </div>
      </Show>
    </Portal>
    
    {/* 下载弹窗 */}
    <Portal>
      <Show when={assetDownloadOpen()}>
        <div class="mention-download-overlay" onClick={cancelAssetDownload}>
          <div class="mention-download-dialog" onClick={(e) => e.stopPropagation()}>
            <div class="mention-download-header">
              <span class="mention-download-title">从产品资产库接收</span>
              <button type="button" class="mention-download-close" onClick={cancelAssetDownload}>
                <Icon name="close" size="small" />
              </button>
            </div>
            <div class="mention-download-body">
              <div class="mention-download-text">资源下载中</div>
              <Show when={assetDownloadCurrent()}>
                <div class="mention-download-current">{assetDownloadCurrent()}</div>
              </Show>
            </div>
          </div>
        </div>
      </Show>
    </Portal>
    {gate}
  </>
  )
}
