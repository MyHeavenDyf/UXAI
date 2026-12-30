import { createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { tracker } from "@/utils/tracker"
import { FloatingNotice, type FloatingNoticeType } from "@/components/floating-notice"
import arrowClockwiseIcon from "./arrow_clockwise.svg"
import redoIcon from "./redo.svg"
import undoIcon from "./undo.svg"
import {
  buildStudioLayerSeparationComposite,
  StudioLayerSeparationComposite,
} from "./studio-layer-separation-composite"
import { getStudioLayerPosition, setStudioLayerPosition, type StudioLayerPosition } from "./studio-layer-position"
import { isStudioLayerHidden, setStudioLayerHidden } from "./studio-layer-visibility"
import { createElementId, DOODLE_DEFAULTS, DOODLE_ZOOM, IMAGE_CONTAINER } from "./studio-doodle-edit-model"
import { resolveStudioMediaUrl } from "./studio-media"
import {
  createStudioLayerSeparationLayersZip,
  renderStudioLayerSeparationComposite,
  resolveStudioLayerSeparationLayerFiles,
  studioLayerSeparationDownloadLabel,
  type StudioLayerSeparationExportText,
} from "./studio-layer-separation-export"
import { saveStudioMediaDownload } from "./studio-shared"
import type { StudioAsset, StudioGenerationResult } from "./types"

type LayerEditText = StudioLayerSeparationExportText & {
  id: string
  fontWeight: number
  italic: boolean
  underline: boolean
  align: "left" | "center" | "right"
  lineHeight: number
  opacity: number
}

type LayerPositionMap = Record<string, StudioLayerPosition>

function cloneLayerPositions(positions: LayerPositionMap): LayerPositionMap {
  return Object.fromEntries(
    Object.entries(positions).map(([zIndex, position]) => [
      zIndex,
      { left: position.left, top: position.top, width: position.width, height: position.height },
    ]),
  )
}

function layerPositionsEqual(left: LayerPositionMap, right: LayerPositionMap) {
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => {
    const a = left[key]
    const b = right[key]
    return (
      !!a &&
      !!b &&
      a.left === b.left &&
      a.top === b.top &&
      (a.width ?? -1) === (b.width ?? -1) &&
      (a.height ?? -1) === (b.height ?? -1)
    )
  })
}

// 图层的一次撤销记录：各个图层的位置和大小，以及是否被删除（隐藏）
type LayerSnapshot = { positions: LayerPositionMap; hidden: Record<string, boolean> }

function layerHiddenEqual(left: Record<string, boolean>, right: Record<string, boolean>) {
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => Boolean(left[key]) === Boolean(right[key]))
}

function layerSnapshotsEqual(left: LayerSnapshot, right: LayerSnapshot) {
  return layerPositionsEqual(left.positions, right.positions) && layerHiddenEqual(left.hidden, right.hidden)
}

const TEXT_COLORS: readonly string[] = ["#ff1919", "#ffaf19", "#73ff19", "#197fff", "#191919", "#7f7f7f", "#ffffff"]
const TEXT_FONT_SIZES = [12, 16, 20, 24, 32, 40, 48, 64, 80, 96] as const
const TEXT_LINE_HEIGHTS = [1, 1.25, 1.5, 1.75, 2] as const
const TEXT_FONT_SIZE_MIN_PX = 8
const TEXT_FONT_SIZE_MAX_PX = 240
// 先隐藏图层编辑弹框的文字编辑功能，后续恢复时改为 true
const LAYER_EDIT_TEXT_ENABLED: boolean = false
// 文字字号按底图高度百分比保存：默认字号与涂鸦编辑画布里的 24px / 500px 保持相同比例
const DEFAULT_TEXT_FONT_SIZE = (DOODLE_DEFAULTS.textFontSize / IMAGE_CONTAINER.height) * 100
const DEFAULT_TEXT_LINE_HEIGHT = DOODLE_DEFAULTS.textLineHeight

function roundPercent(value: number) {
  return Number(value.toFixed(4))
}

function fontSizePercentFromPx(value: number) {
  return roundPercent((value / IMAGE_CONTAINER.height) * 100)
}

function fontSizePx(fontSize: number) {
  return Math.max(1, Math.round((fontSize / 100) * IMAGE_CONTAINER.height))
}

function normalizeHexColor(color: string) {
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : "#000000"
}

