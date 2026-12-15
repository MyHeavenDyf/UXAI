import { createSignal, createMemo, createEffect, For, Show, on, onCleanup, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { useUploadRiskGate } from "@/components/upload-risk-gate"
import { useWorkspaceKind } from "@/hooks/use-workspace-kind"
import { Icon } from "@opencode-ai/ui/icon"
import { Button } from "@opencode-ai/ui/button"
import type { PanelSkill, SkillConfigEntry } from "../skill-config-types"
import type { ArtifactFile } from "../../utils/artifact-file-api"
import { pathToLocalUrl } from "../../utils/artifact-file-api"
import { PlatformSkillIcon, CustomSkillIcon, DesignAssetIcon } from "../mention-popover/icons"
import { getFileIcon } from "../../icons/file-type-icons"
import emptyPng from "../../icons/empty.png"
import { LinkUrlIcon, AttachmentIcon, SkillsIcon, AssetsIcon, DesignFilesIcon } from "./icons"
import { assetFileId, type AssetFile } from "./asset-library"
import { AssetDialog } from "./asset-dialog"
import { LibraryDialog } from "./library-dialog"
import { tracker } from "@/utils/tracker"
import type { AddonMenuProps, AddonMenuItemKey, MenuSelection, AddonSkillConfig } from "./types"
import "./styles.css"

export type { AddonMenuProps, AddonMenuItemKey, AddonMenuSlot, MenuSelection, AddonSkillConfig } from "./types"
type MentionSelection = MenuSelection

export function AddonMenu(props: AddonMenuProps): JSX.Element {
  const trackerModule = () => props.trackerModule ?? "design"
  const { request, gate } = useUploadRiskGate({ module: trackerModule() })
  const skillCfg = () => props.skillConfig ?? {}
  // 代码工作区:设计文件列表为项目级,标题显示「项目文件」
  const workspaceKind = useWorkspaceKind()

  const [open, setOpen] = createSignal(false)
  const [activeSecondary, setActiveSecondary] = createSignal<string | null>(null)
  const [skillsCategory, setSkillsCategory] = createSignal<'platform' | 'custom'>('platform')
  const [urlDialogOpen, setUrlDialogOpen] = createSignal(false)
  const [urlValue, setUrlValue] = createSignal("")
  const [urlDialogBOpen, setUrlDialogBOpen] = createSignal(false)
  const [urlProgress, setUrlProgress] = createSignal(0)
  const [urlStepText, setUrlStepText] = createSignal("Step 1 - 接收数据")
  const [urlError, setUrlError] = createSignal<string | null>(null)
  const [urlCancelled, setUrlCancelled] = createSignal(false)
  const [assetDownloadOpen, setAssetDownloadOpen] = createSignal(false)
  const [assetDownloadCancelled, setAssetDownloadCancelled] = createSignal(false)
  let assetDownloadAbortController: AbortController | undefined
  // 设计文件项 hover 预览(图片用 img,html 用 iframe,其它不显示)
  const [designFilePreview, setDesignFilePreview] = createSignal<ArtifactFile | null>(null)
  const [designPreviewLeft, setDesignPreviewLeft] = createSignal<number>(0)
  const [designPreviewBottom, setDesignPreviewBottom] = createSignal<number | null>(null)
  const [designPreviewTop, setDesignPreviewTop] = createSignal<number | null>(null)
  let designPreviewTimer: ReturnType<typeof setTimeout> | undefined

  // 设计文件预览:图片(svg/image)用 img,html 用 iframe,其它显示"暂不支持预览"空状态
  const designPreviewKind = (file: ArtifactFile): "image" | "html" | "unsupported" => {
    if (file.kind === "svg" || file.kind === "image") return "image"
    if (file.kind === "html") return "html"
    return "unsupported"
  }

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes}B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
  }

  const handleDesignFileMouseEnter = (e: MouseEvent, file: ArtifactFile) => {
    if (designPreviewTimer) { clearTimeout(designPreviewTimer); designPreviewTimer = undefined }
    const target = e.currentTarget as HTMLElement
    const itemRect = target.getBoundingClientRect()
    const containerRect = filesSecondaryRef!.getBoundingClientRect()
    setDesignFilePreview(file)
    const previewWidth = 256
    const defaultLeft = itemRect.right - containerRect.left + 12
    const rightEdge = containerRect.left + defaultLeft + previewWidth
    let left: number
    if (rightEdge > window.innerWidth - 16) {
      left = itemRect.left - containerRect.left - previewWidth - 12
      if (containerRect.left + left < 16) {
        left = 16 - containerRect.left
      }
    } else {
      left = defaultLeft
    }
    setDesignPreviewLeft(left)
    const previewHeight = 330
    const bottomOffset = containerRect.bottom - itemRect.bottom
    const panelTopIfBottom = itemRect.bottom - previewHeight
    if (panelTopIfBottom < 16) {
      setDesignPreviewTop(itemRect.top - containerRect.top)
      setDesignPreviewBottom(null)
    } else {
      setDesignPreviewBottom(bottomOffset)
      setDesignPreviewTop(null)
    }
  }

  const handleDesignFileMouseLeave = () => {
    designPreviewTimer = setTimeout(() => {
      setDesignFilePreview(null)
      setDesignPreviewBottom(null)
      setDesignPreviewTop(null)
    }, 100)
  }
  let assetPreviewTimer: ReturnType<typeof setTimeout> | undefined
  const [triggerTip, setTriggerTip] = createSignal<{ left: number; top: number } | null>(null)
  const [menuPosition, setMenuPosition] = createSignal<{ left: number; bottom: number } | null>(null)
  const [localFileSelections, setLocalFileSelections] = createSignal<MentionSelection[]>([])
  const fileSelectionChanges = new Map<string, { initial?: Extract<MentionSelection, { type: "file" }>; selection: Extract<MentionSelection, { type: "file" }> }>()
  // 产品资产库弹窗(spec 改版:点击菜单项弹居中弹窗,不再是子菜单)
  const [assetDialogOpen, setAssetDialogOpen] = createSignal(false)
  const [libraryDialogOpen, setLibraryDialogOpen] = createSignal(false)
  // 打开弹窗时的 chip id 快照;取消/关闭时移除快照之外(本次新增)的 chip
  let assetChipSnapshot = new Set<string>()

  let triggerRef: HTMLButtonElement | undefined
  let menuRef: HTMLDivElement | undefined
  let skillsSecondaryRef: HTMLDivElement | undefined
  let filesSecondaryRef: HTMLDivElement | undefined

  const platformSkills = createMemo(() => {
    const panel = skillCfg().panel
    if (!panel) return []
    const commonLabels = new Set((panel.common ?? []).map(s => s.label))
    return (panel.octo_make ?? []).filter(s => !commonLabels.has(s.label))
  })

  const customSkills = createMemo(() => {
    return skillCfg().panel?.common ?? []
  })

  const isSelected = (selection: MentionSelection) => {
    return props.selections.some(s =>
      s.type === selection.type &&
      (s.type === 'skill' ? s.name === (selection as any).name : s.path === (selection as any).path)
    )
  }

  const isFileSelectedLocal = (selection: MentionSelection) => {
    if (props.controlledFiles) return isSelected(selection)
    return localFileSelections().some(s =>
      s.type === 'file' && s.path === (selection as any).path
    )
  }

  // 打开状态下监听 resize/scroll,实时校正面板位置;按钮滚出视口(登录/布局变化)时自动关闭面板,
  // 避免面板以失效坐标渲染在视口外、后续点击表现为"开/关一个看不见的面板"
  createEffect(() => {
    if (!open()) return
    const update = () => {
      const rect = triggerRef?.getBoundingClientRect()
      if (!rect || (rect.left === 0 && rect.top === 0 && rect.width === 0 && rect.height === 0)) return
      const inViewport =
        rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth
      if (!inViewport) {
        setOpen(false)
        setMenuPosition(null)
        return
      }
      setMenuPosition({ left: rect.left, bottom: window.innerHeight - rect.top })
    }
    update()
    window.addEventListener("resize", update)
    window.addEventListener("scroll", update, true)
    onCleanup(() => {
      window.removeEventListener("resize", update)
      window.removeEventListener("scroll", update, true)
    })
  })

  // 兜底打开后的位置追踪:按钮恢复可见(rect 非全零)时把面板校正到按钮旁(最多 10s)
  const repositionWhenTriggerVisible = (attempt = 0) => {
    if (!open()) return
    const rect = triggerRef?.getBoundingClientRect()
    const zero = !rect || (rect.left === 0 && rect.top === 0 && rect.width === 0 && rect.height === 0)
    if (!zero) {
      setMenuPosition({ left: rect.left, bottom: window.innerHeight - rect.top })
      return
    }
    if (attempt < 50) {
      setTimeout(() => repositionWhenTriggerVisible(attempt + 1), 200)
    }
  }

  // 打开面板(按实际点击元素定位);rect 全零(祖先 display:none,登录/重建竞态)时逐帧重试,
  // 重试耗尽仍全零则以固定位置兜底打开,并启动位置追踪等按钮恢复可见后校正
  const openMenuAt = (getRect: () => DOMRect): void => {
    const rect = getRect()
    const zero = rect.left === 0 && rect.top === 0 && rect.width === 0 && rect.height === 0
    if (zero) {
      if (attemptCounter < 10) {
        attemptCounter++
        requestAnimationFrame(() => openMenuAt(getRect))
        return
      }
      attemptCounter = 0
      console.warn("[addon-menu] trigger rect still zero after retries, fallback position")
      setMenuPosition({ left: 24, bottom: 24 })
      finishOpen()
      repositionWhenTriggerVisible()
      return
    }
    attemptCounter = 0
    setMenuPosition({ left: rect.left, bottom: window.innerHeight - rect.top })
    finishOpen()
  }

  let attemptCounter = 0

  const finishOpen = () => {
    setLocalFileSelections([])
    fileSelectionChanges.clear()
    props.onOpen?.()
    setOpen(true)
    setActiveSecondary(null)
    setSkillsCategory('platform')
    props.onSkillsOpen?.()
  }

  const handleTriggerClick = (e: MouseEvent) => {
    e.stopPropagation()
    const ae = document.activeElement as HTMLElement | null
    if (ae && !ae.isConnected) ae.blur?.()
    const target = e.currentTarget as HTMLElement
    const getRect = () => target.getBoundingClientRect()
    const rect = getRect()
    // 按钮不可见(rect 全零):收起可能残留的僵尸面板,待恢复可见后重新打开
    if (rect.width === 0 || rect.height === 0) {
      setOpen(false)
      setMenuPosition(null)
      return
    }
    if (!open()) {
      openMenuAt(getRect)
    } else {
      // 已打开:本次点击 = 与取消一致(取消所有设计文件选中并关闭);位置漂移时重新定位并保持打开
      const pos = menuPosition()
      const expectedLeft = rect.left
      const expectedBottom = window.innerHeight - rect.top
      if (!pos || pos.left !== expectedLeft || pos.bottom !== expectedBottom) {
        setMenuPosition({ left: expectedLeft, bottom: expectedBottom })
        return
      }
      closeMenu()
    }
  }

  // 取消本次所有设计文件选中(移除已插入的 chips)
  const cancelDesignFileSelections = () => {
    if (props.transactionalFiles && props.controlledFiles) {
      for (const [path, change] of fileSelectionChanges) {
        const current = props.selections.some(selection => selection.type === "file" && selection.path === path)
        if (change.initial && !current) props.onSelect(change.initial)
        if (!change.initial && current) props.onDeselect(change.selection)
      }
      fileSelectionChanges.clear()
      return
    }
    for (const sel of localFileSelections()) {
      props.onDeselect(sel)
    }
    setLocalFileSelections([])
  }

  const closeMenu = (commit = false) => {
    if (commit && props.transactionalFiles && props.controlledFiles) fileSelectionChanges.clear()
    else cancelDesignFileSelections()
    setOpen(false)
    setActiveSecondary(null)
    setSkillsCategory('platform')
  }

  createEffect(on(() => props.closeWhen, (shouldClose) => {
    if (shouldClose && open()) closeMenu()
  }))

  const confirmDesignFileSelections = () => {
    setLocalFileSelections([])
    setOpen(false)
    setActiveSecondary(null)
    setSkillsCategory('platform')
  }

  const closeMenuSilent = () => {
    setLocalFileSelections([])
    fileSelectionChanges.clear()
    setOpen(false)
    setActiveSecondary(null)
    setSkillsCategory('platform')
  }

  const handleSkillClick = (skill: PanelSkill) => {
    const selection: MentionSelection = { type: 'skill', name: skill.label, label: skill.label }
    if (isSelected(selection)) {
      props.onDeselect(selection)
    } else {
      props.onSelect(selection)
      tracker.interaction({ module: trackerModule(), name: "addon-select-skill", extend: JSON.stringify({ name: skill.label }) })
      closeMenu(true)
    }
  }

  const handleFileClick = (file: { name: string; path: string }) => {
    const selection: MentionSelection = { type: 'file', filename: file.name, path: file.path }
    if (props.transactionalFiles && props.controlledFiles && !fileSelectionChanges.has(file.path)) {
      fileSelectionChanges.set(file.path, {
        initial: props.selections.find((item): item is Extract<MentionSelection, { type: "file" }> => item.type === "file" && item.path === file.path),
        selection,
      })
    }
    if (isFileSelectedLocal(selection)) {
      setLocalFileSelections(prev => prev.filter(s => !(s.type === 'file' && s.path === file.path)))
      props.onDeselect(selection)
    } else {
      setLocalFileSelections(prev => [...prev, selection])
      props.onSelect(selection)
      tracker.interaction({ module: trackerModule(), name: "addon-select-design-file", extend: JSON.stringify({ filename: file.name }) })
    }
  }

  // 批量下载所有选中的产品资源库文件(弹窗确认时触发)
  const downloadSelectedAssetFiles = async (selected: AssetFile[]) => {
    if (selected.length === 0) return
    setAssetDownloadCancelled(false)
    assetDownloadAbortController = new AbortController()
    setAssetDownloadOpen(true)
    try {
      for (const file of selected) {
        if (assetDownloadCancelled()) break
        const localPath = await props.onDownloadProductAsset?.(file, () => {}, assetDownloadAbortController.signal).catch(error => {
          if (!props.onAssetDownloadError || assetDownloadCancelled()) throw error
          props.onAssetDownloadError(error)
          return undefined
        })
        if (assetDownloadCancelled()) break
        // Fill chip path with the local saved path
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
      console.warn("[addon-menu] asset download failed", err)
      props.onAssetDownloadError?.(err)
      setAssetDownloadOpen(false)
    } finally {
      assetDownloadAbortController = undefined
    }
  }

  // 弹窗确认:关闭弹窗 + 批量下载选中的文件(行为同原"触发附件面板关闭")
  const handleAssetDialogConfirm = (selectedFiles: AssetFile[]) => {
    setAssetDialogOpen(false)
    setLibraryDialogOpen(false)
    if (selectedFiles.length > 0) {
      void downloadSelectedAssetFiles(selectedFiles)
    }
  }

  // 弹窗取消/关闭:移除本次新增的 chip(id 不在快照中)并关闭弹窗
  const handleAssetDialogCancel = () => {
    for (const sel of props.selections) {
      if (sel.type !== "file") continue
      const id = (sel as any).id as string | undefined
      if (id && !assetChipSnapshot.has(id)) {
        props.onDeselect(sel)
      }
    }
    setAssetDialogOpen(false)
    setLibraryDialogOpen(false)
  }

  const closeAssetDownload = () => {
    setAssetDownloadCancelled(true)
    assetDownloadAbortController?.abort()
    setAssetDownloadOpen(false)
    // Remove chips not yet downloaded (path === id means the local path hasn't been filled in)
    for (const sel of props.selections) {
      const id = (sel as any).id as string | undefined
      const path = (sel as any).path as string
      if (sel.type === 'file' && id && path && path === id) {
        props.onDeselect(sel)
      }
    }
    // TODO: delete already-downloaded local files (need to track downloaded paths)
  }

  onCleanup(() => {
    if (!props.cancelOnDispose) return
    setAssetDownloadCancelled(true)
    assetDownloadAbortController?.abort()
    urlAbortController?.abort()
    clearTimeout(designPreviewTimer)
  })

  const handleAddAttachment = () => {
    request(() => {
      closeMenu(true)
      props.onAddAttachment?.()
    })
  }

  // Click-outside handling
  createEffect(() => {
    if (!open()) return
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (target.closest(".addon-menu-container")) return
      if (target.closest(".addon-menu-trigger")) return
      if (target.closest(".addon-menu-url-overlay")) return
      if (target.closest(".make-model-risk-overlay")) return
      closeMenu()
    }
    document.addEventListener("mousedown", handler)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      closeMenu()
      triggerRef?.focus()
    }
    document.addEventListener("keydown", onKeyDown)
    onCleanup(() => {
      document.removeEventListener("mousedown", handler)
      document.removeEventListener("keydown", onKeyDown)
    })
  })

  // Update secondary panel positioning (bottom-aligned with clicked item)
  createEffect(() => {
    if (!open() || (activeSecondary() !== "skills" && activeSecondary() !== "files") || !menuRef) return
    const cls = activeSecondary() === 'skills' ? '.addon-menu-item--skills'
      : '.addon-menu-item--files'
    const itemEl = menuRef.querySelector(cls) as HTMLElement | null
    const secondaryRef = activeSecondary() === 'skills' ? skillsSecondaryRef
      : filesSecondaryRef
    if (!itemEl || !secondaryRef) return
    const containerRect = menuRef.getBoundingClientRect()
    const itemRect = itemEl.getBoundingClientRect()
    secondaryRef.style.bottom = `${containerRect.bottom - itemRect.bottom}px`
  })

  // Update tertiary panel positioning (bottom-aligned with category item)
  createEffect(() => {
    if (!open() || (activeSecondary() !== "skills" && activeSecondary() !== "files")) return
    const secondaryRef = activeSecondary() === 'skills' ? skillsSecondaryRef : filesSecondaryRef
    if (!secondaryRef) return
    // skills: find the active category item; files: find the 设计资产 item (always active)
    const itemEl = activeSecondary() === 'skills'
      ? secondaryRef.querySelector(skillsCategory() === 'platform' ? '.addon-menu-category--platform' : '.addon-menu-category--custom') as HTMLElement | null
      : secondaryRef.querySelector('.addon-menu-item--active') as HTMLElement | null
    const tertiaryEl = secondaryRef.querySelector('.addon-menu-tertiary') as HTMLElement | null
    if (!itemEl || !tertiaryEl) return
    const containerRect = secondaryRef.getBoundingClientRect()
    const itemRect = itemEl.getBoundingClientRect()
    tertiaryEl.style.bottom = `${containerRect.bottom - itemRect.bottom}px`
  })

  // Check viewport collision for secondary panel (flip to left if overflow)
  createEffect(() => {
    if (!open() || (activeSecondary() !== "skills" && activeSecondary() !== "files") || !menuRef) return
    const rect = menuRef.getBoundingClientRect()
    // secondary panel width: skills=200, files=200 (files tertiary is 400 but positioned relative to secondary)
    const panelWidth = 200
    const spaceRight = window.innerWidth - rect.right
    const secondaryRef = activeSecondary() === 'skills' ? skillsSecondaryRef
      : filesSecondaryRef
    if (!secondaryRef) return
    if (spaceRight < panelWidth + 16) {
      secondaryRef.style.left = 'auto'
      secondaryRef.style.right = '100%'
      secondaryRef.style.marginRight = '4px'
      secondaryRef.style.marginLeft = ''
    } else {
      secondaryRef.style.right = 'auto'
      secondaryRef.style.left = '100%'
      secondaryRef.style.marginLeft = '4px'
      secondaryRef.style.marginRight = ''
    }
  })

  const menuStyle = () => {
    const pos = menuPosition()
    if (!pos) return {}
    return {
      left: `${pos.left}px`,
      bottom: `${pos.bottom}px`,
    }
  }

  const closeUrlDialog = () => {
    setUrlDialogOpen(false)
    setUrlValue("")
  }

  const isValidHref = (value: string): boolean => {
    try {
      const u = new URL(value)
      return u.protocol === "http:" || u.protocol === "https:"
    } catch {
      return false
    }
  }

  let urlAbortController: AbortController | undefined

  const handleUrlConfirm = async () => {
    const value = urlValue().trim()
    if (!isValidHref(value)) {
      setUrlError("请输入有效的 URL")
      return
    }
    setUrlError(null)
    setUrlDialogOpen(false)
    setUrlValue("")
    setUrlProgress(0)
    setUrlStepText("Step 1 - 接收数据")
    setUrlCancelled(false)
    urlAbortController = new AbortController()
    setUrlDialogBOpen(true)

    try {
      await props.onAddAttachmentFromUrl?.(value, (pct) => {
        if (urlCancelled()) throw new DOMException("Aborted", "AbortError")
        setUrlProgress(pct)
        if (pct >= 60) {
          setUrlStepText("Step 3 - 文件置入到对话框内")
        }
      }, urlAbortController.signal)
      if (!urlCancelled()) {
        setUrlDialogBOpen(false)
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        // User cancelled — just close dialog B, no error display
        setUrlDialogBOpen(false)
        return
      }
      setUrlError(err instanceof Error ? err.message : "下载失败")
      setUrlDialogBOpen(false)
      // Reopen dialog A so the user can see the error and retry
      setUrlDialogOpen(true)
      setUrlValue(value)
    } finally {
      urlAbortController = undefined
    }
  }

  const closeUrlDialogB = () => {
    setUrlCancelled(true)
    urlAbortController?.abort()
    setUrlDialogBOpen(false)
  }

  // 内置菜单项渲染(items 配置编排用)
  const renderBuiltinItem = (key: AddonMenuItemKey): JSX.Element => {
    switch (key) {
      case "skills":
        return (
          <button
            type="button"
            class={`addon-menu-item addon-menu-item--skills ${activeSecondary() === 'skills' ? 'addon-menu-item--active' : ''}`}
            onClick={() => {
              if (activeSecondary() === 'skills') {
                setActiveSecondary(null)
              } else {
                setActiveSecondary('skills')
                setSkillsCategory('platform')
              }
            }}
          >
            <span class="addon-menu-item-icon"><SkillsIcon /></span>
            <span class="addon-menu-item-text">技能库</span>
            <Icon name="chevron-right" size="small" class="addon-menu-item-arrow" />
          </button>
        )
      case "productAssets":
        return (
          <button
            type="button"
            class="addon-menu-item"
            disabled={!!props.productAssetsDisabledReason}
            title={props.productAssetsDisabledReason}
            onClick={() => {
              request(() => {
                // 快照当前 chip id,取消/关闭时移除本次新增的
                assetChipSnapshot = new Set(
                  props.selections.map(s => (s as any).id as string).filter(Boolean),
                )
                closeMenu(true)
                setAssetDialogOpen(true)
              }, true)
            }}
          >
            <span class="addon-menu-item-icon"><AssetsIcon /></span>
            <span class="addon-menu-item-text">产品资产库</span>
            <Icon name="chevron-right" size="small" class="addon-menu-item-arrow" />
          </button>
        )
      case "assetLibrary":
        return (
          <button
            type="button"
            class="addon-menu-item"
            disabled={!!props.assetLibraryDisabledReason}
            title={props.assetLibraryDisabledReason}
            onClick={() => {
              request(() => {
                // 快照当前 chip id,取消/关闭时移除本次新增的(同产品资产库)
                assetChipSnapshot = new Set(
                  props.selections.map(s => (s as any).id as string).filter(Boolean),
                )
                closeMenu(true)
                setLibraryDialogOpen(true)
              }, true)
            }}
          >
            <span class="addon-menu-item-icon"><AssetsIcon /></span>
            <span class="addon-menu-item-text">资产库</span>
            <Icon name="chevron-right" size="small" class="addon-menu-item-arrow" />
          </button>
        )
      case "designFiles":
        return (
          <button
            type="button"
            class={`addon-menu-item addon-menu-item--files ${activeSecondary() === 'files' ? 'addon-menu-item--active' : ''}`}
            onClick={() => {
              if (activeSecondary() === 'files') {
                setActiveSecondary(null)
                return
              }
              request(() => setActiveSecondary('files'), true)
            }}
          >
            <span class="addon-menu-item-icon"><DesignFilesIcon /></span>
            <span class="addon-menu-item-text">设计文件</span>
            <Icon name="chevron-right" size="small" class="addon-menu-item-arrow" />
          </button>
        )
      case "urlImport":
        return (
          <button
            type="button"
            class="addon-menu-item"
            onClick={() => {
              setUrlDialogOpen(true)
              closeMenu(true)
            }}
          >
            <span class="addon-menu-item-icon"><LinkUrlIcon /></span>
            <span class="addon-menu-item-text">接收设计资产链接URL</span>
          </button>
        )
      case "addAttachment":
        return (
          <button
            type="button"
            class="addon-menu-item"
            disabled={props.maxAttachments}
            onClick={handleAddAttachment}
          >
            <span class="addon-menu-item-icon"><AttachmentIcon /></span>
            <span class="addon-menu-item-text">添加附件</span>
          </button>
        )
    }
  }

  return (
    <>
      {/* Tooltip 非 portal 实现:fixed 定位不受祖先 overflow 裁剪,位置按按钮实时 rect 计算;
          detached 时随组件 DOM 一起移除,不会残留累积 */}
      <span
        class="relative inline-flex"
        onMouseEnter={(e) => {
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
          setTriggerTip({ left: rect.left + rect.width / 2, top: rect.top - 6 })
        }}
        onMouseLeave={() => setTriggerTip(null)}
      >
        <Button
          ref={triggerRef}
          type="button"
          variant="ghost"
          class="size-8 p-0 addon-menu-trigger"
          onClick={handleTriggerClick}
          disabled={props.disabled}
        >
          <Icon name="plus" class="size-5" />
        </Button>
        <Show when={triggerTip()}>
          <Portal>
            <span
              class="addon-menu-trigger-tip"
              style={{ left: `${triggerTip()!.left}px`, top: `${triggerTip()!.top}px` }}
            >
              添加附件
            </span>
          </Portal>
        </Show>
      </span>

      <Show when={open() && menuPosition()}>
        <Portal>
          <div class="addon-menu-container" ref={menuRef} style={menuStyle()}>
            {/* 菜单项编排:items 数组内可混排内置 key 与插槽 key,按数组顺序渲染;
                缺省为内置全序 + slots 追加在后;items 中无对应插槽定义的 key 跳过 */}
            <For each={(() => {
              const builtin: AddonMenuItemKey[] = ["skills", "productAssets", "assetLibrary", "designFiles", "urlImport", "addAttachment"]
              const slots = props.slots ?? []
              if (!props.items) return [...builtin, ...slots.map(s => s.key)]
              return props.items.filter(key =>
                builtin.includes(key as AddonMenuItemKey) || slots.some(s => s.key === key),
              )
            })()}>
              {(key) => {
                const slot = props.slots?.find(s => s.key === key)
                if (slot) return slot.render({
                  closeMenu: () => closeMenu(true),
                  active: () => activeSecondary() === `slot:${slot.key}`,
                  togglePanel: () => setActiveSecondary(current => current === `slot:${slot.key}` ? null : `slot:${slot.key}`),
                })
                return renderBuiltinItem(key as AddonMenuItemKey)
              }}
            </For>

            {/* Secondary panel for 技能库 (categories + tertiary skills list) */}
            <Show when={activeSecondary() === 'skills'}>
              <div class="addon-menu-secondary" ref={skillsSecondaryRef} style={{ width: '200px' }}>
                <button
                  type="button"
                  class={`addon-menu-item addon-menu-category addon-menu-category--platform ${skillsCategory() === 'platform' ? 'addon-menu-item--active' : ''}`}
                  onClick={() => setSkillsCategory('platform')}
                >
                  <span class="addon-menu-item-icon"><PlatformSkillIcon /></span>
                  <span class="addon-menu-item-text">平台技能</span>
                  <Icon name="chevron-right" size="small" class="addon-menu-item-arrow" />
                </button>
                <button
                  type="button"
                  class={`addon-menu-item addon-menu-category addon-menu-category--custom ${skillsCategory() === 'custom' ? 'addon-menu-item--active' : ''}`}
                  onClick={() => setSkillsCategory('custom')}
                >
                  <span class="addon-menu-item-icon"><CustomSkillIcon /></span>
                  <span class="addon-menu-item-text">自定义技能</span>
                  <Icon name="chevron-right" size="small" class="addon-menu-item-arrow" />
                </button>

                {/* Tertiary panel: platform skills list */}
                <Show when={skillsCategory() === 'platform'}>
                  <div class="addon-menu-tertiary" style={{ width: '257px' }}>
                    <div class="addon-menu-tertiary-content">
                      <Show when={platformSkills().length === 0}>
                        <div class="addon-menu-empty-state">
                          <img src={emptyPng} style={{ width: "80px", height: "80px", "user-select": "none", "-webkit-user-drag": "none" }} alt="" draggable={false} />
                          <span class="addon-menu-empty-state-text">{props.skillsLoading ? "正在加载技能…" : "暂无内容"}</span>
                        </div>
                      </Show>
                      <For each={platformSkills()}>
                        {(skill) => {
                          const sel: MentionSelection = { type: 'skill', name: skill.label, label: skill.label }
                          return (
                            <button
                              type="button"
                              class={`addon-menu-tertiary-item ${isSelected(sel) ? 'addon-menu-tertiary-item--selected' : ''}`}
                              onClick={() => handleSkillClick(skill)}
                            >
                              <Show when={isSelected(sel)}>
                                <Icon name="check" size="small" style="color: #0A59F7" />
                              </Show>
                              <span class="addon-menu-tertiary-item-text">{skill.label}</span>
                            </button>
                          )
                        }}
                      </For>
                    </div>
                  </div>
                </Show>

                {/* Tertiary panel: custom skills list */}
                <Show when={skillsCategory() === 'custom'}>
                  <div class="addon-menu-tertiary" style={{ width: '257px' }}>
                    <div class="addon-menu-tertiary-content">
                      <Show when={customSkills().length === 0}>
                        <div class="addon-menu-empty-state">
                          <img src={emptyPng} style={{ width: "80px", height: "80px", "user-select": "none", "-webkit-user-drag": "none" }} alt="" draggable={false} />
                          <span class="addon-menu-empty-state-text">{props.skillsLoading ? "正在加载技能…" : "暂无内容"}</span>
                        </div>
                      </Show>
                      <For each={customSkills()}>
                        {(skill) => {
                          const sel: MentionSelection = { type: 'skill', name: skill.label, label: skill.label }
                          return (
                            <button
                              type="button"
                              class={`addon-menu-tertiary-item ${isSelected(sel) ? 'addon-menu-tertiary-item--selected' : ''}`}
                              onClick={() => handleSkillClick(skill)}
                            >
                              <Show when={isSelected(sel)}>
                                <Icon name="check" size="small" style="color: #0A59F7" />
                              </Show>
                              <span class="addon-menu-tertiary-item-text">{skill.label}</span>
                            </button>
                          )
                        }}
                      </For>
                    </div>
                  </div>
                </Show>
              </div>
            </Show>

            {/* Secondary panel for 设计文件 — shows 设计资产 category, with tertiary files list */}
            <Show when={activeSecondary() === 'files'}>
              <div class="addon-menu-secondary" ref={filesSecondaryRef} style={{ width: '200px' }}>
                <button
                  type="button"
                  class="addon-menu-item addon-menu-item--active"
                >
                  <span class="addon-menu-item-icon"><DesignAssetIcon /></span>
                  <span class="addon-menu-item-text">设计资产</span>
                  <Icon name="chevron-right" size="small" class="addon-menu-item-arrow" />
                </button>

                {/* Tertiary panel: files list */}
                <div class="addon-menu-tertiary" style={{ width: '400px', padding: '12px 8px' }}>
                  <div class="addon-menu-files-header">{workspaceKind() === "code" ? "项目文件" : "当前会话"}</div>
                  <Show when={props.artifactFiles?.truncated}>
                    <div class="addon-menu-files-truncated">文件过多，仅显示部分结果，可能不完整</div>
                  </Show>
                  <div class="addon-menu-tertiary-content" style={{ 'max-height': '364px' }}>
                    <Show when={!props.artifactFiles || (props.artifactFiles.generated.length === 0 && props.artifactFiles.uploaded.length === 0)}>
                      <div class="addon-menu-empty-state">
                        <img src={emptyPng} style={{ width: "80px", height: "80px", "user-select": "none", "-webkit-user-drag": "none" }} alt="" draggable={false} />
                        <span class="addon-menu-empty-state-text">{props.filesLoading ? "正在加载文件…" : "暂无内容"}</span>
                      </div>
                    </Show>
                    <Show when={props.artifactFiles && props.artifactFiles.generated.length > 0}>
                      <Show when={workspaceKind() !== "code"}>
                        <div class="addon-menu-section-title">生成文件</div>
                      </Show>
                      <For each={props.artifactFiles?.generated ?? []}>
                        {(file) => {
                          const sel: MentionSelection = { type: 'file', filename: file.name, path: file.path }
                          const FileIcon = getFileIcon(file.kind, file.name)
                          return (
                            <button
                              type="button"
                              class={`addon-menu-tertiary-item ${isFileSelectedLocal(sel) ? 'addon-menu-tertiary-item--selected' : ''}`}
                              onClick={() => handleFileClick(file)}
                              onMouseEnter={(e) => handleDesignFileMouseEnter(e, file)}
                              onMouseLeave={handleDesignFileMouseLeave}
                            >
                              <div class={`mention-checkbox ${isFileSelectedLocal(sel) ? 'mention-checkbox--checked' : ''}`}>
                                <Show when={isFileSelectedLocal(sel)}>
                                  <Icon name="check" size="small" style="color: white" />
                                </Show>
                              </div>
                              <FileIcon size={20} />
                              <span class="addon-menu-tertiary-item-text" title={file.name}>{file.name}</span>
                              <span class="addon-menu-item-path" title={file.path}>{file.path}</span>
                            </button>
                          )
                        }}
                      </For>
                    </Show>
                    <Show when={props.artifactFiles && props.artifactFiles.uploaded.length > 0}>
                      <div class="addon-menu-section-title">上传文件</div>
                      <For each={props.artifactFiles?.uploaded ?? []}>
                        {(file) => {
                          const sel: MentionSelection = { type: 'file', filename: file.name, path: file.path }
                          const FileIcon = getFileIcon(file.kind, file.name)
                          return (
                            <button
                              type="button"
                              class={`addon-menu-tertiary-item ${isFileSelectedLocal(sel) ? 'addon-menu-tertiary-item--selected' : ''}`}
                              onClick={() => handleFileClick(file)}
                              onMouseEnter={(e) => handleDesignFileMouseEnter(e, file)}
                              onMouseLeave={handleDesignFileMouseLeave}
                            >
                              <div class={`mention-checkbox ${isFileSelectedLocal(sel) ? 'mention-checkbox--checked' : ''}`}>
                                <Show when={isFileSelectedLocal(sel)}>
                                  <Icon name="check" size="small" style="color: white" />
                                </Show>
                              </div>
                              <FileIcon size={20} />
                              <span class="addon-menu-tertiary-item-text" title={file.name}>{file.name}</span>
                              <span class="addon-menu-item-path" title={file.path}>{file.path}</span>
                            </button>
                          )
                        }}
                      </For>
                    </Show>
                  </div>
                  {/* 取消/确认按钮 */}
                  <div class="addon-menu-design-footer">
                    <button type="button" class="asset-dialog-btn" onClick={() => { cancelDesignFileSelections(); closeMenuSilent() }}>取消</button>
                    <button type="button" class="asset-dialog-btn asset-dialog-btn-primary" onClick={closeMenuSilent}>确认</button>
                  </div>
                </div>
                {/* 设计文件 hover 预览弹窗 — 图片用 img,html 用 iframe(居中) */}
                <Show when={designFilePreview()}>
                  <div
                    class="addon-menu-asset-preview"
                    style={{
                      left: `${designPreviewLeft()}px`,
                      bottom: designPreviewBottom() !== null ? `${designPreviewBottom()}px` : undefined,
                      top: designPreviewTop() !== null ? `${designPreviewTop()}px` : undefined,
                    }}
                    onMouseEnter={() => {
                      if (designPreviewTimer) { clearTimeout(designPreviewTimer); designPreviewTimer = undefined }
                    }}
                    onMouseLeave={() => {
                      setDesignFilePreview(null)
                      setDesignPreviewBottom(null)
                      setDesignPreviewTop(null)
                    }}
                  >
                    <div class="addon-menu-asset-preview-name">{designFilePreview()!.name}</div>
                    <div class="addon-menu-asset-preview-size">文件大小: {formatFileSize(designFilePreview()!.size)}</div>
                    <div class="addon-menu-asset-preview-stage">
                      <Show when={designPreviewKind(designFilePreview()!) === "image"}>
                        <img
                          src={`${pathToLocalUrl(designFilePreview()!.path)}?v=${designFilePreview()!.mtime}`}
                          alt=""
                          class="addon-menu-asset-preview-img"
                          draggable={false}
                        />
                      </Show>
                      <Show when={designPreviewKind(designFilePreview()!) === "html"}>
                        <div class="addon-menu-asset-preview-html">
                          <iframe
                            src={`${pathToLocalUrl(designFilePreview()!.path)}?v=${designFilePreview()!.mtime}`}
                            sandbox="allow-scripts"
                          />
                        </div>
                      </Show>
                      <Show when={designPreviewKind(designFilePreview()!) === "unsupported"}>
                        <div class="addon-menu-asset-preview-unsupported">
                          <img src={emptyPng} style={{ width: "80px", height: "80px", "user-select": "none", "-webkit-user-drag": "none" }} alt="" draggable={false} />
                          <span class="addon-menu-asset-preview-unsupported-text">当前文件格式暂不支持预览</span>
                        </div>
                      </Show>
                    </div>
                  </div>
                </Show>
              </div>
            </Show>
          </div>
        </Portal>
      </Show>

      {/* URL Dialog */}
      <Show when={urlDialogOpen()}>
        <Portal>
          <div class="addon-menu-url-overlay" onClick={closeUrlDialog}>
            <div class="addon-menu-url-dialog" onClick={(e) => e.stopPropagation()}>
              <div class="addon-menu-url-header">
                <h3 class="addon-menu-url-title">接收设计资产链接URL</h3>
                <button type="button" class="addon-menu-url-close" onClick={closeUrlDialog} aria-label="关闭">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <path d="M12 4L4 12M4 4L12 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </button>
              </div>
              <input
                type="text"
                class="addon-menu-url-input"
                placeholder="粘贴设计资产链接URL在此处"
                value={urlValue()}
                onInput={(e) => setUrlValue(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") closeUrlDialog()
                  if (e.key === "Enter") void handleUrlConfirm()
                }}
              />
              <Show when={urlError()}>
                <div class="addon-menu-url-error">{urlError()}</div>
              </Show>
              <div class="addon-menu-url-footer">
                <button type="button" class="addon-menu-url-cancel" onClick={closeUrlDialog}>取消</button>
                <button type="button" class="addon-menu-url-confirm" onClick={() => void handleUrlConfirm()}>确认</button>
              </div>
            </div>
          </div>
        </Portal>
      </Show>

      {/* URL Dialog B — loading + progress + step text */}
      <Show when={urlDialogBOpen()}>
        <Portal>
          <div class="addon-menu-url-overlay">
            <div class="addon-menu-url-dialog addon-menu-url-dialog--b" onClick={(e) => e.stopPropagation()}>
              <div class="addon-menu-url-header">
                <h3 class="addon-menu-url-title">接收设计资产链接URL</h3>
                <button type="button" class="addon-menu-url-close" onClick={closeUrlDialogB} aria-label="关闭">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <path d="M12 4L4 12M4 4L12 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </button>
              </div>
              <div class="addon-menu-url-loading">
                <div class="addon-menu-spinner">
                  <For each={Array.from({ length: 8 }, (_, i) => i)}>
                    {() => (
                      <span class="addon-menu-spinner-dot" />
                    )}
                  </For>
                  <span class="addon-menu-spinner-arc" />
                </div>
                <div class="addon-menu-progress-bar">
                  <div class="addon-menu-progress-fill" style={{ width: `${urlProgress()}%` }} />
                </div>
                <div class="addon-menu-step-text">{urlStepText()}</div>
              </div>
            </div>
          </div>
        </Portal>
      </Show>

      {/* 产品资源库下载弹窗 — 标题"从产品资源库接收", 无进度条, 说明"资源下载中" */}
      <Show when={assetDownloadOpen()}>
        <Portal>
          <div class="addon-menu-url-overlay">
            <div class="addon-menu-url-dialog addon-menu-url-dialog--b" onClick={(e) => e.stopPropagation()}>
              <div class="addon-menu-url-header">
                <h3 class="addon-menu-url-title">从产品资产库接收</h3>
                <button type="button" class="addon-menu-url-close" onClick={closeAssetDownload} aria-label="关闭">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <path d="M12 4L4 12M4 4L12 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </button>
              </div>
              <div class="addon-menu-url-loading">
                <div class="addon-menu-spinner">
                  <For each={Array.from({ length: 8 }, (_, i) => i)}>
                    {() => <span class="addon-menu-spinner-dot" />}
                  </For>
                  <span class="addon-menu-spinner-arc" />
                </div>
                <div class="addon-menu-step-text">资源下载中</div>
              </div>
            </div>
          </div>
        </Portal>
      </Show>

      {/* 产品资产库弹窗(左树 + 右文件网格,spec 改版) */}
      <AssetDialog
        trackerModule={trackerModule()}
        open={assetDialogOpen()}
        productId={props.productId}
        selections={props.selections as MentionSelection[]}
        onSelect={(sel) => (props.onAssetSelect ?? props.onSelect)(sel as MentionSelection)}
        onDeselect={(sel) => (props.onAssetDeselect ?? props.onDeselect)(sel as MentionSelection)}
        onConfirm={handleAssetDialogConfirm}
        onCancel={handleAssetDialogCancel}
      />

      <LibraryDialog
        trackerModule={trackerModule()}
        strictMessages={props.strictAssetLibraryMessages}
        open={libraryDialogOpen()}
        productId={props.productId}
        selections={props.selections as MentionSelection[]}
        onSelect={(sel) => (props.onAssetSelect ?? props.onSelect)(sel as MentionSelection)}
        onDeselect={(sel) => (props.onAssetDeselect ?? props.onDeselect)(sel as MentionSelection)}
        onConfirm={handleAssetDialogConfirm}
        onCancel={handleAssetDialogCancel}
      />

      {gate}
    </>
  )
}