function compositeDownloadLabel(result: StudioGenerationResult) {
  const raw = result.detailTitle?.trim() || result.prompt?.trim() || "合成图"
  const base =
    raw
      .split(/[\r\n]/)[0]
      ?.replace(/[\\/:*?"<>|]/g, "_")
      .trim()
      .slice(0, 60) || "合成图"
  return studioLayerSeparationDownloadLabel(base)
}

// 图层编辑弹出框：复用涂鸦编辑的弹框外壳与样式，画布区域展示图层分离拼装，图层可直接拖动
export function StudioLayerEditDialog(props: {
  image?: StudioAsset
  result?: StudioGenerationResult
  sdkUrl?: string
  directory?: string
  onClose: () => void
  busy?: boolean
  footer?: JSX.Element
}): JSX.Element {
  let closeRef!: HTMLButtonElement
  let downloadRef!: HTMLDivElement
  let textToolbarRef: HTMLDivElement | undefined
  let textAreaRef: HTMLTextAreaElement | undefined
  let suppressTextClick = false
  let editingSnapshot: LayerEditText[] | undefined
  let historyPast: LayerEditText[][] = []
  let historyFuture: LayerEditText[][] = []
  let layerDragSnapshot: LayerSnapshot | undefined
  let layerHistoryPast: LayerSnapshot[] = []
  let layerHistoryFuture: LayerSnapshot[] = []
  const [zoom, setZoom] = createSignal<number>(DOODLE_ZOOM.default)
  // 弹框内拖动先记在草稿位置里，关闭弹框时再一次性提交到全局图层位置
  const [draftPositions, setDraftPositions] = createStore<Record<string, StudioLayerPosition>>({})
  const [editor, setEditor] = createStore({
    // 未选中文字时，样式工具栏编辑的是下一次创建文字的默认样式
    color: DOODLE_DEFAULTS.color as string,
    fontSize: DEFAULT_TEXT_FONT_SIZE,
    fontWeight: 400,
    italic: false,
    underline: false,
    align: "left" as "left" | "center" | "right",
    lineHeight: DEFAULT_TEXT_LINE_HEIGHT as number,
    opacity: 1,
    downloadMenu: false,
    downloadKind: "composite" as "layers" | "composite",
    notice: null as { type: FloatingNoticeType; message: string } | null,
    editingTextId: null as string | null,
    selectedTextId: null as string | null,
    // 当前选中的非文本画布元素（图层）zIndex；选中后文字编辑设置项置灰禁用
    selectedLayerZIndex: null as number | null,
    styleMenu: null as "color" | "lineHeight" | null,
    canUndo: false,
    canRedo: false,
    layerCanUndo: false,
    layerCanRedo: false,
    texts: [] as LayerEditText[],
    downloading: false,
  })
  const activeTextId = () => editor.editingTextId ?? editor.selectedTextId
  const activeText = createMemo(() => {
    const id = activeTextId()
    return id ? editor.texts.find((text) => text.id === id) : undefined
  })
  const textStyle = createMemo<LayerEditText>(() =>
    activeText() ?? {
      id: "",
      text: "",
      color: editor.color,
      left: 0,
      top: 0,
      fontSize: editor.fontSize,
      fontWeight: editor.fontWeight,
      italic: editor.italic,
      underline: editor.underline,
      align: editor.align,
      lineHeight: editor.lineHeight,
      opacity: editor.opacity,
    },
  )
  const textToolbarStyle = createMemo(() => textStyle())
  // 选中画布里的非文本元素（图层）时，文字编辑设置项置灰且不可编辑
  const textEditingDisabled = () => editor.selectedLayerZIndex !== null
  // 图层最初生成成功时的位置（来自结果里的图层坐标），作为重置的目标位置
  const originalLayerPositions = createMemo<LayerPositionMap>(() => {
    const result = props.result
    if (!result) return {}
    const model = buildStudioLayerSeparationComposite({
      result,
      sdkUrl: props.sdkUrl,
      directory: props.directory,
    })
    return Object.fromEntries(
      model.layers.map((layer) => [String(layer.zIndex), { left: layer.left, top: layer.top }]),
    )
  })
  function currentLayerPositions(): LayerPositionMap {
    const result = props.result
    if (!result) return {}
    const original = originalLayerPositions()
    const positions: LayerPositionMap = {}
    for (const [zIndex, fallback] of Object.entries(original)) {
      const position = draftPositions[zIndex] ?? getStudioLayerPosition(result.id, Number(zIndex)) ?? fallback
      positions[zIndex] = { left: position.left, top: position.top, width: position.width, height: position.height }
    }
    return positions
  }
  const canResetLayerPositions = createMemo(
    () => !layerSnapshotsEqual({ positions: originalLayerPositions(), hidden: {} }, currentLayerSnapshot()),
  )

  // 各个图层当前是否已被删除（隐藏）
  function currentLayerHidden(): Record<string, boolean> {
    const result = props.result
    if (!result) return {}
    const hidden: Record<string, boolean> = {}
    for (const zIndex of Object.keys(originalLayerPositions())) {
      if (isStudioLayerHidden(result.id, Number(zIndex))) hidden[zIndex] = true
    }
    return hidden
  }

  function currentLayerSnapshot(): LayerSnapshot {
    return { positions: currentLayerPositions(), hidden: currentLayerHidden() }
  }

  function syncLayerHistoryState() {
    setEditor({ layerCanUndo: layerHistoryPast.length > 0, layerCanRedo: layerHistoryFuture.length > 0 })
  }

  function pushLayerHistory(snapshot: LayerSnapshot) {
    layerHistoryPast = [...layerHistoryPast.slice(-49), snapshot]
    layerHistoryFuture = []
    syncLayerHistoryState()
  }

  function applyLayerPositions(positions: LayerPositionMap) {
    const next: LayerPositionMap = {}
    for (const [zIndex, position] of Object.entries(positions)) {
      next[zIndex] = { left: position.left, top: position.top, width: position.width, height: position.height }
    }
    setDraftPositions(reconcile(next))
  }

  function applyLayerSnapshot(snapshot: LayerSnapshot) {
    const result = props.result
    if (!result) return
    applyLayerPositions(snapshot.positions)
    // 每个图层的隐藏状态都按记录恢复：记录里没有的图层恢复为显示
    for (const zIndex of Object.keys(snapshot.positions)) {
      setStudioLayerHidden(result.id, Number(zIndex), Boolean(snapshot.hidden[zIndex]))
    }
  }

  function startLayerDrag() {
    layerDragSnapshot = currentLayerSnapshot()
  }

  function endLayerDrag() {
    const snapshot = layerDragSnapshot
    layerDragSnapshot = undefined
    if (!snapshot) return
    // 拖动和缩放只改变位置和大小
    if (layerPositionsEqual(snapshot.positions, currentLayerPositions())) return
    pushLayerHistory(snapshot)
  }

  function undoLayerPositions() {
    const previous = layerHistoryPast[layerHistoryPast.length - 1]
    if (!previous) return
    layerHistoryPast = layerHistoryPast.slice(0, -1)
    layerHistoryFuture = [currentLayerSnapshot(), ...layerHistoryFuture]
    applyLayerSnapshot(previous)
    syncLayerHistoryState()
  }

  function redoLayerPositions() {
    const next = layerHistoryFuture[0]
    if (!next) return
    layerHistoryFuture = layerHistoryFuture.slice(1)
    layerHistoryPast = [...layerHistoryPast.slice(-49), currentLayerSnapshot()]
    applyLayerSnapshot(next)
    syncLayerHistoryState()
  }

  function resetLayerPositions() {
    const original: LayerSnapshot = { positions: cloneLayerPositions(originalLayerPositions()), hidden: {} }
    const current = currentLayerSnapshot()
    if (layerSnapshotsEqual(original, current)) return
    pushLayerHistory(current)
    applyLayerSnapshot(original)
  }

  // 删除选中的图层（与涂鸦编辑里删除上传的图片相同）：图层被隐藏，不再出现在合成图里，可以用撤销恢复
  function deleteSelectedLayer() {
    const result = props.result
    const zIndex = editor.selectedLayerZIndex
    if (!result || zIndex === null || isStudioLayerHidden(result.id, zIndex)) return
    pushLayerHistory(currentLayerSnapshot())
    setStudioLayerHidden(result.id, zIndex, true)
    setEditor("selectedLayerZIndex", null)
  }

  function cloneTexts(texts: readonly LayerEditText[] = editor.texts) {
    return texts.map((text) => ({ ...text }))
  }

  function textsEqual(left: readonly LayerEditText[], right: readonly LayerEditText[]) {
    return JSON.stringify(left) === JSON.stringify(right)
  }

  function syncHistoryState() {
    setEditor({ canUndo: historyPast.length > 0, canRedo: historyFuture.length > 0 })
  }

  function pushHistory(snapshot: LayerEditText[]) {
    historyPast = [...historyPast.slice(-49), snapshot]
    historyFuture = []
    syncHistoryState()
  }

  // 写入新的文字列表；传入 snapshot 时按该快照记录一次撤销历史，内容未变化则不记录
  function applyTexts(next: LayerEditText[], snapshot: LayerEditText[] = cloneTexts()) {
    if (!textsEqual(snapshot, next)) pushHistory(snapshot)
    setEditor("texts", next)
  }

  function updateText(id: string, patch: Partial<LayerEditText>, options?: { history?: boolean }) {
    const index = editor.texts.findIndex((text) => text.id === id)
    const previous = editor.texts[index]
    if (!previous) return
    const next = { ...previous, ...patch }
    if (textsEqual([previous], [next])) return
    if (options?.history !== false) pushHistory(cloneTexts())
    setEditor("texts", index, next)
    // 样式修改已单独记入历史后，正在进行的文字编辑以当前状态作为后续改动基线
    if (options?.history !== false && editor.editingTextId === id) {
      editingSnapshot = editor.texts.map((text) => (text.id === id ? { ...next } : { ...text }))
    }
  }

  type TextStylePatch = Partial<
    Pick<LayerEditText, "color" | "fontSize" | "fontWeight" | "italic" | "underline" | "align" | "lineHeight" | "opacity">
  >

  function patchActiveText(patch: TextStylePatch) {
    if (textEditingDisabled()) return
    const id = activeTextId()
    if (id) {
      updateText(id, patch)
      return
    }
    setEditor(patch)
  }

  function commitEditing(value?: string, id: string | null = editor.editingTextId) {
    if (!id || editor.editingTextId !== id) return
    const element = editor.texts.find((text) => text.id === id)
    const nextValue = value ?? textAreaRef?.value ?? element?.text ?? ""
    const snapshot = editingSnapshot
    editingSnapshot = undefined
    setEditor({ editingTextId: null, styleMenu: null })
    const index = editor.texts.findIndex((text) => text.id === id)
    if (index < 0) return
    if (!nextValue.trim()) {
      applyTexts(editor.texts.filter((text) => text.id !== id), snapshot ?? cloneTexts())
      if (editor.selectedTextId === id) setEditor("selectedTextId", null)
      return
    }
    const nextTexts = editor.texts.map((text) => (text.id === id ? { ...text, text: nextValue } : text))
    applyTexts(nextTexts, snapshot ?? cloneTexts())
  }

  function removeText(id: string) {
    if (!editor.texts.some((text) => text.id === id)) return
    const snapshot = cloneTexts()
    if (editor.editingTextId === id) {
      editingSnapshot = undefined
      setEditor({ editingTextId: null, styleMenu: null })
    }
    applyTexts(editor.texts.filter((text) => text.id !== id), snapshot)
    if (editor.selectedTextId === id) setEditor("selectedTextId", null)
  }

  function resetTexts() {
    if (textEditingDisabled() || editor.texts.length === 0) return
    editingSnapshot = undefined
    applyTexts([], cloneTexts())
    setEditor({ editingTextId: null, selectedTextId: null, styleMenu: null })
  }

  function undoTexts() {
    if (textEditingDisabled()) return
    if (editor.editingTextId) commitEditing(textAreaRef?.value ?? "")
    const previous = historyPast[historyPast.length - 1]
    if (!previous) return
    historyPast = historyPast.slice(0, -1)
    historyFuture = [cloneTexts(), ...historyFuture].slice(0, 50)
    const restored = cloneTexts(previous)
    const selected = editor.selectedTextId && restored.some((text) => text.id === editor.selectedTextId)
      ? editor.selectedTextId
      : null
    setEditor({ texts: restored, selectedTextId: selected, editingTextId: null, styleMenu: null })
    syncHistoryState()
  }

  function redoTexts() {
    if (textEditingDisabled()) return
    if (editor.editingTextId) commitEditing(textAreaRef?.value ?? "")
    const next = historyFuture[0]
    if (!next) return
    historyFuture = historyFuture.slice(1)
    historyPast = [...historyPast.slice(-49), cloneTexts()]
    const restored = cloneTexts(next)
    const selected = editor.selectedTextId && restored.some((text) => text.id === editor.selectedTextId)
      ? editor.selectedTextId
      : null
    setEditor({ texts: restored, selectedTextId: selected, editingTextId: null, styleMenu: null })
    syncHistoryState()
  }

  function applyTextColor(color: string) {
    if (textEditingDisabled()) return
    setEditor("color", color)
    const id = activeTextId()
    if (!id) return
    updateText(id, { color })
  }

  function createTextAt(rect: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number) {
    if (editor.editingTextId) commitEditing(textAreaRef?.value ?? "")
    const left = rect.width > 0 ? ((clientX - rect.left) / rect.width) * 100 : 50
    const top = rect.height > 0 ? ((clientY - rect.top) / rect.height) * 100 : 50
    const maxTop = Math.max(0, 100 - DEFAULT_TEXT_FONT_SIZE * DEFAULT_TEXT_LINE_HEIGHT)
    const element: LayerEditText = {
      id: createElementId(),
      text: "",
      color: editor.color,
      left: roundPercent(Math.min(98, Math.max(0, left))),
      top: roundPercent(Math.min(maxTop, Math.max(0, top))),
      fontSize: editor.fontSize,
      fontWeight: editor.fontWeight,
      italic: editor.italic,
      underline: editor.underline,
      align: editor.align,
      lineHeight: editor.lineHeight,
      opacity: editor.opacity,
    }
    editingSnapshot = cloneTexts()
    setEditor({
      texts: [...editor.texts, element],
      editingTextId: element.id,
      selectedTextId: element.id,
      selectedLayerZIndex: null,
      styleMenu: null,
    })
  }

  function startTextDrag(event: PointerEvent, id: string) {
    if (event.button !== 0) return
    event.stopPropagation()
    if (editor.editingTextId) commitEditing(textAreaRef?.value ?? "")
    setEditor({ selectedTextId: id, selectedLayerZIndex: null, styleMenu: null })
    const element = editor.texts.find((text) => text.id === id)
    const composite = (event.currentTarget as HTMLElement).closest(".studio-layer-separation-composite")
    const rect = composite?.getBoundingClientRect()
    if (!element || !rect || !(rect.width > 0) || !(rect.height > 0)) return
    const target = event.currentTarget as HTMLElement
    const targetRect = target.getBoundingClientRect()
    const widthPercent = targetRect.width > 0 ? (targetRect.width / rect.width) * 100 : 0
    const heightPercent = targetRect.height > 0 ? (targetRect.height / rect.height) * 100 : 0
    const pointerId = event.pointerId
    const startX = event.clientX
    const startY = event.clientY
    const origin = { left: element.left, top: element.top }
    const snapshot = cloneTexts()
    let moved = false
    suppressTextClick = false
    target.setPointerCapture?.(pointerId)
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      const dx = ((moveEvent.clientX - startX) / rect.width) * 100
      const dy = ((moveEvent.clientY - startY) / rect.height) * 100
      if (!moved && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 3) return
      if (!moved) pushHistory(snapshot)
      moved = true
      updateText(
        id,
        {
          left: roundPercent(Math.min(100 - widthPercent, Math.max(0, origin.left + dx))),
          top: roundPercent(Math.min(100 - heightPercent, Math.max(0, origin.top + dy))),
        },
        { history: false },
      )
    }
    const end = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return
      if (moved) suppressTextClick = true
      target.removeEventListener("pointermove", move)
      target.removeEventListener("pointerup", end)
      target.removeEventListener("pointercancel", end)
      target.removeEventListener("lostpointercapture", end)
    }
    target.addEventListener("pointermove", move)
    target.addEventListener("pointerup", end)
    target.addEventListener("pointercancel", end)
    target.addEventListener("lostpointercapture", end)
  }

  function editText(event: MouseEvent, id: string) {
    event.stopPropagation()
    if (!editor.texts.some((text) => text.id === id)) return
    if (editor.editingTextId === id) return
    if (editor.editingTextId) commitEditing(textAreaRef?.value ?? "")
    editingSnapshot = cloneTexts()
    setEditor({ editingTextId: id, selectedTextId: id, selectedLayerZIndex: null, styleMenu: null })
  }

  function applyTextFontSize(value: number) {
    if (!Number.isFinite(value)) return
    const clamped = Math.min(TEXT_FONT_SIZE_MAX_PX, Math.max(TEXT_FONT_SIZE_MIN_PX, value))
    patchActiveText({ fontSize: fontSizePercentFromPx(Math.round(clamped)) })
  }

  let noticeTimer: ReturnType<typeof setTimeout> | undefined

  function showDownloadNotice(type: FloatingNoticeType, message: string) {
    clearTimeout(noticeTimer)
    setEditor("notice", { type, message })
    noticeTimer = setTimeout(() => setEditor("notice", null), 3000)
  }

  onCleanup(() => clearTimeout(noticeTimer))

  function commitDraftPositions() {
    const result = props.result
    if (!result) return
    for (const [zIndex, position] of Object.entries(draftPositions)) {
      setStudioLayerPosition(result.id, Number(zIndex), {
        left: position.left,
        top: position.top,
        width: position.width,
        height: position.height,
      })
    }
  }

  function closeDialog() {
    if (editor.editingTextId) commitEditing(textAreaRef?.value ?? "")
    commitDraftPositions()
    props.onClose()
  }

  async function saveDownload(input: { source: string; label: string; blob: Blob }) {
    const saved = await saveStudioMediaDownload(input)
    if (saved.saved) showDownloadNotice("success", "下载成功")
    else if (saved.fallback) showDownloadNotice("error", "部分文件无法保存，已转交浏览器下载，请注意浏览器下载列表")
    else if (!saved.cancelled) showDownloadNotice("error", "下载失败，请重试")
    return saved
  }

  async function downloadComposite() {
    const result = props.result
    if (!result || editor.downloading) return
    setEditor({ downloadMenu: false, downloading: true })
    if (editor.editingTextId) commitEditing(textAreaRef?.value ?? "")
    try {
      const texts = editor.texts
        .filter((text) => text.text.trim())
        .map(({ id: _id, ...text }) => text)
      const blob = await renderStudioLayerSeparationComposite({
        result,
        sdkUrl: props.sdkUrl,
        directory: props.directory,
        getLayerPosition: (zIndex) => draftPositions[String(zIndex)] ?? getStudioLayerPosition(result.id, zIndex),
        texts,
      })
      if (!blob) throw new Error("layer separation composite export unavailable")
      const source =
        resolveStudioLayerSeparationLayerFiles({ result, sdkUrl: props.sdkUrl, directory: props.directory })[0]?.source ??
        result.images?.[0]?.url ??
        ""
      tracker.interaction({
        module: "studio",
        name: "layer-edit-download-composite",
        extend: JSON.stringify({ resultID: result.id }),
      })
      await saveDownload({ source, label: compositeDownloadLabel(result), blob })
    } catch (error) {
      console.error("[studio] layer edit composite download failed", error)
      showDownloadNotice("error", "下载失败，请重试")
    } finally {
      setEditor("downloading", false)
    }
  }

  async function downloadAllLayers() {
    const result = props.result
    if (!result || editor.downloading) return
    setEditor({ downloadMenu: false, downloading: true })
    try {
      const archive = await createStudioLayerSeparationLayersZip({
        result,
        sdkUrl: props.sdkUrl,
        directory: props.directory,
      })
      if (!archive) throw new Error("layer separation layer archive is empty")
      const source =
        resolveStudioLayerSeparationLayerFiles({ result, sdkUrl: props.sdkUrl, directory: props.directory })[0]?.source ??
        result.images?.[0]?.url ??
        ""
      tracker.interaction({
        module: "studio",
        name: "layer-edit-download-layers",
        extend: JSON.stringify({ resultID: result.id, count: archive.count, failed: archive.failed.length }),
      })
      const saved = await saveDownload({ source, label: archive.filename, blob: archive.blob })
      if (archive.failed.length > 0) {
        showDownloadNotice(
          saved.saved ? "warning" : "error",
          `${archive.failed.length} 个图层导出失败，压缩包可能不完整（已导出 ${archive.count} 个）`,
        )
      }
    } catch (error) {
      console.error("[studio] layer edit layer archive download failed", error)
      showDownloadNotice("error", "下载失败，请重试")
    } finally {
      setEditor("downloading", false)
    }
  }

  onMount(() => {
    closeRef.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.key === "Escape" && event.target === textAreaRef) return
      if (event.key === "Escape") {
        event.preventDefault()
        if (editor.styleMenu || editor.downloadMenu) {
          setEditor({ styleMenu: null, downloadMenu: false })
          return
        }
        closeDialog()
        return
      }
      const target = event.target
      const editable =
        target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      const shortcut = (event.metaKey || event.ctrlKey) && !editable && !editor.editingTextId
      const textHistoryActive =
        LAYER_EDIT_TEXT_ENABLED && !textEditingDisabled() && (Boolean(activeTextId()) || editor.texts.length > 0)
      if (shortcut && event.key.toLowerCase() === "z") {
        event.preventDefault()
        if (event.shiftKey) {
          if (textHistoryActive) redoTexts()
          else redoLayerPositions()
        } else if (textHistoryActive) undoTexts()
        else undoLayerPositions()
        return
      }
      if (shortcut && event.key.toLowerCase() === "y") {
        event.preventDefault()
        if (textHistoryActive) redoTexts()
        else redoLayerPositions()
        return
      }
      // 删除键：删除选中的图层（与涂鸦编辑里删除上传的图片相同）。焦点在输入框里时由输入框自己处理
      if (event.key === "Backspace" || event.key === "Delete") {
        if (editable || editor.selectedLayerZIndex === null) return
        event.preventDefault()
        deleteSelectedLayer()
        return
      }
      if (textEditingDisabled()) return
      if (event.key !== "Backspace" && event.key !== "Delete") return
      if (editable || editor.editingTextId || !editor.selectedTextId) return
      event.preventDefault()
      removeText(editor.selectedTextId)
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (editor.styleMenu && !textToolbarRef?.contains(target)) setEditor("styleMenu", null)
      if (editor.downloadMenu && !downloadRef?.contains(target)) setEditor("downloadMenu", false)
    }
    window.addEventListener("keydown", onKeyDown)
    document.addEventListener("pointerdown", onPointerDown)
    onCleanup(() => {
      window.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("pointerdown", onPointerDown)
    })
  })

  const fallbackSrc = () => {
    if (!props.image) return undefined
    return resolveStudioMediaUrl({
      value: props.image.dataUrl,
      sdkUrl: props.sdkUrl ?? "",
      directory: props.directory ?? "",
    }) ?? props.image.dataUrl
  }

  return (
    <div
      class="studio-doodle-edit-overlay"
      onClick={() => {
        tracker.interaction({ module: "studio", name: "layer-edit-mask-close" })
        closeDialog()
      }}
    >
      <div class="studio-doodle-edit-shell">
        <section
          role="dialog"
          aria-modal="true"
          aria-labelledby="studio-doodle-edit-title"
          class="studio-doodle-edit-dialog studio-layer-edit-dialog"
          onClick={(event) => event.stopPropagation()}
        >
          <header class="studio-doodle-edit-header">
            <h2 id="studio-doodle-edit-title" class="studio-doodle-edit-title">图层编辑</h2>
            <button
              ref={closeRef}
              type="button"
              class="studio-doodle-edit-close"
              aria-label="关闭图层编辑"
              onClick={() => {
                tracker.interaction({ module: "studio", name: "layer-edit-close" })
                closeDialog()
              }}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
              </svg>
            </button>
          </header>
          <div class="studio-doodle-edit-body">
            <div
              class="studio-layer-edit-stage"
              onPointerDown={(event) => {
                if (event.button !== 0) return
                const target = event.target
                if (!(target instanceof Element)) return
                if (
                  target.closest(
                    ".studio-layer-separation-composite-handle, .studio-layer-edit-text-item, .studio-layer-edit-text-input, .studio-layer-edit-text-toolbar, .studio-doodle-edit-zoom",
                  )
                ) return
                const layerElement = target.closest(".studio-layer-separation-composite-layer")
                if (layerElement) {
                  if (editor.editingTextId) commitEditing(textAreaRef?.value ?? "")
                  const parsed = Number(layerElement.getAttribute("data-layer-z-index"))
                  setEditor({
                    selectedLayerZIndex: Number.isFinite(parsed) ? parsed : null,
                    selectedTextId: null,
                    editingTextId: null,
                    styleMenu: null,
                  })
                  return
                }
                if (!LAYER_EDIT_TEXT_ENABLED) {
                  if (editor.selectedLayerZIndex !== null || editor.selectedTextId || editor.styleMenu) {
                    setEditor({ selectedTextId: null, selectedLayerZIndex: null, styleMenu: null })
                  }
                  return
                }
                const composite =
                  target.closest(".studio-layer-separation-composite") ??
                  event.currentTarget.querySelector(".studio-layer-separation-composite")
                const rect = composite?.getBoundingClientRect()
                if (
                  !rect ||
                  rect.width <= 0 ||
                  rect.height <= 0 ||
                  event.clientX < rect.left ||
                  event.clientX > rect.right ||
                  event.clientY < rect.top ||
                  event.clientY > rect.bottom
                ) {
                  if (editor.selectedTextId || editor.selectedLayerZIndex !== null || editor.styleMenu) {
                    setEditor({ selectedTextId: null, selectedLayerZIndex: null, styleMenu: null })
                  }
                  return
                }
                createTextAt(rect, event.clientX, event.clientY)
              }}
            >
              <div class="studio-layer-edit-zoom-layer" style={{ transform: `scale(${zoom() / 100})` }}>
                <Show
                  when={props.result}
                  fallback={
                    <Show when={fallbackSrc()}>
                      {(src) => <img class="studio-layer-edit-fallback-image" src={src()} alt={props.image?.name ?? ""} draggable={false} />}
                    </Show>
                  }
                >
                  {(result) => (
                    <StudioLayerSeparationComposite
                      result={result()}
                      sdkUrl={props.sdkUrl}
                      directory={props.directory}
                      layerDraggable={true}
                      layerResizable={true}
                      allowLayerOverflow={true}
                      selectedLayerZIndex={editor.selectedLayerZIndex}
                      getLayerPosition={(zIndex) => draftPositions[String(zIndex)] ?? getStudioLayerPosition(result().id, zIndex)}
                      onLayerPositionChange={(zIndex, position) => setDraftPositions(String(zIndex), position)}
                      onLayerDragStart={startLayerDrag}
                      onLayerDragEnd={endLayerDrag}
                    >
                      <div class="studio-layer-edit-text-overlay">
                        <For each={editor.texts}>
                          {(text) => (
                            <Show
                              when={editor.editingTextId === text.id}
                              fallback={
                                <div
                                  class="studio-layer-edit-text-item"
                                  classList={{ "is-selected": editor.selectedTextId === text.id }}
                                  data-text-id={text.id}
                                  style={{
                                    left: `${text.left}%`,
                                    top: `${text.top}%`,
                                    color: text.color,
                                    "font-size": `${text.fontSize}cqh`,
                                    "font-weight": String(text.fontWeight),
                                    "font-style": text.italic ? "italic" : "normal",
                                    "text-decoration": text.underline ? "underline" : "none",
                                    "text-align": text.align,
                                    "line-height": String(text.lineHeight),
                                  }}
                                  onPointerDown={(event) => startTextDrag(event, text.id)}
                                  onClick={(event) => {
                                    if (suppressTextClick) {
                                      suppressTextClick = false
                                      event.preventDefault()
                                      event.stopPropagation()
                                      return
                                    }
                                    setEditor({ selectedTextId: text.id, selectedLayerZIndex: null, styleMenu: null })
                                  }}
                                  onDblClick={(event) => editText(event, text.id)}
                                >
                                  <span class="studio-layer-edit-text-content" style={{ opacity: text.opacity }}>
                                    {text.text}
                                  </span>
                                </div>
                              }
                            >
                              <textarea
                                ref={(area) => {
                                  textAreaRef = area
                                  area.value = text.text
                                  requestAnimationFrame(() => {
                                    if (textAreaRef !== area || !area.isConnected) return
                                    area.focus()
                                    area.select()
                                  })
                                }}
                                class="studio-layer-edit-text-input"
                                aria-label="编辑文字"
                                placeholder="输入文字"
                                wrap="off"
                                style={{
                                  left: `${text.left}%`,
                                  top: `${text.top}%`,
                                  color: text.color,
                                  "font-size": `${text.fontSize}cqh`,
                                  "font-weight": String(text.fontWeight),
                                  "font-style": text.italic ? "italic" : "normal",
                                  "text-decoration": text.underline ? "underline" : "none",
                                  "text-align": text.align,
                                  "line-height": String(text.lineHeight),
                                  opacity: text.opacity,
                                }}
                                onPointerDown={(event) => event.stopPropagation()}
                                onKeyDown={(event) => {
                                  if (event.isComposing) return
                                  if (event.key === "Escape") {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    commitEditing(event.currentTarget.value, text.id)
                                    return
                                  }
                                  if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return
                                  event.preventDefault()
                                  event.stopPropagation()
                                  event.currentTarget.blur()
                                }}
                                onBlur={(event) => commitEditing(event.currentTarget.value, text.id)}
                              />
                            </Show>
                          )}
                        </For>
                      </div>
                    </StudioLayerSeparationComposite>
                  )}
                </Show>
              </div>
              <div class="studio-doodle-edit-zoom" role="group" aria-label="图片缩放">
                <button
                  type="button"
                  class="studio-doodle-edit-zoom-button"
                  aria-label="缩小图片"
                  disabled={zoom() <= DOODLE_ZOOM.min}
                  onClick={() => setZoom((value) => Math.max(DOODLE_ZOOM.min, value - DOODLE_ZOOM.step))}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M3.5 8h9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                  </svg>
                </button>
                <span class="studio-doodle-edit-zoom-divider" aria-hidden="true" />
                <span class="studio-doodle-edit-zoom-field">
                  <input
                    class="studio-doodle-edit-zoom-input"
                    type="number"
                    inputmode="numeric"
                    min={DOODLE_ZOOM.min}
                    step={DOODLE_ZOOM.step}
                    aria-label="缩放百分比"
                    value={zoom()}
                    onInput={(event) => {
                      const value = Number(event.currentTarget.value)
                      if (Number.isInteger(value) && value >= DOODLE_ZOOM.min) setZoom(value)
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return
                      event.preventDefault()
                      event.currentTarget.blur()
                    }}
                    onBlur={(event) => {
                      event.currentTarget.value = String(zoom())
                    }}
                  />
                  <span class="studio-doodle-edit-zoom-unit" aria-hidden="true">%</span>
                </span>
                <span class="studio-doodle-edit-zoom-divider" aria-hidden="true" />
                <button
                  type="button"
                  class="studio-doodle-edit-zoom-button"
                  aria-label="放大图片"
                  onClick={() => setZoom((value) => value + DOODLE_ZOOM.step)}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M3.5 8h9M8 3.5v9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                  </svg>
                </button>
              </div>
            </div>
            <div class="studio-doodle-edit-footer">
              <div class="studio-layer-edit-footer-left">
                <div class="studio-layer-edit-history" role="group" aria-label="图层操作历史">
                  <button
                    type="button"
                    class="studio-layer-edit-history-button"
                    aria-label="撤销"
                    title="撤销"
                    disabled={!editor.layerCanUndo}
                    onClick={undoLayerPositions}
                  >
                    <img class="studio-layer-edit-history-icon" src={undoIcon} alt="" draggable={false} />
                  </button>
                  <button
                    type="button"
                    class="studio-layer-edit-history-button"
                    aria-label="重做"
                    title="重做"
                    disabled={!editor.layerCanRedo}
                    onClick={redoLayerPositions}
                  >
                    <img class="studio-layer-edit-history-icon" src={redoIcon} alt="" draggable={false} />
                  </button>
                  <button
                    type="button"
                    class="studio-layer-edit-history-button"
                    aria-label="重置"
                    title="重置"
                    disabled={!canResetLayerPositions()}
                    onClick={resetLayerPositions}
                  >
                    <img class="studio-layer-edit-history-icon" src={arrowClockwiseIcon} alt="" draggable={false} />
                  </button>
                </div>
                <Show when={LAYER_EDIT_TEXT_ENABLED ? textToolbarStyle() : undefined}>
                  {(text) => (
                    <div
                      ref={textToolbarRef}
                      class="studio-layer-edit-text-toolbar"
                      classList={{ "is-disabled": textEditingDisabled() }}
                      role="toolbar"
                      aria-label="文字样式"
                      aria-disabled={textEditingDisabled()}
                      onPointerDown={(event) => event.stopPropagation()}
                    >
                      <span class="studio-layer-edit-style-font-size">
                        <input
                          type="number"
                          inputmode="decimal"
                          min={TEXT_FONT_SIZE_MIN_PX}
                          max={TEXT_FONT_SIZE_MAX_PX}
                          step="1"
                          list="studio-layer-edit-font-size-list"
                          aria-label="字号"
                          title="字号"
                          disabled={textEditingDisabled()}
                          value={fontSizePx(text().fontSize)}
                          onChange={(event) => {
                            const input = event.currentTarget
                            if (!input.value.trim()) return
                            applyTextFontSize(Number(input.value))
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter") return
                            event.preventDefault()
                            event.currentTarget.blur()
                          }}
                          onBlur={(event) => {
                            event.currentTarget.value = String(
                              fontSizePx(activeText()?.fontSize ?? DEFAULT_TEXT_FONT_SIZE),
                            )
                          }}
                        />
                        <span aria-hidden="true">px</span>
                        <datalist id="studio-layer-edit-font-size-list">
                          <For each={TEXT_FONT_SIZES}>{(size) => <option value={size} />}</For>
                        </datalist>
                      </span>
                      <div class="studio-layer-edit-style-control">
                        <button
                          type="button"
                          class="studio-layer-edit-style-button studio-layer-edit-style-color-button"
                          aria-label="颜色"
                          title="颜色"
                          aria-haspopup="dialog"
                          aria-expanded={editor.styleMenu === "color"}
                          disabled={textEditingDisabled()}
                          onClick={() => setEditor("styleMenu", editor.styleMenu === "color" ? null : "color")}
                        >
                          <span class="studio-layer-edit-style-swatch" style={{ background: text().color }} />
                        </button>
                        <Show when={editor.styleMenu === "color"}>
                          <div
                            class="studio-layer-edit-color-popover studio-layer-edit-style-popover"
                            role="dialog"
                            aria-label="文字颜色与透明度"
                            onPointerDown={(event) => event.stopPropagation()}
                          >
                            <div class="studio-doodle-edit-brush-colors" role="radiogroup" aria-label="文字颜色">
                              <For each={TEXT_COLORS}>
                                {(color) => (
                                  <button
                                    type="button"
                                    class="studio-doodle-edit-brush-color"
                                    classList={{
                                      "studio-doodle-edit-brush-color-light": color === "#ffffff",
                                      "studio-doodle-edit-brush-color-selected":
                                        text().color.toLowerCase() === color,
                                    }}
                                    role="radio"
                                    aria-checked={text().color.toLowerCase() === color}
                                    aria-label={color}
                                    disabled={textEditingDisabled()}
                                    onClick={() => applyTextColor(color)}
                                  >
                                    <span class="studio-doodle-edit-brush-swatch" style={{ background: color, color }} />
                                  </button>
                                )}
                              </For>
                            </div>
                            <div class="studio-layer-edit-text-color-extra">
                              <input
                                class="studio-layer-edit-color-native"
                                type="color"
                                aria-label="自定义颜色"
                                title="自定义颜色"
                                disabled={textEditingDisabled()}
                                value={normalizeHexColor(text().color)}
                                onChange={(event) => applyTextColor(event.currentTarget.value)}
                              />
                              <span class="studio-layer-edit-opacity-label">透明度</span>
                              <input
                                class="studio-layer-edit-opacity-range"
                                type="range"
                                min="0"
                                max="100"
                                step="1"
                                aria-label="透明度"
                                disabled={textEditingDisabled()}
                                value={Math.round(text().opacity * 100)}
                                onChange={(event) =>
                                  patchActiveText({
                                    opacity: Math.min(1, Math.max(0, Number(event.currentTarget.value) / 100)),
                                  })
                                }
                              />
                              <span class="studio-layer-edit-opacity-value">{Math.round(text().opacity * 100)}%</span>
                            </div>
                          </div>
                        </Show>
                      </div>
                      <span class="studio-layer-edit-style-divider" aria-hidden="true" />
                      <For
                        each={[
                          { value: "left" as const, label: "左对齐", lines: [["2", "14"], ["2", "9"], ["2", "14"]] },
                          { value: "center" as const, label: "居中对齐", lines: [["2", "14"], ["4", "12"], ["2", "14"]] },
                          { value: "right" as const, label: "右对齐", lines: [["2", "14"], ["7", "14"], ["2", "14"]] },
                        ]}
                      >
                        {(item) => (
                          <button
                            type="button"
                            class="studio-layer-edit-style-button"
                            classList={{ "is-active": text().align === item.value }}
                            aria-label={item.label}
                            title={item.label}
                            aria-pressed={text().align === item.value}
                            disabled={textEditingDisabled()}
                            onClick={() => patchActiveText({ align: item.value })}
                          >
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                              <path d={`M${item.lines[0]![0]} 4H${item.lines[0]![1]}`} stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                              <path d={`M${item.lines[1]![0]} 8H${item.lines[1]![1]}`} stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                              <path d={`M${item.lines[2]![0]} 12H${item.lines[2]![1]}`} stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                            </svg>
                          </button>
                        )}
                      </For>
                      <div class="studio-layer-edit-style-control">
                        <button
                          type="button"
                          class="studio-layer-edit-style-button studio-layer-edit-line-height-trigger"
                          aria-label="行高"
                          title="行高"
                          aria-haspopup="menu"
                          aria-expanded={editor.styleMenu === "lineHeight"}
                          disabled={textEditingDisabled()}
                          onClick={() =>
                            setEditor("styleMenu", editor.styleMenu === "lineHeight" ? null : "lineHeight")
                          }
                        >
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path d="M5 3v10M3 5l2-2 2 2M3 11l2 2 2-2M9 4h4M9 8h4M9 12h4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                          </svg>
                          <span class="studio-layer-edit-line-height-value">{text().lineHeight}</span>
                        </button>
                        <Show when={editor.styleMenu === "lineHeight"}>
                          <div
                            class="studio-layer-edit-line-height-menu"
                            role="menu"
                            aria-label="行高选项"
                            onPointerDown={(event) => event.stopPropagation()}
                          >
                            <For each={TEXT_LINE_HEIGHTS}>
                              {(value) => (
                                <button
                                  type="button"
                                  role="menuitemradio"
                                  aria-checked={text().lineHeight === value}
                                  class="studio-layer-edit-line-height-option"
                                  classList={{ "is-selected": text().lineHeight === value }}
                                  disabled={textEditingDisabled()}
                                  onClick={() => {
                                    patchActiveText({ lineHeight: value })
                                    setEditor("styleMenu", null)
                                  }}
                                >
                                  <span>{value}</span>
                                  <Show when={text().lineHeight === value}>
                                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                                      <path d="M2.5 6.2L5 8.7L9.5 3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                                    </svg>
                                  </Show>
                                </button>
                              )}
                            </For>
                          </div>
                        </Show>
                      </div>
                      <span class="studio-layer-edit-style-divider" aria-hidden="true" />
                      <button
                        type="button"
                        class="studio-layer-edit-style-button studio-layer-edit-style-letter"
                        classList={{ "is-active": text().fontWeight >= 700 }}
                        aria-label="加粗"
                        title="加粗"
                        aria-pressed={text().fontWeight >= 700}
                        disabled={textEditingDisabled()}
                        onClick={() => patchActiveText({ fontWeight: text().fontWeight >= 700 ? 400 : 700 })}
                      >
                        <span style={{ "font-weight": 700 }}>B</span>
                      </button>
                      <button
                        type="button"
                        class="studio-layer-edit-style-button studio-layer-edit-style-letter"
                        classList={{ "is-active": text().italic }}
                        aria-label="倾斜"
                        title="倾斜"
                        aria-pressed={text().italic}
                        disabled={textEditingDisabled()}
                        onClick={() => patchActiveText({ italic: !text().italic })}
                      >
                        <span style={{ "font-style": "italic" }}>I</span>
                      </button>
                      <button
                        type="button"
                        class="studio-layer-edit-style-button studio-layer-edit-style-letter"
                        classList={{ "is-active": text().underline }}
                        aria-label="下划线"
                        title="下划线"
                        aria-pressed={text().underline}
                        disabled={textEditingDisabled()}
                        onClick={() => patchActiveText({ underline: !text().underline })}
                      >
                        <span style={{ "text-decoration": "underline" }}>U</span>
                      </button>
                      <span class="studio-layer-edit-style-divider" aria-hidden="true" />
                      <button
                        type="button"
                        class="studio-layer-edit-style-button"
                        aria-label="撤销"
                        title="撤销"
                        disabled={!editor.canUndo || textEditingDisabled()}
                        onClick={undoTexts}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path d="M6 4L3 7l3 3M3 7h6a4 4 0 014 4v1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        class="studio-layer-edit-style-button"
                        aria-label="重做"
                        title="重做"
                        disabled={!editor.canRedo || textEditingDisabled()}
                        onClick={redoTexts}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path d="M10 4l3 3-3 3M13 7H7a4 4 0 00-4 4v1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        class="studio-layer-edit-style-button"
                        aria-label="重置"
                        title="重置全部文字"
                        disabled={editor.texts.length === 0 || textEditingDisabled()}
                        onClick={resetTexts}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path d="M13 8a5 5 0 11-1.46-3.54M13 3v2.5h-2.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        class="studio-layer-edit-style-button studio-layer-edit-style-delete"
                        aria-label="删除"
                        title="删除"
                        disabled={!activeText() || textEditingDisabled()}
                        onClick={() => removeText(text().id)}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path d="M3 5h10M6 5V3.5h4V5M4.5 5l.6 8h5.8l.6-8M6.5 7.5v3M9.5 7.5v3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                      </button>
                    </div>
                  )}
                </Show>
                {props.footer}
              </div>
              <div ref={downloadRef} class="studio-layer-edit-footer-right">
                <button
                  type="button"
                  class="studio-layer-edit-download-trigger"
                  aria-label="下载"
                  title="下载"
                  aria-haspopup="menu"
                  aria-expanded={editor.downloadMenu}
                  disabled={!props.result || editor.downloading}
                  onClick={() => setEditor("downloadMenu", !editor.downloadMenu)}
                >
                  <span>{editor.downloading ? "下载中…" : "下载"}</span>
                  <svg class="studio-layer-edit-download-caret" width="10" height="6" viewBox="0 0 10 6" fill="none" aria-hidden="true">
                    <path d="M1 1L5 5L9 1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </button>
                <Show when={editor.downloadMenu}>
                  <div class="studio-layer-edit-download-menu" role="menu" aria-label="下载选项">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={editor.downloadKind === "layers"}
                      class="studio-layer-edit-download-option"
                      classList={{ "is-selected": editor.downloadKind === "layers" }}
                      disabled={editor.downloading}
                      onClick={() => {
                        setEditor("downloadKind", "layers")
                        void downloadAllLayers()
                      }}
                    >
                      <span>全部图层</span>
                      <Show when={editor.downloadKind === "layers"}>
                        <svg class="studio-layer-edit-download-check" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                          <path d="M2.5 6.2L5 8.7L9.5 3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                      </Show>
                    </button>
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={editor.downloadKind === "composite"}
                      class="studio-layer-edit-download-option"
                      classList={{ "is-selected": editor.downloadKind === "composite" }}
                      disabled={editor.downloading}
                      onClick={() => {
                        setEditor("downloadKind", "composite")
                        void downloadComposite()
                      }}
                    >
                      <span>合成图</span>
                      <Show when={editor.downloadKind === "composite"}>
                        <svg class="studio-layer-edit-download-check" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                          <path d="M2.5 6.2L5 8.7L9.5 3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                      </Show>
                    </button>
                  </div>
                </Show>
              </div>
            </div>
          </div>
        </section>
      </div>
      <Show when={editor.notice}>
        {(notice) => (
          <div class="studio-layer-edit-toast" onClick={(event) => event.stopPropagation()}>
            <FloatingNotice type={notice().type} message={notice().message} />
          </div>
        )}
      </Show>
    </div>
  )
}

export async function createStudioLayerEditAsset(input: {
  id?: string
  name?: string
  url: string
  sdkUrl?: string
  directory?: string
}): Promise<StudioAsset> {
  const source = resolveStudioMediaUrl({
    value: input.url,
    sdkUrl: input.sdkUrl ?? "",
    directory: input.directory ?? "",
  }) ?? input.url
  const dataUrl = source.startsWith("data:image/") ? source : await fetchImageDataUrl(source)
  return {
    id: input.id ?? crypto.randomUUID(),
    name: input.name?.trim() || "layer",
    mime: dataUrl.slice(5, dataUrl.indexOf(";")),
    dataUrl,
  }
}

async function fetchImageDataUrl(source: string) {
  const response = await fetch(source)
  if (!response.ok) throw new Error(`Unable to load layer image. status=${response.status}`)
  const blob = await response.blob()
  if (!blob.type.startsWith("image/")) throw new Error(`Layer media is not an image. content-type=${blob.type || "unknown"}`)
  return readBlobDataUrl(blob)
}

function readBlobDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result)
      else reject(new Error("Unable to read layer image."))
    }
    reader.onerror = () => reject(reader.error ?? new Error("Unable to read layer image."))
    reader.readAsDataURL(blob)
  })
}
