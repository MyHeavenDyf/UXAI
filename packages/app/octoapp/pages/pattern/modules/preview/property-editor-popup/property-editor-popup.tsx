import { octoLog, octoLogLazy } from "@/utils/octo-log"
import { createEffect, createMemo, createSignal, onCleanup, Show, For, type Accessor, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { createStore, reconcile } from "solid-js/store"
import { logStartSession, logAgentCall } from "../../../utils/debug-log"
import type { ElementRect, ContainerSize, ModifyElementData } from "./types"
import {
  TEXT_ELEMENTS, LABEL_MAP, COMPONENT_ENUMS, ENUM_DEFAULTS, COMPONENT_PROPS,
  TW_FONT_SIZES, FW_TO_TW,
  GRID_POSITIONS, BOOL_PROP_KEY_SET, ICON_PICKER_PROP_KEYS,
} from "./constants"
import { normalizeCssKeys, toHex, stripImportant, hasImportant, renameRowField } from "./utils"
import { parseClass, type ParsedClassInfo } from "./class-parser"
import { parseFillsFromRawCls, parseStrokesFromRawCls, parseEffectsFromRawCls, matchShadowToken, effectsSignature } from "./raw-parsers"
import { ColorPicker, TEXT_COLOR_TOKENS, BG_COLOR_TOKENS } from "./color-picker"
import { DragInput } from "./drag-input"
import { CustomSelect } from "./custom-select"
import { IconPickerPopup, type IconPickerMode } from "./icon-picker-popup"
import { LUCIDE_ICONS } from "./lucide-icons"
import { iconColors } from "./icon-colors"
import { fetchIconSvgByName } from "./icon-plus-fetch"
import { getDesktopApi } from "../../../utils/desktop-api"

/** 图标触发器预览：自定义图标（custom）按 src（uploads/文件名）+ htmlFilePath 读本地文件原样 img 展示；
 *  非自定义只走 icon-plus 云端取图（getConfig → getIconInfo → getIcon，颜色 rgb(25,25,25)/尺寸 24px 写死）；
 *  云端不可用走本地 lucide 按名兜底渲染（描边 rgb(25,25,25)） */
function IconFieldPreview(props: { name?: string; custom?: boolean; src?: string; htmlFilePath?: string }) {
  const [fileUrl, setFileUrl] = createSignal<string | null>(null)
  createEffect(() => {
    const src = props.src
    props.custom; props.htmlFilePath; props.name
    setFileUrl(null)
    if (!props.custom || !src || !props.htmlFilePath) return
    const api = getDesktopApi()
    const base = props.htmlFilePath.replace(/[\\/][^\\/]+$/, '')
    /** Blob 必须带正确 MIME：SVG 在 <img> 里严格要求 image/svg+xml（octet-stream 会裂图），PNG/JPG 按扩展名补上 */
    void api?.readFileBuffer?.(`${base}/${src}`).then((buf) => {
      if (!buf) return
      const mime = /\.svg$/i.test(src) ? 'image/svg+xml'
        : /\.png$/i.test(src) ? 'image/png'
        : /\.jpe?g$/i.test(src) ? 'image/jpeg'
        : 'application/octet-stream'
      setFileUrl(URL.createObjectURL(new Blob([buf], { type: mime })))
    }).catch(() => setFileUrl(null))
  })
  const [apiSvg, setApiSvg] = createSignal<string | null>(null)
  createEffect(() => {
    const name = props.name
    props.custom
    setApiSvg(null)
    if (props.custom || !name) return
    void fetchIconSvgByName(name).then(setApiSvg)
  })
  /** 本地 lucide 兜底：云端三步任一失败时按名渲染（颜色写死 rgb(25,25,25)） */
  const lucideSvg = () => {
    const d = LUCIDE_ICONS.find(i => i.name === props.name)
    return d ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="rgb(25, 25, 25)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d.svg}</svg>` : ''
  }
  return (
    <Show when={props.custom && fileUrl()} fallback={
      <div class="h-4 w-4 shrink-0 [&_svg]:h-full [&_svg]:w-full [&_img]:max-h-full [&_img]:max-w-full [&_img]:object-contain" innerHTML={apiSvg() || lucideSvg()} />
    }>
      <img src={fileUrl()!} alt="" class="h-4 w-4 shrink-0 object-contain" />
    </Show>
  )
}

import {
  SettingsIcon, FreeformIcon, RowIcon, ColIcon, HAlignIcon, VAlignIcon, BorderRadiusIcon,
  TopLeftBorderRadiusIcon, TopRightBorderRadiusIcon, BottomLeftBorderRadiusIcon, BottomRightBorderRadiusIcon,
  HorizontalPaddingIcon, VerticalPaddingIcon, PaddingIcon, MarginIcon, OpacityIcon, CornerCurveIcon,
  LineHeightIcon, LetterSpacingIcon, ImageUploadIcon,
} from "./icons"

export function PropertyEditorPopup(props: {
  show: boolean
  elementId: string
  componentType: string
  currentClass?: string
  elementProps?: string
  sessionId?: string
  /** make 侧传入 prototype.html 绝对路径：上传图片写到同级 uploads/，返回相对 URL */
  htmlFilePath?: string
  elementRect: ElementRect
  clickPoint?: { x: number; y: number }
  containerSize: ContainerSize
  onConfirm: (data: ModifyElementData) => void
  onCancel: () => void
  /** 插入到 popup body 顶部的额外内容（如产品资产库按钮） */
  topExtra?: JSX.Element
}) {
  let popupRef: HTMLDivElement | undefined

  const [popupW, setPopupW] = createSignal(0)
  const [popupH, setPopupH] = createSignal(0)
  const [dragOffset, setDragOffset] = createStore({ x: 0, y: 0 })
  const [initialPos, setInitialPos] = createStore({ right: 5, top: 50 })
  const [maxPopupH, setMaxPopupH] = createSignal(560)

  const isTextElement = createMemo(() => TEXT_ELEMENTS.includes(props.componentType))
  const hasClassEditor = createMemo(() =>
    isTextElement() ||
    (COMPONENT_PROPS[props.componentType]?.includes('className') ?? false)
  )

  const [editText, setEditText] = createSignal('')
  const [editFontSize, setEditFontSize] = createSignal(14)
  const [editFontWeight, setEditFontWeight] = createSignal(400)
  const [foundFontSize, setFoundFontSize] = createSignal(false)
  const [foundFontWeight, setFoundFontWeight] = createSignal(false)
  const [editAlign, setEditAlign] = createSignal('')
  const [editFontFamily, setEditFontFamily] = createSignal('')
  const [editLineHeight, setEditLineHeight] = createSignal('')
  const [editLetterSpacing, setEditLetterSpacing] = createSignal(0)
  const [editVAlign, setEditVAlign] = createSignal('')
  const [editTextColor, setEditTextColor] = createSignal('')
  const [editBgColor, setEditBgColor] = createSignal('')
  const [textColorToken, setTextColorToken] = createSignal<string | null>(null)
  const [bgColorToken, setBgColorToken] = createSignal<string | null>(null)

  function matchTokenHex(hex: string, tokens: typeof TEXT_COLOR_TOKENS): string | null {
    if (!hex) return null
    const lower = hex.toLowerCase()
    for (const t of tokens) {
      const tokenAlpha = parseFloat(t.opacity) || 100
      const tokenHex = tokenAlpha >= 100 ? t.color.toLowerCase() : (t.color + Math.round(tokenAlpha * 2.55).toString(16).padStart(2, '0')).toLowerCase()
      if (tokenHex === lower) return t.name
    }
    return null
  }

  const [editPt, setEditPt] = createSignal(0)
  const [editPr, setEditPr] = createSignal(0)
  const [editPb, setEditPb] = createSignal(0)
  const [editPl, setEditPl] = createSignal(0)
  const [foundPt, setFoundPt] = createSignal(false)
  const [foundPr, setFoundPr] = createSignal(false)
  const [foundPb, setFoundPb] = createSignal(false)
  const [foundPl, setFoundPl] = createSignal(false)

  const [editMt, setEditMt] = createSignal(0)
  const [editMr, setEditMr] = createSignal(0)
  const [editMb, setEditMb] = createSignal(0)
  const [editMl, setEditMl] = createSignal(0)
  const [foundMt, setFoundMt] = createSignal(false)
  const [foundMr, setFoundMr] = createSignal(false)
  const [foundMb, setFoundMb] = createSignal(false)
  const [foundMl, setFoundMl] = createSignal(false)

  const [editRadius, setEditRadius] = createSignal(0)
  const [foundRadius, setFoundRadius] = createSignal(false)
  const [editWidth, setEditWidth] = createSignal('')
  const [editWidthPx, setEditWidthPx] = createSignal(0)
  const [editHeightPx, setEditHeightPx] = createSignal(0)
  const [foundWidthPx, setFoundWidthPx] = createSignal(false)
  const [foundHeightPx, setFoundHeightPx] = createSignal(false)
  const [fillWidth, setFillWidth] = createSignal(false)
  const [fillHeight, setFillHeight] = createSignal(false)
  const [hugWidth, setHugWidth] = createSignal(false)
  const [hugHeight, setHugHeight] = createSignal(false)
  const [clipContent, setClipContent] = createSignal(false)
  const [editOpacity, setEditOpacity] = createSignal(100)
  const [foundOpacity, setFoundOpacity] = createSignal(false)
  const [cornerOpen, setCornerOpen] = createSignal(false)
  const [iconPickerOpen, setIconPickerOpen] = createSignal(false)
  const [iconPickerKey, setIconPickerKey] = createSignal<string>()
  const [iconPickerAnchor, setIconPickerAnchor] = createSignal<HTMLElement>()
  const [editRadiusTl, setEditRadiusTl] = createSignal(0)
  const [editRadiusTr, setEditRadiusTr] = createSignal(0)
  const [editRadiusBr, setEditRadiusBr] = createSignal(0)
  const [editRadiusBl, setEditRadiusBl] = createSignal(0)
  const [foundRadiusTl, setFoundRadiusTl] = createSignal(false)
  const [foundRadiusTr, setFoundRadiusTr] = createSignal(false)
  const [foundRadiusBr, setFoundRadiusBr] = createSignal(false)
  const [foundRadiusBl, setFoundRadiusBl] = createSignal(false)
  const [editFlexDir, setEditFlexDir] = createSignal('')
  const [editFlexGap, setEditFlexGap] = createSignal(0)
  const [foundFlexGap, setFoundFlexGap] = createSignal(false)
  const [editJustify, setEditJustify] = createSignal('')
  const [editAlignItems, setEditAlignItems] = createSignal('')
  const [paddingMode, setPaddingMode] = createSignal<'all' | 'hv' | 'trbl'>('all')
  const [paddingOpen, setPaddingOpen] = createSignal(false)
  const [marginMode, setMarginMode] = createSignal<'all' | 'hv' | 'trbl'>('all')
  const [marginOpen, setMarginOpen] = createSignal(false)
  const [editBgImage, setEditBgImage] = createSignal<File | null>(null)
  const [editBgUrl, setEditBgUrl] = createSignal('')

  const [editTag, setEditTag] = createSignal('')

  const [fills, setFills] = createStore<{ id: number; color: string; opacity: number; visible: boolean }[]>([])
  let fillIdCounter = 0

  const [strokes, setStrokes] = createStore<{
    id: number; color: string; visible: boolean; position: 'center' | 'inside' | 'outside'
    width: number; widthTop: number; widthRight: number; widthBottom: number; widthLeft: number
    foundWidth: boolean; foundWidthTop: boolean; foundWidthRight: boolean; foundWidthBottom: boolean; foundWidthLeft: boolean
    individualOpen: boolean
  }[]>([])
  let strokeIdCounter = 0

  const [effects, setEffects] = createStore<{
    id: number; type: 'drop-shadow' | 'layer-blur' | 'background-blur'; visible: boolean; expanded: boolean
    color: string; opacity: number; blur: number; offsetX: number; offsetY: number
    foundBlur: boolean; foundOffsetX: boolean; foundOffsetY: boolean
    layerBlur: number; foundLayerBlur: boolean; bgBlur: number; foundBgBlur: boolean
  }[]>([])
  let effectIdCounter = 0
  let initialEffectsJson = ''

  type MenuNode = {
    id: number; key: unknown; title: string; icon: string
    expanded: boolean; selected: boolean
    raw: Record<string, unknown>
    children?: MenuNode[]
  }
  const [menuTree, setMenuTree] = createStore<MenuNode[]>([])
  let menuNodeIdCounter = 0
  const [menuPanelOpen, setMenuPanelOpen] = createSignal(false)
  let menuPanelRef!: HTMLDivElement
  /** 菜单项图标选择弹窗：parent=顶层项索引，child=-1 表示顶层项本身、>=0 表示其子项索引；
   *  渲染端菜单图标仅按 name 解析，走 embedded 模式只回传名称 */
  const [menuIconPicker, setMenuIconPicker] = createSignal<{ parent: number; child: number; anchor?: HTMLElement } | null>(null)
  /** 面板/编辑器关闭时清掉弹窗状态：否则残留的 target 会让下次打开菜单面板时图标弹窗自动弹出 */
  createEffect(() => {
    if (!props.show || !menuPanelOpen()) setMenuIconPicker(null)
  })

  type TableColumn = {
    id: number; title: string; dataIndex: string; align: string
    width: string; minWidth: string; sort: boolean
    raw: Record<string, unknown>
  }
  const [tableColumns, setTableColumns] = createStore<TableColumn[]>([])
  let tableColIdCounter = 0
  const [tablePanelOpen, setTablePanelOpen] = createSignal(false)
  let tablePanelRef!: HTMLDivElement

  type TableDataRow = { id: number; row: Record<string, unknown> }
  const [tableData, setTableData] = createStore<TableDataRow[]>([])
  let tableDataIdCounter = 0
  const [dataPanelOpen, setDataPanelOpen] = createSignal(false)
  let dataPanelRef!: HTMLDivElement

  const [editProps, setEditProps] = createStore<Record<string, string>>({})
  const [rawProps, setRawProps] = createStore<Record<string, string>>({})
  const [dirtyPropKeys, setDirtyPropKeys] = createStore<Record<string, boolean>>({})
  const [propKeys, setPropKeys] = createSignal<string[]>([])

  /** 图标类组件：图标属性由图标弹窗接管（name 标签、shape/color 行、宽高组的展示随之调整）。仅 Icon 组件类型本身适用；Button/Tag 等带 icon 属性的组件不算图标类组件 */
  const isIconComponent = () => props.componentType === 'Icon'

  /** 图标扩展键（如 nameId/nameUrl/nameSrc/src 等）：随元素透传但不在属性面板展示为行 */
  const isIconExtraKey = (k: string) => {
    if (k === 'src') return ICON_PICKER_PROP_KEYS.has(`${props.componentType}.name`)
    for (const base of ['icon', 'name', 'prefix', 'suffix', 'expandIcon', 'closeIcon']) {
      if (!ICON_PICKER_PROP_KEYS.has(`${props.componentType}.${base}`)) continue
      if (/^(Id|Url|Custom|Size|Style|Color|Src)$/.test(k.slice(base.length))) return true
    }
    return false
  }

  /** 某图标 key 当前是否为自定义图标：优先 nameCustom==='1'，兼容带 uploads src 或旧 custom: id 的数据 */
  const iconCustomFlag = (k: string) => {
    const p = editProps as Record<string, string>
    return p[`${k}Custom`] === '1' || !!p[`${k}Src`] || (p[`${k}Id`] ?? '').startsWith('custom:')
  }

  /** 图标弹窗模式解析（与 icon-picker-popup 的 IconPickerMode 一一对应）：
   *  standalone —— 独立图标组件（Icon.name，图标即元素本体）：全功能（官方+自定义、筛选、全量参数回传）；
   *  embedded   —— 组件内嵌图标入口（Button.icon/Tag.icon/Input.prefix 等，渲染端仅按 name 解析）：只换名称。
   *  列表模板实例的 Icon（elementId 带 :N 后缀，如通知列表项 mainNoticeIcon:0）与 Button 一样
   *  不支持自定义图标，同样走 embedded：弹窗无自定义 tab，确认只回传名称并清除残留的 Custom/Src。
   *  后续新增第三种入口形态时在此按 组件/键 映射新成员即可 */
  const iconPickerMode = (k: string): IconPickerMode =>
    props.componentType === 'Icon' && k === 'name' && !/(:\d+)+$/.test(props.elementId) ? 'standalone' : 'embedded'

  /** 图标弹窗确认：写回图标名与各入口专属参数（${key}Id/Url/Custom/Src/Size/Style/Color），按模式走 if/else 分支 */
  function handleIconPick(pick: { name: string; id?: string; url?: string; src?: string; isCustom?: boolean; size?: string; style?: string; color?: string }) {
    const key = iconPickerKey()!
    const prevProps = editProps as Record<string, string>
    updateEditProp(key, pick.name)

    if (iconPickerMode(key) === 'embedded') {
      // —— 组件内嵌图标入口：只换名称。保留 Id/Url（触发器小图预览与弹窗回显高亮用，渲染端仍只按 name 解析），
      //    其余参数清空（Custom/Src 残留会误判自定义，Size/Style/Color 渲染端不消费）——
      updateEditProp(`${key}Id`, pick.id ?? '')
      updateEditProp(`${key}Url`, pick.url ?? (prevProps[`${key}Url`] ?? ''))
      for (const suffix of ['Custom', 'Src', 'Size', 'Style', 'Color']) updateEditProp(`${key}${suffix}`, '')
      return
    }

    // —— 独立图标组件（Icon.name）：写回全量参数 ——
    /** id 无条件写入（自定义图标不带，置空以免残留）；url 仅在换图标/换自定义时覆盖——
     *  只改线性/大小/颜色再确认时 pick.url 为空（当前图标不在搜索结果里），保留原 url 供回显与渲染 */
    updateEditProp(`${key}Id`, pick.id ?? '')
    updateEditProp(`${key}Url`, pick.url ?? (pick.isCustom ? '' : (prevProps[`${key}Url`] ?? '')))
    updateEditProp(`${key}Custom`, pick.isCustom ? '1' : '')
    /** src：自定义图标 → uploads/文件名；普通图标 → 空串（随元素下发以清除渲染端 src） */
    updateEditProp(`${key}Src`, pick.src ?? '')
    updateEditProp(`${key}Size`, pick.size ?? '')
    updateEditProp(`${key}Style`, pick.style ?? '')
    updateEditProp(`${key}Color`, pick.color ?? '')
    /** 尺寸写元素宽高仅限 Icon 组件（图标即元素本体）；Button/Input 等带图标组件不能被图标尺寸改写自身宽高 */
    const px = Number(pick.size)
    if (px > 0 && props.componentType === 'Icon') {
      setFillWidth(false); setHugWidth(false)
      setEditWidth(''); setEditWidthPx(px); setFoundWidthPx(true); setDirtyPropKeys('width', true)
      setFillHeight(false); setHugHeight(false)
      setEditHeightPx(px); setFoundHeightPx(true); setDirtyPropKeys('height', true)
    }
    // shape/color 仅同步到"本身就是图标枚举"的组件字段（Icon.shape ⊆ outline/two-tone/square/circle、Icon.color ⊆ iconColors）。
    // Button.shape(default/circle/round)/Button.color(default/primary/danger) 是按钮自身外观，图标筛选的撞名值不得覆盖
    const compShapeValues = COMPONENT_ENUMS[`${props.componentType}.shape`]?.map(o => o.value) ?? []
    if (pick.style && compShapeValues.length && compShapeValues.every(v => ['outline', 'two-tone', 'square', 'circle'].includes(v)) && compShapeValues.includes(pick.style)) {
      updateEditProp('shape', pick.style)
    }
    const compColorValues = COMPONENT_ENUMS[`${props.componentType}.color`]?.map(o => o.value) ?? []
    const colorKey = pick.color ? Object.keys(iconColors).find(k => iconColors[k].color.split(',')[0].trim() === pick.color) : undefined
    if (colorKey && compColorValues.length && compColorValues.every(v => v in iconColors) && compColorValues.includes(colorKey)) {
      updateEditProp('color', colorKey)
    }
  }

  function updateEditProp(key: string, val: string) {
    setEditProps(key, val)
    setDirtyPropKeys(key, true)
  }

  const dataFields = createMemo(() => {
    const set: string[] = []
    const rk = (editProps as Record<string, string>)['rowKey']
    if (rk) set.push(rk)
    for (const c of tableColumns) if (c.dataIndex) set.push(c.dataIndex)
    return [...new Set(set)]
  })

  let initialBgUrl = ''
  let parsedClasses: string[] = []
  let baseCssVars: Record<string, string> = {}
  let preservedCssVars: Record<string, string> = {}
  let importantSet = new Set<string>()

  function getEnumOptions(key: string): { label: string; value: string }[] {
    return COMPONENT_ENUMS[`${props.componentType}.${key}`] || []
  }

  function isStateBoundValue(v: unknown): v is { path: string } | { componentId: string } {
    return v !== null && typeof v === "object" && !Array.isArray(v) && (
      typeof (v as { path?: unknown }).path === "string" ||
      typeof (v as { componentId?: unknown }).componentId === "string"
    )
  }

  function isBinding(key: string) {
    return `__bind_${key}` in rawProps || isStateBoundValue((rawProps as Record<string, unknown>)[key])
  }

  type MenuError = { type: 'error' | 'warn'; nodeId?: number; field?: 'title' | 'key'; msg: string }

  function validateMenuTree(): MenuError[] {
    const errs: MenuError[] = []
    if (menuTree.length === 0) return [{ type: 'warn', msg: '菜单不能为空' }]
    const seenKeys = new Map<string, number>()
    const check = (n: MenuNode, label: string) => {
      if (!n.title) errs.push({ type: 'error', nodeId: n.id, field: 'title', msg: `${label} 标题不能为空` })
      if (n.key == null || n.key === '') errs.push({ type: 'error', nodeId: n.id, field: 'key', msg: `${label} key 不能为空` })
      else seenKeys.set(String(n.key), (seenKeys.get(String(n.key)) ?? 0) + 1)
    }
    menuTree.forEach((n, i) => {
      check(n, `第 ${i + 1} 项`)
      n.children?.forEach((c, ci) => check(c, `第 ${i + 1} 项的子项 ${ci + 1}`))
    })
    for (const [k, c] of seenKeys) if (c > 1) errs.push({ type: 'error', msg: `key '${k}' 重复（${c} 次）` })
    return errs
  }
  const menuErrors = createMemo(() => validateMenuTree())

  type TableError = { type: 'error'; colId: number; field: 'title' | 'dataIndex'; msg: string }
  function validateTableColumns(): TableError[] {
    const errs: TableError[] = []
    tableColumns.forEach((c, i) => {
      if (!c.title) errs.push({ type: 'error', colId: c.id, field: 'title', msg: `第 ${i + 1} 列标题不能为空` })
      if (!c.dataIndex) errs.push({ type: 'error', colId: c.id, field: 'dataIndex', msg: `第 ${i + 1} 列字段不能为空` })
    })
    return errs
  }
  const tableErrors = createMemo(() => validateTableColumns())

  function splitCssList(value: string): string[] {
    const parts: string[] = []
    let depth = 0
    let current = ''
    for (const ch of value) {
      if (ch === '(') depth++
      else if (ch === ')') depth--
      if (ch === ',' && depth === 0) {
        parts.push(current.trim())
        current = ''
      } else {
        current += ch
      }
    }
    if (current.trim()) parts.push(current.trim())
    return parts
  }

  function parseSingleShadow(shadow: string) {
    const trimmed = shadow.trim()
    const colorMatch = trimmed.match(/((?:#[a-fA-F0-9]{3,8})|(?:rgba?\([^)]+\)))\s*$/)
    const color = colorMatch ? colorMatch[1] : '#000000'
    const valueStr = colorMatch ? trimmed.slice(0, colorMatch.index).trim() : trimmed
    const values = valueStr.split(/\s+/).map(v => parseFloat(v) || 0)
    return {
      color,
      offsetX: values[0] || 0,
      offsetY: values[1] || 0,
      blur: values[2] || 0,
    }
  }

  function calcInitPos() {
    return { right: 5, top: 50 }
  }

  function computeMaxPopupH() {
    const host = popupRef?.offsetParent as HTMLElement | null
    const base = host?.clientHeight ?? props.containerSize.height ?? window.innerHeight
    return Math.max(200, base - initialPos.top - 20)
  }

  function doParseClass(rawCls: string): ParsedClassInfo {
    const result = parseClass(rawCls)
    parsedClasses = result.classes
    return result.info
  }

  const SNAPSHOT_GROUPS: Record<string, string[]> = {
    text: ['text'],
    fontSize: ['fontSize', 'foundFontSize'],
    fontWeight: ['fontWeight', 'foundFontWeight'],
    textAlign: ['textAlign'],
    fontFamily: ['fontFamily'],
    lineHeight: ['lineHeight'],
    letterSpacing: ['letterSpacing'],
    textColor: ['textColor', 'textColorToken'],
    bgColor: ['bgColor', 'bgColorToken'],
    vAlign: ['vAlign'],
    padding: ['pt', 'foundPt', 'pr', 'foundPr', 'pb', 'foundPb', 'pl', 'foundPl', 'paddingMode'],
    margin: ['mt', 'foundMt', 'mr', 'foundMr', 'mb', 'foundMb', 'ml', 'foundMl', 'marginMode'],
    radius: ['radius', 'foundRadius', 'radiusTl', 'foundRadiusTl', 'radiusTr', 'foundRadiusTr', 'radiusBr', 'foundRadiusBr', 'radiusBl', 'foundRadiusBl'],
    width: ['width', 'widthPx', 'foundWidthPx', 'fillWidth', 'hugWidth'],
    height: ['heightPx', 'foundHeightPx', 'fillHeight', 'hugHeight'],
    clipContent: ['clipContent'],
    opacity: ['opacity', 'foundOpacity'],
    flexDir: ['flexDir', 'flexGap', 'foundFlexGap', 'justify', 'alignItems'],
    bgImage: ['bgImage', 'bgUrl'],
    tag: ['tag'],
    fills: ['fills'],
    strokes: ['strokes'],
    effects: ['effects'],
    componentProps: ['editProps', 'propKeys'],
  }

  function classifyClassGroup(c: string): string | null {
    const s = stripImportant(c)
    if (s === 'text-left' || s === 'text-center' || s === 'text-right' || s === 'text-justify') return 'textAlign'
    if (s.startsWith('text-[#')) return 'textColor'
    if (/^text-hui-/.test(s)) return 'textColor'
    if (s.startsWith('text-[')) return 'fontSize'
    if (s.startsWith('text-') && TW_FONT_SIZES[s.slice(5)] != null) return 'fontSize'
    if (/^text-(ellipsis|clip|wrap|nowrap|balance|pretty)$/.test(s)) return null
    if (s.startsWith('text-')) return 'textColor'
    if (/^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/.test(s)) return 'fontWeight'
    if (s.startsWith('font-[')) return 'fontFamily'
    if (s.startsWith('leading-')) return 'lineHeight'
    if (s.startsWith('tracking-')) return 'letterSpacing'
    if (/^(p|pt|pr|pb|pl|px|py)-/.test(s)) return 'padding'
    if (/^(m|mt|mr|mb|ml|mx|my)-/.test(s)) return 'margin'
    if (s.startsWith('rounded-') || s === 'rounded') return 'radius'
    if (/^(w|min-w|max-w)-/.test(s)) return 'width'
    if (/^(h|min-h|max-h)-/.test(s)) return 'height'
    if (s.startsWith('overflow-')) return 'clipContent'
    if (s.startsWith('opacity-')) return 'opacity'
    if (s.startsWith('bg-[url')) return 'bgImage'
    if (/^bg-(cover|contain|center|no-repeat|repeat|fixed|bottom|top|left|right)$/.test(s)) return 'bgImage'
    if (s.startsWith('bg-')) return 'bgColor'
    if (s.startsWith('border-')) return 'strokes'
    if (s.startsWith('shadow-[')) return 'effects'
    if (s.startsWith('shadow-') && s !== 'shadow') return 'effects'
    if (s.startsWith('blur-[') || s.startsWith('backdrop-blur-[')) return 'effects'
    if (s === 'flex' || s === 'flex-col' || s === 'flex-row' || s.startsWith('gap-') || s.startsWith('justify-') || s.startsWith('items-')) return 'flexDir'
    return null
  }

  function computeDirtyGroups(): Set<string> | null {
    if (!initialized || !initialSnapshotJson) return null
    let initSnap: Record<string, unknown>
    try { initSnap = JSON.parse(initialSnapshotJson) as Record<string, unknown> } catch { return null }
    const cur = autoSnapshot()
    if (!cur) return null
    const dirty = new Set<string>()
    for (const [name, keys] of Object.entries(SNAPSHOT_GROUPS)) {
      for (const k of keys) {
        if (JSON.stringify(initSnap[k]) !== JSON.stringify((cur as Record<string, unknown>)[k])) { dirty.add(name); break }
      }
    }
    return dirty
  }

  // 取消"填充/适应 宽高"勾选，分两种情况：
  // 1) 该勾选是用户本次会话点选的（打开时未勾选）→ 恢复整组到打开时状态（originalSnapshot），
  //    找回被互斥清掉的另一半及原 px/百分比值。
  // 2) 该勾选打开时就存在（元素原始 class 本来就有 w-full/h-auto 等）→ 恢复是原地踏步，
  //    用户的意图是"移除这个宽/高约束"，此时清空整组而非恢复，否则 signal 不变、不触发提交，
  //    checkbox 与 signal 脱钩，元素样式也回不去。
  // 提交交给 autoSave effect 的 300ms 防抖：恢复后快照与最近提交基线不同会自动提交；
  // 相同则说明 doc 未被改过（如 300ms 内快速勾选又取消），无需提交。旧实现的强制
  // handleConfirm 会与 effect 补排的定时器产生一次空 dirty 的重复提交，已移除。
  function revertGroup(group: 'width' | 'height', box: 'fill' | 'hug') {
    // originalSnapshot 尚未生成（tailwindToCss IPC 还在途，autoSave effect 未初始化）时，
    // 恢复语义不可用（原始值还没解析出来）。此时直接清空整组：signal 与 DOM checkbox
    // 保持一致，初始化完成时 applyCssVariables 会按原始 class 重设这些 signal（与面板
    // "初始化前的编辑被覆盖"的既有行为一致）。若在此 early return，DOM 已取消勾选而
    // signal 不变，二者脱钩，之后的 setFillWidth(true)（值未变）也不会把 DOM 拉回。
    let initSnap: Record<string, unknown> | null = null
    if (originalSnapshotJson) {
      try { initSnap = JSON.parse(originalSnapshotJson) as Record<string, unknown> } catch { initSnap = null }
    }
    if (group === 'width') {
      const origFill = initSnap ? Boolean(initSnap.fillWidth) : false
      const origHug = initSnap ? Boolean(initSnap.hugWidth) : false
      if (box === 'fill' ? origFill : origHug) {
        setEditWidth(''); setEditWidthPx(0); setFoundWidthPx(false)
        setFillWidth(false); setHugWidth(false)
      } else {
        setEditWidth(String(initSnap?.width ?? ''))
        setEditWidthPx(Number(initSnap?.widthPx ?? 0))
        setFoundWidthPx(Boolean(initSnap?.foundWidthPx))
        setFillWidth(origFill)
        setHugWidth(origHug)
      }
    } else {
      const origFill = initSnap ? Boolean(initSnap.fillHeight) : false
      const origHug = initSnap ? Boolean(initSnap.hugHeight) : false
      if (box === 'fill' ? origFill : origHug) {
        setEditHeightPx(0); setFoundHeightPx(false)
        setFillHeight(false); setHugHeight(false)
      } else {
        setEditHeightPx(Number(initSnap?.heightPx ?? 0))
        setFoundHeightPx(Boolean(initSnap?.foundHeightPx))
        setFillHeight(origFill)
        setHugHeight(origHug)
      }
    }
  }

  function buildClassName(dirtyGroups?: Set<string> | null) {
    const parts = parsedClasses.filter(c => {
      const g = classifyClassGroup(c)
      if (g === null) return true
      if (!dirtyGroups) return false
      return !dirtyGroups.has(g)
    })
    const isDirty = (g: string) => !dirtyGroups || dirtyGroups.has(g)
    if (isDirty('fontSize') && foundFontSize()) {
      const twFs = Object.entries(TW_FONT_SIZES).find(([, v]) => v === editFontSize())
      if (twFs) parts.push(`text-${twFs[0]}`)
      else parts.push(`text-[${editFontSize()}px]`)
    }
    if (isDirty('fontWeight') && foundFontWeight()) {
      const twFw = FW_TO_TW[editFontWeight()]
      if (twFw) parts.push(`font-${twFw}`)
    }
    if (isDirty('fontFamily') && editFontFamily()) parts.push(`font-${editFontFamily()}`)
    if (isDirty('lineHeight') && editLineHeight() && editLineHeight() !== 'auto') parts.push(`leading-[${editLineHeight()}]`)
    if (isDirty('letterSpacing') && editLetterSpacing()) parts.push(`tracking-[${editLetterSpacing()}px]`)
    if (isDirty('textAlign') && editAlign()) parts.push(`text-${editAlign()}`)
    if (isDirty('vAlign') && editVAlign()) parts.push(`items-${editVAlign()}`)

    const pv = [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64]
    const pushSpacing = (prefix: string, pairs: [Accessor<number>, string][]) => {
      const vals = pairs.map(([r]) => r())
      const same = new Set(vals).size === 1
      if (same) {
        const v = pairs[0][0]()
        if (!v) return
        parts.push(pv.includes(v) ? `${prefix}-${v / 4}` : `${prefix}-[${v}px]`)
        return
      }
      for (const [r, p] of pairs) {
        const v = r()
        if (!v) continue
        parts.push(pv.includes(v) ? `${p}-${v / 4}` : `${p}-[${v}px]`)
      }
    }
    if (isDirty('padding')) pushSpacing('p', [[editPt, 'pt'], [editPr, 'pr'], [editPb, 'pb'], [editPl, 'pl']])
    if (isDirty('margin')) pushSpacing('m', [[editMt, 'mt'], [editMr, 'mr'], [editMb, 'mb'], [editMl, 'ml']])
    if (isDirty('radius')) {
      if (foundRadiusTl() || foundRadiusTr() || foundRadiusBr() || foundRadiusBl()) {
        if (foundRadiusTl() && editRadiusTl()) parts.push(`rounded-tl-[${editRadiusTl()}px]`)
        if (foundRadiusTr() && editRadiusTr()) parts.push(`rounded-tr-[${editRadiusTr()}px]`)
        if (foundRadiusBr() && editRadiusBr()) parts.push(`rounded-br-[${editRadiusBr()}px]`)
        if (foundRadiusBl() && editRadiusBl()) parts.push(`rounded-bl-[${editRadiusBl()}px]`)
      } else if (foundRadius()) {
        if (editRadius() === 999) parts.push('rounded-full')
        else if (editRadius() === 0) parts.push('rounded-none')
        else {
          const rMap: Record<number, string> = { 2: 'sm', 4: '', 6: 'md', 8: 'lg', 12: 'xl', 16: '2xl', 24: '3xl' }
          if (rMap[editRadius()] !== undefined) parts.push(`rounded${rMap[editRadius()] ? '-' + rMap[editRadius()] : ''}`)
          else parts.push(`rounded-[${editRadius()}px]`)
        }
      }
    }
    if (isDirty('width')) {
      if (fillWidth()) parts.push('w-full')
      else if (hugWidth()) parts.push('w-auto')
      else if (foundWidthPx() && editWidthPx()) parts.push(`w-[${editWidthPx()}px]`)
      else if (editWidth()) {
        if (editWidth() === '100%') parts.push('w-full')
        else if (editWidth() === 'auto') parts.push('w-auto')
        else parts.push(`w-[${editWidth()}]`)
      }
    }
    if (isDirty('height')) {
      if (fillHeight()) parts.push('h-full')
      else if (hugHeight()) parts.push('h-auto')
      else if (foundHeightPx() && editHeightPx()) parts.push(`h-[${editHeightPx()}px]`)
    }
    if (isDirty('clipContent') && clipContent()) parts.push('overflow-hidden')
    if (isDirty('fills')) {
      for (const f of fills) {
        if (!f.visible) continue
        const alpha = f.opacity / 100
        parts.push(alpha < 1 ? `bg-[${f.color}/${f.opacity}]` : `bg-[${f.color}]`)
      }
    }
    if (isDirty('strokes')) {
      for (const s of strokes) {
        if (!s.visible) continue
        if (s.individualOpen) {
          if (s.foundWidthTop && s.widthTop) parts.push(`border-t-[${s.widthTop}px]`)
          if (s.foundWidthRight && s.widthRight) parts.push(`border-r-[${s.widthRight}px]`)
          if (s.foundWidthBottom && s.widthBottom) parts.push(`border-b-[${s.widthBottom}px]`)
          if (s.foundWidthLeft && s.widthLeft) parts.push(`border-l-[${s.widthLeft}px]`)
        } else if (s.foundWidth && s.width) {
          parts.push(`border-[${s.width}px]`)
        }
        parts.push(`border-[${s.color}]`)
        parts.push('border-solid')
      }
    }
    if (isDirty('effects')) {
      for (const e of effects) {
        if (!e.visible) continue
        if (e.type === 'drop-shadow') {
          const token = matchShadowToken(e)
          if (token) {
            parts.push(`shadow-${token}`)
          } else {
            const r = Math.round(e.opacity * 2.55)
            const a = r.toString(16).padStart(2, '0')
            const c = e.color + a
            const b = e.foundBlur && e.blur ? `${e.blur}px` : '0'
            const x = e.foundOffsetX ? `${e.offsetX}px` : '0'
            const y = e.foundOffsetY ? `${e.offsetY}px` : '0'
            parts.push(`shadow-[${x}_${y}_${b}_${c}]`)
          }
        } else if (e.type === 'layer-blur') {
          if (e.foundLayerBlur && e.layerBlur) parts.push(`blur-[${e.layerBlur}px]`)
        } else if (e.type === 'background-blur') {
          if (e.foundBgBlur && e.bgBlur) parts.push(`backdrop-blur-[${e.bgBlur}px]`)
        }
      }
    }
    if (isDirty('opacity') && foundOpacity() && editOpacity() !== 100) parts.push(`opacity-[${editOpacity() / 100}]`)
    if (isDirty('flexDir')) {
      if (editFlexDir() === 'col') parts.push('flex', 'flex-col')
      else if (editFlexDir() === 'row') parts.push('flex', 'flex-row')
      const j = editJustify()
      if (editFlexGap() && j !== 'between' && j !== 'around') {
        const gv = editFlexGap()
        parts.push(pv.includes(gv) ? `gap-${gv / 4}` : `gap-[${gv}px]`)
      }
      if (j) parts.push(`justify-${j}`)
      if (editAlignItems()) parts.push(`items-${editAlignItems()}`)
    }
    return parts.join(' ')
  }

  function applyCssVariables(vars: Record<string, string>, rawCls: string, parsed: Record<string, unknown>) {
    const px = (v: string) => {
      if (typeof v !== 'string') return Number(v) || 0
      if (v.endsWith('rem')) return parseFloat(v) * 16
      return parseFloat(v) || 0
    }

    const v = vars

    if (v.fontSize) { setEditFontSize(px(v.fontSize)); setFoundFontSize(true) }
    if (v.fontWeight) { setEditFontWeight(px(v.fontWeight)); setFoundFontWeight(true) }
    if (v.fontFamily) setEditFontFamily(v.fontFamily)
    if (v.textAlign) setEditAlign(v.textAlign)
    if (v.lineHeight) setEditLineHeight(v.lineHeight === 'normal' ? 'auto' : v.lineHeight)
    if (v.letterSpacing) {
      const ls = String(v.letterSpacing)
      const n = parseFloat(ls)
      if (!isNaN(n)) setEditLetterSpacing(ls.endsWith('em') || ls.endsWith('rem') ? Math.round(n * 16 * 100) / 100 : n)
    }

    if (v.padding) {
      const parts = String(v.padding).split(/\s+/)
      if (parts.length === 1) {
        const val = px(parts[0])
        setEditPt(val); setEditPr(val); setEditPb(val); setEditPl(val)
        setFoundPt(true); setFoundPr(true); setFoundPb(true); setFoundPl(true)
        setPaddingMode('all')
      } else if (parts.length === 2) {
        setEditPt(px(parts[0])); setEditPb(px(parts[0]))
        setEditPr(px(parts[1])); setEditPl(px(parts[1]))
        setFoundPt(true); setFoundPb(true); setFoundPr(true); setFoundPl(true)
        setPaddingMode('hv')
      } else if (parts.length === 4) {
        setEditPt(px(parts[0])); setEditPr(px(parts[1])); setEditPb(px(parts[2])); setEditPl(px(parts[3]))
        setFoundPt(true); setFoundPr(true); setFoundPb(true); setFoundPl(true)
        setPaddingMode('trbl')
      }
    } else {
      if (v.paddingTop) { setEditPt(px(v.paddingTop)); setFoundPt(true) }
      if (v.paddingRight) { setEditPr(px(v.paddingRight)); setFoundPr(true) }
      if (v.paddingBottom) { setEditPb(px(v.paddingBottom)); setFoundPb(true) }
      if (v.paddingLeft) { setEditPl(px(v.paddingLeft)); setFoundPl(true) }
      if (v.paddingTop || v.paddingRight || v.paddingBottom || v.paddingLeft) {
        setPaddingMode('trbl')
      }
    }

    if (v.margin) {
      const parts = String(v.margin).split(/\s+/)
      if (parts.length === 1) {
        const val = px(parts[0])
        setEditMt(val); setEditMr(val); setEditMb(val); setEditMl(val)
        setFoundMt(true); setFoundMr(true); setFoundMb(true); setFoundMl(true)
        setMarginMode('all')
      } else if (parts.length === 2) {
        setEditMt(px(parts[0])); setEditMb(px(parts[0]))
        setEditMr(px(parts[1])); setEditMl(px(parts[1]))
        setFoundMt(true); setFoundMb(true); setFoundMr(true); setFoundMl(true)
        setMarginMode('hv')
      } else if (parts.length === 4) {
        setEditMt(px(parts[0])); setEditMr(px(parts[1])); setEditMb(px(parts[2])); setEditMl(px(parts[3]))
        setFoundMt(true); setFoundMr(true); setFoundMb(true); setFoundMl(true)
        setMarginMode('trbl')
      }
    } else {
      if (v.marginTop) { setEditMt(px(v.marginTop)); setFoundMt(true) }
      if (v.marginRight) { setEditMr(px(v.marginRight)); setFoundMr(true) }
      if (v.marginBottom) { setEditMb(px(v.marginBottom)); setFoundMb(true) }
      if (v.marginLeft) { setEditMl(px(v.marginLeft)); setFoundMl(true) }
      if (v.marginTop || v.marginRight || v.marginBottom || v.marginLeft) {
        setMarginMode('trbl')
      }
    }

    if (v.borderRadius) { setEditRadius(px(v.borderRadius)); setFoundRadius(true) }
    if (v.borderTopLeftRadius) { setEditRadiusTl(px(v.borderTopLeftRadius)); setFoundRadiusTl(true) }
    if (v.borderTopRightRadius) { setEditRadiusTr(px(v.borderTopRightRadius)); setFoundRadiusTr(true) }
    if (v.borderBottomRightRadius) { setEditRadiusBr(px(v.borderBottomRightRadius)); setFoundRadiusBr(true) }
    if (v.borderBottomLeftRadius) { setEditRadiusBl(px(v.borderBottomLeftRadius)); setFoundRadiusBl(true) }

    if (v.width) {
      const w = v.width
      if (w === '100%') { setFillWidth(true); setEditWidthPx(0); setFoundWidthPx(false) }
      else if (w === 'auto' || w === 'fit-content' || w === 'max-content') { setHugWidth(true); setEditWidthPx(0); setFoundWidthPx(false) }
      else if (w.endsWith('%')) { setEditWidth(w); setEditWidthPx(0); setFoundWidthPx(false) }
      else { setEditWidthPx(px(w)); setFoundWidthPx(true); setEditWidth(w) }
    }
    if (v.height) {
      const h = v.height
      if (h === '100%') setFillHeight(true)
      else if (h === 'auto' || h === 'fit-content') setHugHeight(true)
      else if (h.endsWith('%')) { setEditHeightPx(0); setFoundHeightPx(false) }
      else { setEditHeightPx(px(h)); setFoundHeightPx(true) }
    }
    if (v.overflow === 'hidden') setClipContent(true)

    if (v.opacity) { setEditOpacity(Math.round(parseFloat(v.opacity) * 100)); setFoundOpacity(true) }

    if (v.display === 'flex') {
      if (v.flexDirection === 'column' || v.flexDirection === 'col') setEditFlexDir('col')
      else setEditFlexDir('row')
    }
    if (v.gap) { setEditFlexGap(px(v.gap)); setFoundFlexGap(true) }
    if (v.justifyContent) {
      const j = v.justifyContent as string
      const m: Record<string, string> = { 'flex-start': 'start', 'flex-end': 'end', 'space-between': 'between', 'space-around': 'around' }
      setEditJustify(m[j] ?? j)
    }
    if (v.alignItems) {
      const a = v.alignItems as string
      const m: Record<string, string> = { 'flex-start': 'start', 'flex-end': 'end' }
      setEditAlignItems(m[a] ?? a)
      setEditVAlign(m[a] ?? a)
    }

    if (v.color) {
      const c = String(v.color)
      if (c.startsWith('#') || c.startsWith('rgb')) {
        const hex = toHex(c)
        setEditTextColor(hex)
        const m = rawCls.match(/\btext-(hui-\S+)\b/)
        const named = m && TEXT_COLOR_TOKENS.find(t => t.name === m[1]) ? m[1] : null
        setTextColorToken(named ?? matchTokenHex(hex, TEXT_COLOR_TOKENS))
      }
    }
    if (v.backgroundColor) {
      const c = String(v.backgroundColor)
      if (c.startsWith('#') || c.startsWith('rgb')) {
        const hex = toHex(c)
        setEditBgColor(hex)
        const m = rawCls.match(/\bbg-(hui-\S+)\b/)
        const named = m && BG_COLOR_TOKENS.find(t => t.name === m[1]) ? m[1] : null
        setBgColorToken(named ?? matchTokenHex(hex, BG_COLOR_TOKENS))
      }
    }
    if (v.backgroundImage) {
      const m = String(v.backgroundImage).match(/url\(['"]?([^'"()]+)['"]?\)/)
      if (m) setEditBgUrl(m[1])
    }

    setFills([])
    setStrokes([])
    setEffects([])

    if (v.backgroundColor && v.backgroundColor !== 'transparent') {
      setFills([{ id: ++fillIdCounter, color: toHex(v.backgroundColor), opacity: 100, visible: true }])
    }

    if (v.borderColor) {
      const sw = v.borderWidth ? px(v.borderWidth) : 0
      const hasTop = !!v.borderTopWidth; const hasRight = !!v.borderRightWidth
      const hasBottom = !!v.borderBottomWidth; const hasLeft = !!v.borderLeftWidth
      const hasIndiv = hasTop || hasRight || hasBottom || hasLeft
      const s: typeof strokes[number] = {
        id: ++strokeIdCounter, color: toHex(v.borderColor), visible: true, position: 'center',
        width: sw, widthTop: 0, widthRight: 0, widthBottom: 0, widthLeft: 0,
        foundWidth: !!v.borderWidth, foundWidthTop: false, foundWidthRight: false, foundWidthBottom: false, foundWidthLeft: false,
        individualOpen: hasIndiv,
      }
      if (hasTop) { s.widthTop = px(v.borderTopWidth); s.foundWidthTop = true }
      if (hasRight) { s.widthRight = px(v.borderRightWidth); s.foundWidthRight = true }
      if (hasBottom) { s.widthBottom = px(v.borderBottomWidth); s.foundWidthBottom = true }
      if (hasLeft) { s.widthLeft = px(v.borderLeftWidth); s.foundWidthLeft = true }
      setStrokes([s])
    }

    if (v.boxShadow && v.boxShadow !== 'none') {
      const shadows = splitCssList(String(v.boxShadow))
      for (const shadow of shadows) {
        const parsed = parseSingleShadow(shadow)
        if (!parsed) continue
        const rgbaMatch = parsed.color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/)
        let opacity = 100
        let hexColor = parsed.color
        if (rgbaMatch) {
          opacity = Math.round(Number(rgbaMatch[4] ?? 1) * 100)
          hexColor = `#${Number(rgbaMatch[1]).toString(16).padStart(2, '0')}${Number(rgbaMatch[2]).toString(16).padStart(2, '0')}${Number(rgbaMatch[3]).toString(16).padStart(2, '0')}`
        } else if (parsed.color.length === 5 || parsed.color.length === 9) {
          const alphaHex = parsed.color.length === 5 ? parsed.color[4] + parsed.color[4] : parsed.color.slice(7, 9)
          opacity = Math.round((parseInt(alphaHex, 16) / 255) * 100)
        }
        if (parsed.offsetX === 0 && parsed.offsetY === 0 && parsed.blur === 0 && opacity === 0) continue
        setEffects([...effects, {
          id: ++effectIdCounter, type: 'drop-shadow', visible: true, expanded: false,
          color: hexColor, opacity, blur: parsed.blur, offsetX: parsed.offsetX, offsetY: parsed.offsetY,
          foundBlur: parsed.blur > 0, foundOffsetX: parsed.offsetX !== 0, foundOffsetY: parsed.offsetY !== 0,
          layerBlur: 0, foundLayerBlur: false, bgBlur: 0, foundBgBlur: false,
        }])
      }
    }
    if (v.filter) {
      const bm = String(v.filter).match(/blur\((\d+)px\)/)
      if (bm) {
        setEffects([...effects, {
          id: ++effectIdCounter, type: 'layer-blur', visible: true, expanded: false,
          color: '#000000', opacity: 100, blur: 0, offsetX: 0, offsetY: 0,
          foundBlur: false, foundOffsetX: false, foundOffsetY: false,
          layerBlur: Number(bm[1]), foundLayerBlur: true, bgBlur: 0, foundBgBlur: false,
        }])
      }
    }
    if (v.backdropFilter) {
      const bm = String(v.backdropFilter).match(/blur\((\d+)px\)/)
      if (bm) {
        setEffects([...effects, {
          id: ++effectIdCounter, type: 'background-blur', visible: true, expanded: false,
          color: '#000000', opacity: 100, blur: 0, offsetX: 0, offsetY: 0,
          foundBlur: false, foundOffsetX: false, foundOffsetY: false,
          layerBlur: 0, foundLayerBlur: false, bgBlur: Number(bm[1]), foundBgBlur: true,
        }])
      }
    }

    if (!v.backgroundColor || v.backgroundColor === 'transparent') {
      for (const f of parseFillsFromRawCls(rawCls)) {
        setFills([...fills, { id: ++fillIdCounter, ...f }])
      }
    }
    if (!v.borderColor) {
      for (const s of parseStrokesFromRawCls(rawCls)) {
        setStrokes([...strokes, { id: ++strokeIdCounter, ...s }])
      }
    }
    for (const e of parseEffectsFromRawCls(rawCls, {
      shadow: !!(v.boxShadow && v.boxShadow !== 'none'),
      blur: !!v.filter,
      bgBlur: !!v.backdropFilter,
    })) {
      setEffects([...effects, { id: ++effectIdCounter, ...e }])
    }

    setEditText(isStateBoundValue(parsed.value) ? '' : (parsed.value ?? '').toString())
    const bgUrl = v.backgroundImage ? '' : (parsed.backgroundImage || '').toString()
    if (bgUrl) {
      setEditBgUrl(bgUrl === 'none' ? '' : bgUrl)
      initialBgUrl = editBgUrl()
    } else if (v.backgroundImage) {
      initialBgUrl = editBgUrl()
    }

    syncComponentProps(parsed)

    const recognizedKeys = new Set([
      'font-size', 'font-weight', 'font-family', 'text-align', 'line-height', 'letter-spacing',
      'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
      'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
      'border-radius', 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
      'width', 'height', 'overflow', 'opacity',
      'display', 'flex-direction', 'gap', 'justify-content', 'align-items',
      'color', 'background-color', 'background-image',
      'border-color', 'border-width', 'border-style', 'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
      'box-shadow', 'filter', 'backdrop-filter',
    ])
    preservedCssVars = {}
    for (const [key, value] of Object.entries(baseCssVars)) {
      if (!recognizedKeys.has(key)) preservedCssVars[key] = value
    }
  }

  function applyParseClassFallback(rawCls: string, parsed: Record<string, unknown>) {
    const clsInfo = doParseClass(rawCls)

    setEditText(isStateBoundValue(parsed.value) ? '' : (parsed.value ?? '').toString())
    setEditFontSize(clsInfo.fontSize); setFoundFontSize(clsInfo.foundFontSize)
    setEditFontWeight(clsInfo.fontWeight); setFoundFontWeight(clsInfo.foundFontWeight)
    setEditAlign(clsInfo.textAlign)
    setEditFontFamily(clsInfo.fontFamily)
    setEditLineHeight(clsInfo.lineHeight)
    setEditLetterSpacing(clsInfo.letterSpacing)
    setEditVAlign(clsInfo.vAlign)

    const tcMatch = rawCls.match(/\btext-\[#([a-fA-F0-9]{3,8})\]/)
    const tcTokenMatch = rawCls.match(/\btext-(hui-\S+)\b/)
    if (tcTokenMatch) {
      const token = TEXT_COLOR_TOKENS.find(t => t.name === tcTokenMatch[1])
      if (token) setEditTextColor(token.color)
      setTextColorToken(tcTokenMatch[1])
    } else {
      const hex = tcMatch ? '#' + tcMatch[1] : ''
      setEditTextColor(hex)
      setTextColorToken(matchTokenHex(hex, TEXT_COLOR_TOKENS))
    }
    const bgcMatch = rawCls.match(/\bbg-\[#([a-fA-F0-9]{3,8})\]/)
    const bgcTokenMatch = rawCls.match(/\bbg-(hui-\S+)\b/)
    if (bgcTokenMatch) {
      const token = BG_COLOR_TOKENS.find(t => t.name === bgcTokenMatch[1])
      if (token) setEditBgColor(token.color)
      setBgColorToken(bgcTokenMatch[1])
    } else {
      const hex = bgcMatch ? '#' + bgcMatch[1] : toHex((parsed.backgroundColor || parsed.background || '').toString())
      setEditBgColor(hex)
      setBgColorToken(matchTokenHex(hex, BG_COLOR_TOKENS))
    }

    const bgUrlMatch = rawCls.match(/\bbg-\[url\(\/history\/([^)]+)\)\]/)
    const bgUrl = bgUrlMatch ? '/history/' + bgUrlMatch[1] : (parsed.backgroundImage || '').toString()
    setEditBgUrl(bgUrl === 'none' ? '' : bgUrl)
    initialBgUrl = editBgUrl()

    setEditPt(clsInfo.pt); setFoundPt(clsInfo.foundPt)
    setEditPr(clsInfo.pr); setFoundPr(clsInfo.foundPr)
    setEditPb(clsInfo.pb); setFoundPb(clsInfo.foundPb)
    setEditPl(clsInfo.pl); setFoundPl(clsInfo.foundPl)
    if (clsInfo.foundPt && clsInfo.foundPr && clsInfo.foundPb && clsInfo.foundPl) {
      if (clsInfo.pt === clsInfo.pr && clsInfo.pt === clsInfo.pb && clsInfo.pt === clsInfo.pl) setPaddingMode('all')
      else setPaddingMode('trbl')
    }
    setEditMt(clsInfo.mt); setFoundMt(clsInfo.foundMt)
    setEditMr(clsInfo.mr); setFoundMr(clsInfo.foundMr)
    setEditMb(clsInfo.mb); setFoundMb(clsInfo.foundMb)
    setEditMl(clsInfo.ml); setFoundMl(clsInfo.foundMl)
    if (clsInfo.foundMt && clsInfo.foundMr && clsInfo.foundMb && clsInfo.foundMl) {
      if (clsInfo.mt === clsInfo.mr && clsInfo.mt === clsInfo.mb && clsInfo.mt === clsInfo.ml) setMarginMode('all')
      else setMarginMode('trbl')
    }
    setEditRadius(clsInfo.borderRadius); setFoundRadius(clsInfo.foundRadius)
    setEditWidth(clsInfo.width)
    setEditWidthPx(clsInfo.widthPx); setFoundWidthPx(clsInfo.foundWidthPx)
    setEditHeightPx(clsInfo.heightPx); setFoundHeightPx(clsInfo.foundHeightPx)
    setFillWidth(clsInfo.fillWidth)
    setFillHeight(clsInfo.fillHeight)
    setHugWidth(clsInfo.hugWidth)
    setHugHeight(clsInfo.hugHeight)
    setClipContent(clsInfo.clipContent)
    setEditOpacity(clsInfo.opacity); setFoundOpacity(clsInfo.foundOpacity)
    setEditRadiusTl(clsInfo.radiusTl); setFoundRadiusTl(clsInfo.foundRadiusTl)
    setEditRadiusTr(clsInfo.radiusTr); setFoundRadiusTr(clsInfo.foundRadiusTr)
    setEditRadiusBr(clsInfo.radiusBr); setFoundRadiusBr(clsInfo.foundRadiusBr)
    setEditRadiusBl(clsInfo.radiusBl); setFoundRadiusBl(clsInfo.foundRadiusBl)
    setEditFlexDir(clsInfo.flexDir)
    setEditFlexGap(clsInfo.flexGap); setFoundFlexGap(clsInfo.foundFlexGap)
    setEditJustify(clsInfo.flexJustify || '')
    setEditAlignItems(clsInfo.flexAlignItems || '')
    setEditBgImage(null)
    setEditTag('')

    setFills([])
    setStrokes([])
    setEffects([])
    for (const f of parseFillsFromRawCls(rawCls)) {
      setFills([...fills, { id: ++fillIdCounter, ...f }])
    }
    for (const s of parseStrokesFromRawCls(rawCls)) {
      setStrokes([...strokes, { id: ++strokeIdCounter, ...s }])
    }
    for (const e of parseEffectsFromRawCls(rawCls, {})) {
      setEffects([...effects, { id: ++effectIdCounter, ...e }])
    }

    syncComponentProps(parsed)
  }

  function syncComponentProps(parsed: Record<string, unknown>) {
    setRawProps(reconcile(parsed as Record<string, string>))
    const defKeys = COMPONENT_PROPS[props.componentType] || []
    const allKeys = [...new Set([...defKeys, ...Object.keys(parsed)])].filter(k => {
      if (k.startsWith('__bind_') || k === 'inlineCollapsed' || k === 'preview' || k === 'url' || k === 'items' || k === 'open' || k === 'footer') return false
      if (isIconExtraKey(k)) return false
      const v = parsed[k]
      if (v == null) return true
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return true
      if (isStateBoundValue(v)) return true
      return false
    })
    setPropKeys(allKeys)
    // 图标扩展键不展示为属性行，但需写入 editProps（弹窗重开回显 Url/Size/Style/Color、触发器预览 Url）
    for (const k of Object.keys(parsed)) {
      if (!isIconExtraKey(k)) continue
      const v = parsed[k]
      if (v == null || isStateBoundValue(v)) continue
      // 自定义图标渲染端把 name 的 Src 参数存为元素 prop "src"（见透传），读回时归位到 nameSrc 供触发器/弹窗回显使用
      setEditProps(k === 'src' && ICON_PICKER_PROP_KEYS.has(`${props.componentType}.name`) ? 'nameSrc' : k, v.toString())
    }
    for (const k of allKeys) {
      const parsedVal = parsed[k]
      const raw = isStateBoundValue(parsedVal) ? '' : (parsedVal ?? '').toString()
      const opts = getEnumOptions(k)
      let def = ENUM_DEFAULTS[`${props.componentType}.${k}`]
      if (!def && opts.some(o => o.value === 'default')) def = 'default'
      if (!def && k === 'size' && opts.some(o => o.value === 'medium')) def = 'medium'
      if (!def) def = opts[0]?.value ?? ''
      setEditProps(k, raw || def)
    }
    if (props.componentType === 'Menu') {
      const itemsVal = parsed.items
      const openKeysVal = Array.isArray(parsed.openKeys) ? parsed.openKeys as unknown[] : []
      const selectedKeysVal = Array.isArray(parsed.selectedKeys) ? parsed.selectedKeys as unknown[] : []
      const hasKey = (arr: unknown[], k: unknown) => arr.some(x => String(x) === String(k))
      setMenuTree(Array.isArray(itemsVal) ? (itemsVal as unknown[]).map((it) => {
        const o = it as Record<string, unknown>
        const node: MenuNode = {
          id: ++menuNodeIdCounter,
          key: o?.key,
          title: String(o?.title ?? ''),
          icon: String(o?.icon ?? ''),
          expanded: hasKey(openKeysVal, o?.key),
          selected: hasKey(selectedKeysVal, o?.key),
          raw: o,
        }
        if (Array.isArray(o?.children)) {
          node.children = (o.children as unknown[]).map((ch) => {
            const c = ch as Record<string, unknown>
            return {
              id: ++menuNodeIdCounter,
              key: c?.key,
              title: String(c?.title ?? ''),
              icon: String(c?.icon ?? ''),
              expanded: false,
              selected: hasKey(selectedKeysVal, c?.key),
              raw: c,
            } as MenuNode
          })
        }
        return node
      }) : [])
    }
    if (props.componentType === 'Table') {
      const colsVal = parsed.columns
      setTableColumns(Array.isArray(colsVal) ? (colsVal as unknown[]).map((it) => {
        const c = it as Record<string, unknown>
        return {
          id: ++tableColIdCounter,
          title: String(c?.title ?? ''),
          dataIndex: String(c?.dataIndex ?? ''),
          align: String(c?.align ?? ''),
          width: c?.width == null ? '' : String(c.width),
          minWidth: c?.minWidth == null ? '' : String(c.minWidth),
          sort: !!c?.sort,
          raw: c,
        } as TableColumn
      }) : [])
      const dsVal = parsed.dataSource
      setTableData(Array.isArray(dsVal) ? (dsVal as unknown[]).map((it) => ({
        id: ++tableDataIdCounter,
        row: (it && typeof it === 'object' ? it : {}) as Record<string, unknown>,
      })) : [])
    }
  }

  const [ready, setReady] = createSignal(false)
  let apiCalled = false
  let autoUpdateTimer: ReturnType<typeof setTimeout> | undefined
  let initialized = false
  let confirmInFlight = false
  let confirmAgain = false
  let editGeneration = 0
  let initializedForElement = ''
  let lastSubmittedClassName = ''
  /** 最近一次提交时的快照（脏组检测基线，每次 handleConfirm 后推进） */
  let initialSnapshotJson = ''
  /** 打开面板那一刻的快照（永不推进），revertGroup 取消勾选时恢复到它 */
  let originalSnapshotJson = ''

  function resetEditorSignals() {
    setEditFontSize(14); setFoundFontSize(false)
    setEditFontWeight(400); setFoundFontWeight(false)
    setEditAlign(''); setEditFontFamily(''); setEditLineHeight(''); setEditLetterSpacing(0)
    setEditVAlign('');     setEditTextColor(''); setEditBgColor('')
    setEditBgUrl('');      initialBgUrl = ''
    setTextColorToken(null); setBgColorToken(null)
    setEditPt(0); setFoundPt(false); setEditPr(0); setFoundPr(false)
    setEditPb(0); setFoundPb(false); setEditPl(0); setFoundPl(false)
    setEditMt(0); setFoundMt(false); setEditMr(0); setFoundMr(false)
    setEditMb(0); setFoundMb(false); setEditMl(0); setFoundMl(false)
    setEditRadius(0); setFoundRadius(false)
    setEditRadiusTl(0); setFoundRadiusTl(false); setEditRadiusTr(0); setFoundRadiusTr(false)
    setEditRadiusBr(0); setFoundRadiusBr(false); setEditRadiusBl(0); setFoundRadiusBl(false)
    setEditWidth(''); setEditWidthPx(0); setFoundWidthPx(false)
    setEditHeightPx(0); setFoundHeightPx(false)
    setFillWidth(false); setFillHeight(false); setHugWidth(false); setHugHeight(false)
    setClipContent(false)
    setEditOpacity(100); setFoundOpacity(false)
    setEditFlexDir(''); setEditFlexGap(0); setFoundFlexGap(false)
    setEditJustify(''); setEditAlignItems('')
    setPaddingMode('all'); setMarginMode('all'); setCornerOpen(false)
    setFills([])
    setStrokes([])
    setEffects([])
    setMenuTree([])
    setTableColumns([])
    setTableData([])
    setDirtyPropKeys(reconcile({}))
    preservedCssVars = {}
  }

  createEffect(() => {
    if (!props.show) {
      setReady(false)
      apiCalled = false
      initialized = false
      confirmInFlight = false
      confirmAgain = false
      initializedForElement = ''
      lastSubmittedClassName = ''
      initialSnapshotJson = ''
      originalSnapshotJson = ''
      clearTimeout(autoUpdateTimer)
      return
    }
    const eid = props.elementId
    let parsed: Record<string, unknown> = {}
    try { parsed = JSON.parse(props.elementProps || '{}') } catch { /* ignore */ }
    const parsedClassName = isStateBoundValue(parsed.className) ? '' : (parsed.className as string) || ''
    const rawCls = parsedClassName || props.currentClass || ''
    const allClasses = rawCls.split(/\s+/).filter(Boolean)
    parsedClasses = allClasses.filter(c => !stripImportant(c).startsWith('el-')).map(stripImportant)
    importantSet = new Set(
      allClasses.filter(c => hasImportant(c) && !stripImportant(c).startsWith('el-')).map(stripImportant)
    )
    const cleanCls = parsedClasses.join(' ')

    octoLog("[PropertyEditor] open, original className:", rawCls, "domPickerClass:", props.currentClass)

    logStartSession(`quick-modify-${props.elementId}`, `修改元素 ${props.elementId} [${props.componentType}]`)

    if (!apiCalled || initializedForElement !== eid) {
      apiCalled = true
      initializedForElement = eid
      editGeneration++
      resetEditorSignals()
      setInitialPos('right', 5)
      setInitialPos('top', 50)
      setDragOffset({ x: 0, y: 0 })
      setEditBgImage(null)
      setEditTag('')

      const desktopApi = (window as unknown as { api?: { tailwindToCss?: (className: string) => Promise<Record<string, string>> } }).api
      const api = desktopApi?.tailwindToCss
      if (api) {
        const baseCls = cleanCls.split(/\s+/).filter((c: string) => c.includes('[') || !c.includes(':')).join(' ')
        logAgentCall('tailwindToCss', props.elementId, rawCls, null)
        api(baseCls).then(cssVars => {
          logStartSession(`quick-modify-${props.elementId}`, `修改元素 ${props.elementId} [${props.componentType}]`)
          octoLog("[PropertyEditor] tailwind css vars:", cssVars)
          logAgentCall('tailwindToCss', props.elementId, rawCls, cssVars)
          if (cssVars && Object.keys(cssVars).length > 0) {
            baseCssVars = normalizeCssKeys(cssVars)
            applyCssVariables(cssVars, rawCls, parsed)
          } else {
            octoLog("[PropertyEditor] fallback: api returned empty, using parseClass")
            applyParseClassFallback(rawCls, parsed)
            baseCssVars = buildCssObject()
          }
          if (!editBgColor()) {
            const f = fills.find(x => x.visible)
            if (f) { setEditBgColor(toHex(f.color)); setBgColorToken(matchTokenHex(toHex(f.color), BG_COLOR_TOKENS)) }
          }
          setDragOffset({ x: 0, y: 0 })
          initialEffectsJson = effectsSignature(effects)
          setReady(true)
        })
      } else {
        octoLog("[PropertyEditor] fallback: no tailwindToCss api, using parseClass")
        applyParseClassFallback(rawCls, parsed)
        baseCssVars = buildCssObject()
        if (!editBgColor()) {
          const f = fills.find(x => x.visible)
          if (f) setEditBgColor(f.color)
        }
        setDragOffset({ x: 0, y: 0 })
        initialEffectsJson = effectsSignature(effects)
        setReady(true)
      }
    }
  })

  createEffect(() => {
    if (props.show) {
      requestAnimationFrame(() => {
        updateDims()
        setInitialPos(calcInitPos())
        setMaxPopupH(computeMaxPopupH())
      })
    }
  })

  createEffect(() => {
    if (!props.show) return
    const recalc = () => setMaxPopupH(computeMaxPopupH())
    recalc()
    window.addEventListener('resize', recalc)
    onCleanup(() => window.removeEventListener('resize', recalc))
  })

  function onWindowClick(e: MouseEvent) {
    if ((e.target as HTMLElement).closest('.padding-dropdown-area')) return
    if ((e.target as HTMLElement).closest('.margin-dropdown-area')) return
    setPaddingOpen(false)
    setMarginOpen(false)
  }

  createEffect(() => {
    if (paddingOpen() || marginOpen()) {
      window.addEventListener('click', onWindowClick)
    } else {
      window.removeEventListener('click', onWindowClick)
    }
  })
  onCleanup(() => window.removeEventListener('click', onWindowClick))

  onCleanup(() => clearTimeout(autoUpdateTimer))

  createEffect(() => {
    if (!menuPanelOpen()) return
    const handler = (ev: MouseEvent) => {
      const t = ev.target as HTMLElement
      if (menuPanelRef?.contains(t)) return
      /** 图标弹窗经 Portal 挂在 body 下（不在面板 DOM 内），其内部点击不算"面板外"；
       *  其下拉列表（data-custom-select-list）同理，否则点菜单项图标弹窗会把整个编辑菜单关掉 */
      if (t?.closest?.('[data-icon-picker-popup]')) return
      if (t?.closest?.('[data-custom-select-list]')) return
      setMenuPanelOpen(false)
    }
    document.addEventListener('mousedown', handler)
    onCleanup(() => document.removeEventListener('mousedown', handler))
  })

  createEffect(() => {
    if (!tablePanelOpen()) return
    const handler = (ev: MouseEvent) => {
      if (tablePanelRef && !tablePanelRef.contains(ev.target as Node)) setTablePanelOpen(false)
    }
    document.addEventListener('mousedown', handler)
    onCleanup(() => document.removeEventListener('mousedown', handler))
  })

  createEffect(() => {
    if (!dataPanelOpen()) return
    const handler = (ev: MouseEvent) => {
      if (dataPanelRef && !dataPanelRef.contains(ev.target as Node)) setDataPanelOpen(false)
    }
    document.addEventListener('mousedown', handler)
    onCleanup(() => document.removeEventListener('mousedown', handler))
  })

  const autoSnapshot = createMemo(() => {
    if (!props.show) return null
    return {
      text: editText(),
      fontSize: editFontSize(), foundFontSize: foundFontSize(),
      fontWeight: editFontWeight(), foundFontWeight: foundFontWeight(),
      textAlign: editAlign(),
      fontFamily: editFontFamily(),
      lineHeight: editLineHeight(),
      letterSpacing: editLetterSpacing(),
      vAlign: editVAlign(),
      textColor: editTextColor(),
      textColorToken: textColorToken(),
      bgColor: editBgColor(),
      bgColorToken: bgColorToken(),
      pt: editPt(), foundPt: foundPt(),
      pr: editPr(), foundPr: foundPr(),
      pb: editPb(), foundPb: foundPb(),
      pl: editPl(), foundPl: foundPl(),
      mt: editMt(), foundMt: foundMt(),
      mr: editMr(), foundMr: foundMr(),
      mb: editMb(), foundMb: foundMb(),
      ml: editMl(), foundMl: foundMl(),
      radius: editRadius(), foundRadius: foundRadius(),
      width: editWidth(),
      widthPx: editWidthPx(), foundWidthPx: foundWidthPx(),
      heightPx: editHeightPx(), foundHeightPx: foundHeightPx(),
      fillWidth: fillWidth(), fillHeight: fillHeight(),
      hugWidth: hugWidth(), hugHeight: hugHeight(),
      clipContent: clipContent(),
      opacity: editOpacity(), foundOpacity: foundOpacity(),
      radiusTl: editRadiusTl(), foundRadiusTl: foundRadiusTl(),
      radiusTr: editRadiusTr(), foundRadiusTr: foundRadiusTr(),
      radiusBr: editRadiusBr(), foundRadiusBr: foundRadiusBr(),
      radiusBl: editRadiusBl(), foundRadiusBl: foundRadiusBl(),
      flexDir: editFlexDir(),
      flexGap: editFlexGap(), foundFlexGap: foundFlexGap(),
      justify: editJustify(),
      alignItems: editAlignItems(),
      paddingMode: paddingMode(),
      marginMode: marginMode(),
      bgImage: editBgImage(),
      bgUrl: editBgUrl(),
      tag: editTag(),
      fills: fills.map(f => `${f.id}:${f.color}:${f.opacity}:${f.visible}`),
      strokes: strokes.map(s => `${s.id}:${s.color}:${s.visible}:${s.width}:${s.position}:${s.individualOpen}:${s.widthTop}:${s.widthRight}:${s.widthBottom}:${s.widthLeft}`),
      effects: effectsSignature(effects),
      menuTree: JSON.stringify(menuTree),
      menuErrCount: menuErrors().filter(e => e.type === 'error').length,
      tableColumns: JSON.stringify(tableColumns),
      tableErrCount: tableErrors().length,
      tableData: JSON.stringify(tableData.map(r => r.row)),
      editProps: JSON.stringify(editProps),
      propKeys: JSON.stringify(propKeys()),
    }
  })

  createEffect(() => {
    const snap = autoSnapshot()
    if (!ready()) return
    if (!initialized) {
      initialized = true
      originalSnapshotJson = JSON.stringify(snap)
      initialSnapshotJson = originalSnapshotJson
      return
    }
    // 先清掉上一次排程的提交：快速勾选又取消（<300ms）时快照回到基线，
    // 之前排程的提交不应再触发。
    clearTimeout(autoUpdateTimer)
    if (JSON.stringify(snap) === initialSnapshotJson) return
    // 300ms 防抖：拖拽实时预览用（mousemove 高频需合并）。键盘输入由 DragInput 的
    // onBlur/Enter 触发 setValue，这里同样 300ms 防抖合并连续多字段编辑。
    autoUpdateTimer = setTimeout(() => {
      // 触发时二次校验：等待期间快照可能已回到基线（如取消勾选恢复原值），
      // 此时无需（也不应）再提交。
      if (JSON.stringify(autoSnapshot()) === initialSnapshotJson) return
      handleConfirm(true)
    }, 300)
  })

  function updateDims() {
    if (popupRef) {
      setPopupW(popupRef.offsetWidth)
      setPopupH(popupRef.offsetHeight)
    }
  }

  const finalStyle = createMemo(() => ({
    position: 'absolute' as const,
    right: `${initialPos.right + dragOffset.x}px`,
    top: `${initialPos.top + dragOffset.y}px`,
    'max-height': `${maxPopupH()}px`,
    /** 最小高度：Icon 等行数少的组件面板过矮，展开内外边距设置时内容超出会出滚动条；给个下限留出空间（不超过最大高度） */
    'min-height': `${Math.min(280, maxPopupH())}px`,
  }))

  function startDrag(e: MouseEvent) {
    e.preventDefault()
    const sx = e.clientX, sy = e.clientY
    const ox = dragOffset.x, oy = dragOffset.y
    const onDrag = (me: MouseEvent) => { setDragOffset({ x: ox - (me.clientX - sx), y: oy + me.clientY - sy }) }
    const onUp = () => { window.removeEventListener('mousemove', onDrag); window.removeEventListener('mouseup', onUp) }
    window.addEventListener('mousemove', onDrag)
    window.addEventListener('mouseup', onUp)
  }

  function pickAndUploadImage(onUrl: (url: string) => void) {
    const inp = document.createElement('input')
    inp.type = 'file'; inp.accept = 'image/*'; inp.style.display = 'none'
    inp.addEventListener('change', async () => {
      const f = inp.files?.[0]
      if (!f) return
      const buf = await f.arrayBuffer()
      const desktopApi = (window as unknown as {
        api?: {
          saveUploadImage?: (buf: ArrayBuffer, sessionId: string) => Promise<string>
          savePrototypeImage?: (buf: ArrayBuffer, dir: string) => Promise<string>
        }
      }).api
      // make 侧：写到 prototype.html 同级 uploads 目录，返回相对 URL（iframe 经 local:// 解析）
      if (props.htmlFilePath && desktopApi?.savePrototypeImage) {
        const dir = props.htmlFilePath.replace(/[\\/][^\\/]+$/, '') + '/uploads'
        const url = await desktopApi.savePrototypeImage(buf, dir)
        onUrl(url)
        return
      }
      // pattern 侧：写到 uploads 目录，返回 /history/... URL
      if (desktopApi?.saveUploadImage && props.sessionId) {
        const url = await desktopApi.saveUploadImage(buf, props.sessionId)
        onUrl(url)
        return
      }
      // web 回退：base64 data URL
      const reader = new FileReader()
      reader.onload = () => onUrl(reader.result as string)
      reader.readAsDataURL(f)
    })
    document.body.appendChild(inp)
    inp.click()
    inp.addEventListener('blur', () => { document.body.removeChild(inp) })
  }

  function openBgPicker() {
    pickAndUploadImage((url) => setEditBgUrl(url))
  }

  function normalizeArbitraryValues(className: string): string {
    return className.split(/\s+/).map(c => {
      const m = c.match(/^(w|min-w|max-w|h|min-h|max-h|p[trblxy]?|m[trblxy]?|gap)-\[(\d+)px\]$/)
      if (!m) return c
      const px = Number(m[2])
      if (px % 4 !== 0) return c
      return `${m[1]}-${px / 4}`
    }).join(' ')
  }

  function buildCssObject(dirtyGroups?: Set<string> | null): Record<string, string> {
    const css: Record<string, string> = { ...preservedCssVars }
    const isDirty = (g: string) => !dirtyGroups || dirtyGroups.has(g)

    if (isDirty('fontSize') && foundFontSize()) css['font-size'] = editFontSize() + 'px'
    if (isDirty('fontWeight') && foundFontWeight()) css['font-weight'] = String(editFontWeight())
    if (isDirty('fontFamily') && editFontFamily()) css['font-family'] = editFontFamily()
    if (isDirty('textAlign') && editAlign()) css['text-align'] = editAlign()
    if (isDirty('lineHeight') && editLineHeight() && editLineHeight() !== 'auto') css['line-height'] = editLineHeight()
    if (isDirty('letterSpacing') && editLetterSpacing()) css['letter-spacing'] = editLetterSpacing() + 'px'

    if (isDirty('textColor') && editTextColor()) css['color'] = editTextColor()

    if (isDirty('bgImage') && editBgUrl()) css['background-image'] = `url(${editBgUrl()})`

    if (isDirty('padding')) {
      const pt = editPt(), pr = editPr(), pb = editPb(), pl = editPl()
      const fp = foundPt(), fpr = foundPr(), fpb = foundPb(), fpl = foundPl()
      if (fp && fpr && fpb && fpl && pt === pr && pt === pb && pt === pl) {
        css['padding'] = pt + 'px'
      } else {
        if (fp) css['padding-top'] = pt + 'px'
        if (fpr) css['padding-right'] = pr + 'px'
        if (fpb) css['padding-bottom'] = pb + 'px'
        if (fpl) css['padding-left'] = pl + 'px'
      }
    }

    if (isDirty('margin')) {
      const mt = editMt(), mr = editMr(), mb = editMb(), ml = editMl()
      const fmt = foundMt(), fmr = foundMr(), fmb = foundMb(), fml = foundMl()
      if (fmt && fmr && fmb && fml && mt === mr && mt === mb && mt === ml) {
        css['margin'] = mt + 'px'
      } else {
        if (fmt) css['margin-top'] = mt + 'px'
        if (fmr) css['margin-right'] = mr + 'px'
        if (fmb) css['margin-bottom'] = mb + 'px'
        if (fml) css['margin-left'] = ml + 'px'
      }
    }

    if (isDirty('radius')) {
      if (foundRadiusTl() || foundRadiusTr() || foundRadiusBr() || foundRadiusBl()) {
        if (foundRadiusTl()) css['border-top-left-radius'] = editRadiusTl() + 'px'
        if (foundRadiusTr()) css['border-top-right-radius'] = editRadiusTr() + 'px'
        if (foundRadiusBr()) css['border-bottom-right-radius'] = editRadiusBr() + 'px'
        if (foundRadiusBl()) css['border-bottom-left-radius'] = editRadiusBl() + 'px'
      } else if (foundRadius()) {
        css['border-radius'] = editRadius() + 'px'
      }
    }

    if (isDirty('width')) {
      if (fillWidth()) css['width'] = '100%'
      else if (hugWidth()) css['width'] = 'auto'
      else if (foundWidthPx() && editWidthPx()) css['width'] = editWidthPx() + 'px'
      else if (editWidth()) css['width'] = editWidth()
    }

    if (isDirty('height')) {
      if (fillHeight()) css['height'] = '100%'
      else if (hugHeight()) css['height'] = 'auto'
      else if (foundHeightPx() && editHeightPx()) css['height'] = editHeightPx() + 'px'
    }

    if (isDirty('clipContent') && clipContent()) css['overflow'] = 'hidden'

    if (isDirty('opacity') && foundOpacity() && editOpacity() !== 100) css['opacity'] = String(editOpacity() / 100)

    if (isDirty('flexDir') && editFlexDir()) {
      css['display'] = 'flex'
      css['flex-direction'] = editFlexDir() === 'col' ? 'column' : 'row'
      if (editFlexGap() && foundFlexGap() && editJustify() !== 'between' && editJustify() !== 'around') {
        css['gap'] = editFlexGap() + 'px'
      }
      if (editJustify()) {
        const j: Record<string, string> = { start: 'flex-start', end: 'flex-end', between: 'space-between', around: 'space-around' }
        css['justify-content'] = j[editJustify()] ?? editJustify()
      }
      if (editAlignItems()) {
        const a: Record<string, string> = { start: 'flex-start', end: 'flex-end' }
        css['align-items'] = a[editAlignItems()] ?? editAlignItems()
      }
    }

    if (isDirty('fills')) {
      for (const f of fills) {
        if (!f.visible) continue
        if (f.opacity < 100) {
          const a = Math.round(f.opacity * 2.55).toString(16).padStart(2, '0')
          css['background-color'] = f.color + a
        } else {
          css['background-color'] = f.color
        }
      }
    }

    if (isDirty('bgColor') && editBgColor()) css['background-color'] = editBgColor()

    if (isDirty('strokes')) {
      for (const s of strokes) {
        if (!s.visible) continue
        css['border-style'] = 'solid'
        css['border-color'] = s.color
        if (s.individualOpen) {
          if (s.foundWidthTop && s.widthTop) css['border-top-width'] = s.widthTop + 'px'
          if (s.foundWidthRight && s.widthRight) css['border-right-width'] = s.widthRight + 'px'
          if (s.foundWidthBottom && s.widthBottom) css['border-bottom-width'] = s.widthBottom + 'px'
          if (s.foundWidthLeft && s.widthLeft) css['border-left-width'] = s.widthLeft + 'px'
        } else if (s.foundWidth && s.width) {
          css['border-width'] = s.width + 'px'
        }
      }
    }

    if (isDirty('effects')) {
      for (const e of effects) {
        if (!e.visible) continue
        if (e.type === 'drop-shadow') {
          const hex = e.color.replace('#', '')
          const r = parseInt(hex.slice(0, 2), 16)
          const g = parseInt(hex.slice(2, 4), 16)
          const b = parseInt(hex.slice(4, 6), 16)
          const alpha = e.opacity / 100
          css['box-shadow'] = `${e.offsetX}px ${e.offsetY}px ${e.blur}px rgba(${r},${g},${b},${alpha})`
        } else if (e.type === 'layer-blur') {
          if (e.foundLayerBlur && e.layerBlur) css['filter'] = `blur(${e.layerBlur}px)`
        } else if (e.type === 'background-blur') {
          if (e.foundBgBlur && e.bgBlur) css['backdrop-filter'] = `blur(${e.bgBlur}px)`
        }
      }
    }

    return css
  }

  async function handleConfirm(skipChangeCheck?: boolean) {
    if (confirmInFlight) { confirmAgain = true; return }
    confirmInFlight = true
    const gen = ++editGeneration
    if (lastSubmittedClassName) {
      const allClasses = lastSubmittedClassName.split(/\s+/).filter(Boolean)
      parsedClasses = allClasses.filter(c => !stripImportant(c).startsWith('el-')).map(stripImportant)
      importantSet = new Set(allClasses.filter(c => hasImportant(c) && !stripImportant(c).startsWith('el-')).map(stripImportant))
    }
    logStartSession(`quick-modify-${props.elementId}`, `修改元素 ${props.elementId} [${props.componentType}]`)
    // 提交时刻的快照：css 部分在 await 前读取，基线必须推进到"本次实际提交的状态"。
    // 若用 await 之后的快照推进（旧实现），用户在 IPC await 窗口内的编辑会被吞进基线，
    // autoSave effect 排程的定时器触发时发现 snapshot === baseline 而跳过，编辑丢失。
    const snapAtSubmit = JSON.stringify(autoSnapshot())
    let className = props.currentClass || ''
    if (hasClassEditor()) {
      const dirtyGroups = computeDirtyGroups()
      const desktopApi = (window as unknown as {
        api?: {
          tailwindToCss?: (className: string) => Promise<Record<string, string>>
          cssToTailwind?: (cssObject: Record<string, unknown>) => Promise<string>
        }
      }).api
      const api = desktopApi?.cssToTailwind
      if (api) {
        const currentCss = buildCssObject(dirtyGroups)
        if (textColorToken()) delete (currentCss as Record<string, string>)['color']
        if (bgColorToken()) {
          delete (currentCss as Record<string, string>)['background-color']
          delete (currentCss as Record<string, string>)['background']
        }
        const keepParts = parsedClasses.filter(c => {
          const g = classifyClassGroup(c)
          if (g === null) return true
          if (!dirtyGroups) return false
          return !dirtyGroups.has(g)
        })
        const newTailwind = await api(currentCss)
        octoLog("[PropertyEditor] full cssToTailwind:", newTailwind)
        logAgentCall('cssToTailwind', props.elementId, currentCss, newTailwind)
        const normalizedTailwind = normalizeArbitraryValues(newTailwind)
        const newTailwindSet = new Set(normalizedTailwind.split(/\s+/))
        const extraFlex = parsedClasses.filter(c =>
          c.startsWith('flex-') && !['flex-col', 'flex-row'].includes(c) && !newTailwindSet.has(c)
        ).join(' ')
        className = ((keepParts.join(' ') + ' ' + normalizedTailwind).trim() + ' ' + extraFlex).trim()
        const colorDirty = !dirtyGroups || dirtyGroups.has('textColor')
        const bgColorDirty = !dirtyGroups || dirtyGroups.has('bgColor')
        if (textColorToken() && colorDirty) className = (className + ` text-${textColorToken()}`).trim()
        if (bgColorToken() && bgColorDirty) className = (className + ` bg-${bgColorToken()}`).trim()
        const effectsUnchanged = effectsSignature(effects) === initialEffectsJson
        const originalShadowTokens = parsedClasses.filter(c =>
          c.startsWith('shadow-') && c !== 'shadow' && !c.startsWith('shadow-[')
        )
        if (effectsUnchanged && originalShadowTokens.length > 0) {
          className = className.replace(/\bshadow-\S+/g, '').trim()
          className = (className + ' ' + originalShadowTokens.join(' ')).trim()
        } else {
          for (const e of effects) {
            const token = matchShadowToken(e)
            if (token) className = className.replace(/shadow-\[[^\]]+\]/, `shadow-${token}`)
          }
        }
      } else {
        className = buildClassName(dirtyGroups)
        const effectsUnchanged2 = effectsSignature(effects) === initialEffectsJson
        const origShadows = parsedClasses.filter(c =>
          c.startsWith('shadow-') && c !== 'shadow' && !c.startsWith('shadow-[')
        )
        if (effectsUnchanged2 && origShadows.length > 0) {
          className = className.replace(/\bshadow-\S+/g, '').trim()
          className = (className + ' ' + origShadows.join(' ')).trim()
        }
        octoLog("[PropertyEditor] buildClassName output (no api):", className)
        logAgentCall('buildClassName', props.elementId, props.currentClass || '', className)
        const colorDirty = !dirtyGroups || dirtyGroups.has('textColor')
        const bgColorDirty = !dirtyGroups || dirtyGroups.has('bgColor')
        if (colorDirty) {
          if (textColorToken()) {
            className = className.replace(/\btext-\[#[^\]]+\]/g, '').trim()
            className += ` text-${textColorToken()}`
          } else if (editTextColor()) {
            className = className.replace(/\btext-\[#[^\]]+\]/g, '').trim()
            className += ` text-[${editTextColor()}]`
          }
        }
        if (bgColorDirty) {
          if (bgColorToken()) {
            className = className.replace(/\bbg-\[#[^\]]+\]/g, '').trim()
            className += ` bg-${bgColorToken()}`
          } else if (editBgColor()) {
            className = className.replace(/\bbg-\[#[^\]]+\]/g, '').trim()
            className += ` bg-[${editBgColor()}]`
          }
        }
        if (initialBgUrl && !editBgUrl() && !editBgImage()) {
          className = className.replace(/\bbg-\[url\([^)]+\)\]/g, '').replace(/\bbg-(cover|contain|center|no-repeat)\b/g, '').trim()
        }
      }
    }

    className = [...new Set(className.split(/\s+/).filter(Boolean))].join(' ')
    className = className.split(/\s+/).filter(c => c && !stripImportant(c).startsWith('el-')).map(c => {
      const stripped = stripImportant(c)
      const shouldImportant = importantSet.has(stripped)
      const isImportant = hasImportant(c)
      if (shouldImportant && !isImportant) return c + '!'
      if (!shouldImportant && isImportant) return stripped
      return c
    }).join(' ')

    const componentProps: Record<string, string | boolean | object> = {}
    if (!isTextElement()) {
      for (const key of propKeys()) {
        if (key === 'className') continue
        if (isBinding(key)) continue
        const val = (editProps as Record<string, string>)[key]
        const rawVal = (rawProps as Record<string, string>)[key]
        const hasRaw = rawVal !== undefined
        if (dirtyPropKeys[key] || (hasRaw && val !== String(rawVal ?? ''))) {
          componentProps[key] = BOOL_PROP_KEY_SET.has(key)
            ? val === 'true'
            : val
        }
      }
      // 图标专属参数随元素透传。自定义图标渲染端只需 name+nameCustom+src（src 即 uploads/文件名），
      // 不再下发 nameId/nameUrl（曾含整段 base64 造成数据膨胀）/nameSize/Style/Color（对自定义无意义）；
      // 官方图标则下发 Url/Custom/Id/Size/Style/Color/Src 用于回显。Url/Custom/Src 支持"空串清除"。
      for (const key of propKeys()) {
        if (!ICON_PICKER_PROP_KEYS.has(`${props.componentType}.${key}`)) continue
        const isCustom = iconCustomFlag(key)
        const suffixes = isCustom
          ? ['Url', 'Custom', 'Id', 'Src']
          : ['Url', 'Custom', 'Id', 'Size', 'Style', 'Color', 'Src']
        for (const suffix of suffixes) {
          const propName = suffix === 'Src' && key === 'name' ? 'src' : `${key}${suffix}`
          const extra = (editProps as Record<string, string>)[`${key}${suffix}`]
          // Url/Custom/Id/Src 支持"空串清除"——本次为空而元素原有值时下发空串，避免残留上次选择
          // （Src 对所有图标键生效：name→src、icon→iconSrc…；内嵌入口只换名称时 Id 一并清空，避免重开误判回显）
          if (suffix === 'Url' || suffix === 'Custom' || suffix === 'Src' || suffix === 'Id') {
            if (extra || (rawProps as Record<string, string>)[propName] !== undefined) componentProps[propName] = extra
            continue
          }
          if (extra) componentProps[propName] = extra
        }
      }
      if (props.componentType === 'Menu') {
        if (!isBinding('items') && menuTree.length) {
          const items = menuTree.map((n) => {
            const item: Record<string, unknown> = { ...n.raw, title: n.title, key: n.key }
            item.icon = n.icon
            if (n.children) item.children = n.children.map((c) => ({ ...c.raw, title: c.title, key: c.key, icon: c.icon }))
            return item
          })
          componentProps['items'] = JSON.parse(JSON.stringify(items))
        }
        if (!isBinding('openKeys')) {
          componentProps['openKeys'] = JSON.parse(JSON.stringify(menuTree.filter(n => n.expanded).map(n => n.key)))
        }
        if (!isBinding('selectedKeys')) {
          const sel = [
            ...menuTree.filter(n => n.selected).map(n => n.key),
            ...menuTree.flatMap(n => n.children ?? []).filter(c => c.selected).map(c => c.key),
          ]
          componentProps['selectedKeys'] = JSON.parse(JSON.stringify(sel))
        }
      }
      if (props.componentType === 'Table' && !isBinding('columns') && tableColumns.length) {
        const cols = tableColumns.map((c) => {
          const col: Record<string, unknown> = { ...c.raw, title: c.title, dataIndex: c.dataIndex, sort: c.sort }
          col.align = c.align
          col.width = c.width
          col.minWidth = c.minWidth
          return col
        })
        componentProps['columns'] = JSON.parse(JSON.stringify(cols))
      }
      if (props.componentType === 'Table' && tableData.length) {
        componentProps['dataSource'] = JSON.parse(JSON.stringify(tableData.map(r => r.row)))
      }
    }

    if (!skipChangeCheck) {
      const currentClass = props.currentClass || ''
      if (className === currentClass && Object.keys(componentProps).length === 0) {
        props.onCancel()
        return
      }
    }

    const confirmData: ModifyElementData = {
      elementId: props.elementId,
      className,
      textContent: editText(),
      componentProps,
      tag: editTag() || undefined,
      keepOpen: skipChangeCheck,
      saveToHistory: true,
    }
    octoLogLazy(() => ["[PropertyEditor] confirmData:", {
      elementId: confirmData.elementId,
      classNameBefore: props.currentClass,
      classNameAfter: className,
      componentPropsBefore: (() => { try { return JSON.parse(props.elementProps || '{}') } catch { return {} } })(),
      componentPropsAfter: componentProps,
      textContentBefore: (() => { try { return JSON.parse(props.elementProps || '{}').value || '' } catch { return '' } })(),
      textContentAfter: editText(),
      skipChangeCheck,
    }])
    octoLogLazy(() => ["[PropertyEditor] confirm, outgoing className:", className, "componentProps:", JSON.stringify(componentProps), "elementId:", props.elementId])
    const beforeProps = (() => { try { return JSON.parse(props.elementProps || '{}') } catch { return {} } })()
    const changed: { prop: string; before: string; after: string }[] = []
    if (className !== props.currentClass) changed.push({ prop: 'className', before: props.currentClass ?? '', after: className })
    const beforeText = (beforeProps.value ?? '').toString()
    if (editText() !== beforeText) changed.push({ prop: 'textContent', before: beforeText, after: editText() })
    for (const key of Object.keys(componentProps)) {
      const bv = (beforeProps[key] ?? '').toString()
      if (componentProps[key] !== bv) changed.push({ prop: key, before: bv, after: String(componentProps[key] ?? '') })
    }
    logAgentCall('quick-modify', props.elementId, { className, componentProps, textContent: editText(), changed }, confirmData)
    if (gen === editGeneration) {
      props.onConfirm(confirmData)
      initialSnapshotJson = snapAtSubmit
      lastSubmittedClassName = className
      const allClasses = className.split(/\s+/).filter(Boolean)
      parsedClasses = allClasses.filter(c => !stripImportant(c).startsWith('el-')).map(stripImportant)
      importantSet = new Set(
        allClasses.filter(c => hasImportant(c) && !stripImportant(c).startsWith('el-')).map(stripImportant)
      )
      initialEffectsJson = effectsSignature(effects)
      initialBgUrl = editBgUrl()
    }
    confirmInFlight = false
    if (confirmAgain && gen === editGeneration) {
      confirmAgain = false
      const cur = autoSnapshot()
      if (cur && JSON.stringify(cur) !== initialSnapshotJson) void handleConfirm(true)
    }
  }

  function confirmMenuItems() {
    if (menuErrors().some(e => e.type === 'error')) return
    setMenuPanelOpen(false)
    clearTimeout(autoUpdateTimer)
    void handleConfirm(true)
  }

  function confirmTableColumns() {
    if (tableErrors().length) return
    setTablePanelOpen(false)
    clearTimeout(autoUpdateTimer)
    void handleConfirm(true)
  }

  function confirmTableData() {
    setDataPanelOpen(false)
    clearTimeout(autoUpdateTimer)
    void handleConfirm(true)
  }

  // 关闭面板：若 300ms 防抖窗内仍有未提交的改动，立即 flush，
  // 再调 onCancel。handleConfirm 在 props.show 仍为 true 时同步执行
  // （捕获快照 + computeDirtyGroups），await 部分异步完成时 signals 仍有效。
  function closePopup() {
    clearTimeout(autoUpdateTimer)
    if (initialized && initialSnapshotJson) {
      const snap = autoSnapshot()
      if (snap && JSON.stringify(snap) !== initialSnapshotJson) void handleConfirm(true)
    }
    props.onCancel()
  }

  type TrblInput = {
    value: Accessor<number>
    setValue: (v: number) => void
    setFound: (v: boolean) => void
    found: Accessor<boolean>
    placeholder: string
    icon?: string | JSX.Element
    /** 透传给 DragInput 的 min；不传则走默认 0（padding/圆角/描边）。margin 需要负值时传负数。 */
    min?: number
  }

  function renderTrblGrid(
    tl: TrblInput, tr: TrblInput, bl: TrblInput, br: TrblInput, hasSpacer?: boolean,
  ) {
    const row = (a: TrblInput, b: TrblInput) => (
      <div class="flex items-center gap-1.5 w-full min-w-0">
        <DragInput value={a.value} setValue={a.setValue} setFound={a.setFound} found={a.found} placeholder={a.placeholder} icon={a.icon} min={a.min} />
        <DragInput value={b.value} setValue={b.setValue} setFound={b.setFound} found={b.found} placeholder={b.placeholder} icon={b.icon} min={b.min} />
        {hasSpacer ? <div class="w-6 shrink-0" /> : null}
      </div>
    )
    return (
      <div class="flex flex-col gap-1.5 w-full min-w-0">
        {row(tl, tr)}
        {row(bl, br)}
      </div>
    )
  }

  return (
    <Show when={props.show}>
      <div
        class="property-editor-overlay"
        onClick={closePopup}
        onContextMenu={(e) => e.preventDefault()}
      />
      <div
        ref={(el) => { popupRef = el; if (el) updateDims() }}
        style={finalStyle()}
        class="property-editor-popup"
      >
        <div class="popup-header" onMouseDown={startDrag}>
          <span class="text-sm font-semibold text-slate-700">{props.componentType}</span>
          <span class="text-xs text-slate-400 ml-2 truncate">{props.elementId}</span>
          <button
            type="button"
            onClick={closePopup}
            class="ml-auto flex items-center justify-center w-5 h-5 rounded-sm text-slate-400 hover:text-slate-600 hover:bg-slate-100 flex-shrink-0"
            id="popup-header-close-btn"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <line x1="2" y1="2" x2="10" y2="10" />
              <line x1="10" y1="2" x2="2" y2="10" />
            </svg>
          </button>
        </div>

        <div class="popup-body px-4 pb-2 pt-2 flex flex-col gap-2">

          {props.topExtra}

          <Show when={isTextElement()}>
            <div class="flex gap-2 mt-2 flex-col">
              <label class="text-[12px] font-semibold text-slate-500 w-14 shrink-0">文本内容</label>
              <div class="flex items-center rounded-sm focus-within:border-[#3D99FF] focus-within:ring-1 focus-within:ring-[#3D99FF] h-6 shadow-none bg-[#F4F4F5] w-full min-w-0">
                <input value={editText()}
                  onInput={(e) => setEditText(e.currentTarget.value)}
                  type="text" placeholder="输入文本..."
                  class="flex-1 min-w-0 bg-transparent outline-none text-[11px] px-2 h-full border-0 shadow-none" />
              </div>
            </div>
          </Show>

          <Show when={!isTextElement() && propKeys().filter(k => (k !== 'className' || !hasClassEditor()) && !(isIconComponent() && (k === 'shape' || k === 'color'))).length > 0}>
            <div class="grid gap-2 py-2 min-w-0">
              <span class="text-[12px] font-semibold text-slate-500">组件属性</span>
              <For each={propKeys().filter(k => (k !== 'className' || !hasClassEditor()) && !(isIconComponent() && (k === 'shape' || k === 'color')))}>
                {(key) => (
                  <div class="flex items-center gap-2">
                    <label class="text-[10px] font-medium text-slate-500 w-14 shrink-0">
                      {LABEL_MAP[key] || key}
                      <Show when={isBinding(key)}>
                        <span class="text-[10px] text-amber-500 font-normal">动态绑定</span>
                      </Show>
                    </label>
                    <Show
                      when={getEnumOptions(key).length > 0}
                      fallback={
                          <div class="flex items-center gap-1 flex-1 min-w-0 w-full">
                          <Show
                            when={ICON_PICKER_PROP_KEYS.has(`${props.componentType}.${key}`)}
                            fallback={
                              <input value={(editProps as Record<string, string>)[key] ?? ''}
                                onInput={(e) => updateEditProp(key, e.currentTarget.value)}
                                type="text" placeholder={key}
                                class="flex items-center rounded-sm bg-[#F4F4F5] h-6 text-[12px] px-2 outline-none w-full focus:border-[#3D99FF] focus:ring-1 focus:ring-[#3D99FF] border border-transparent shadow-none min-w-0" />
                            }>
                            {/* 图标属性：下拉样式触发器（图标16px + 名称 + 下拉箭头），点击打开图标弹窗。
                                文本用绝对定位脱离文档流，超长必然截断为省略号，不会顶开容器 */}
                            <button type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                setIconPickerKey(key)
                                setIconPickerAnchor(e.currentTarget)
                                setIconPickerOpen(true)
                              }}
                              class="h-6 w-full cursor-pointer rounded-sm border border-transparent bg-[#F4F4F5] text-[12px] outline-none shadow-none hover:border-[#3D99FF]"
                              style={{ position: 'relative', overflow: 'hidden' }}>
                              <div style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)' }}>
              <IconFieldPreview
                                name={(editProps as Record<string, string>)[key]}
                                custom={iconCustomFlag(key)}
                                src={(editProps as Record<string, string>)[`${key}Src`]}
                                htmlFilePath={props.htmlFilePath} />
                              </div>
                              <div class="text-left text-slate-600"
                                style={{ position: 'absolute', left: '40px', right: '26px', top: '50%', transform: 'translateY(-50%)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{(editProps as Record<string, string>)[key] || '选择图标'}</div>
                              <svg style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)' }} class="h-3 w-3 text-slate-400" viewBox="0 0 8 5" fill="none"><path d="M1 1L4 4L7 1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
                            </button>
                          </Show>
                          <Show when={key === 'src'}>
                            <button onClick={() => pickAndUploadImage((url) => updateEditProp('src', url))}
                              class="prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0">
                              <svg width="16" height="16" viewBox="0 0 1024 1024" fill="currentColor"><path d="M392.32 800.192l242.912-242.944 164.992 164.992 0.032 77.76-407.968 0.192zM224 224l576-0.256 0.192 407.968-142.336-142.336a31.968 31.968 0 0 0-45.248 0L301.76 800.224H224V224z m576.256-64H223.712a63.808 63.808 0 0 0-63.68 63.744v576.512C160 835.424 188.544 864 223.68 864h576.544A63.808 63.808 0 0 0 864 800.256V223.744A63.84 63.84 0 0 0 800.256 160z"/><path d="M416 384a31.68 31.68 0 0 1 32 32 31.68 31.68 0 0 1-32 32 31.68 31.68 0 0 1-32-32c0-17.952 14.048-32 32-32m0 128c52.928 0 96-43.072 96-96s-43.072-96-96-96-96 43.072-96 96 43.072 96 96 96"/></svg>
                            </button>
                          </Show>
                        </div>
                      }
                    >
                      <CustomSelect
                        value={(editProps as Record<string, string>)[key] ?? ''}
                        options={getEnumOptions(key)}
                        onChange={(v) => updateEditProp(key, v)}
                        class="flex-1 min-w-0"
                      />
                    </Show>
                  </div>
                )}
              </For>
              <Show when={props.componentType === 'Menu' && !isBinding('items')}>
                <div class="flex items-center gap-2">
                  <label class="text-[10px] font-medium text-slate-500 w-14 shrink-0">菜单</label>
                  <button
                    onClick={(e) => { e.stopPropagation(); setMenuPanelOpen(true) }}
                    class="flex items-center justify-between rounded-sm bg-[#F4F4F5] h-6 text-[12px] px-2 outline-none w-full min-w-0 border border-transparent hover:border-[#3D99FF]">
                    <span class="text-slate-400">编辑菜单（{menuTree.length} 项）</span>
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 2l2 2-8 8H4v-2l8-8z" /></svg>
                  </button>
                </div>
              </Show>
              <Show when={props.componentType === 'Table' && !isBinding('columns')}>
                <div class="flex items-center gap-2">
                  <label class="text-[10px] font-medium text-slate-500 w-14 shrink-0">表格</label>
                  <button
                    onClick={(e) => { e.stopPropagation(); setTablePanelOpen(true) }}
                    class="flex items-center justify-between rounded-sm bg-[#F4F4F5] h-6 text-[12px] px-2 outline-none w-full min-w-0 border border-transparent hover:border-[#3D99FF]">
                    <span class="text-slate-400">编辑表格（{tableColumns.length} 列）</span>
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 2l2 2-8 8H4v-2l8-8z" /></svg>
                  </button>
                </div>
              </Show>
              <Show when={props.componentType === 'Table'}>
                <div class="flex items-center gap-2">
                  <label class="text-[10px] font-medium text-slate-500 w-14 shrink-0">数据</label>
                  <button
                    onClick={(e) => { e.stopPropagation(); setDataPanelOpen(true) }}
                    class="flex items-center justify-between rounded-sm bg-[#F4F4F5] h-6 text-[12px] px-2 outline-none w-full min-w-0 border border-transparent hover:border-[#3D99FF]">
                    <span class="text-slate-400">编辑数据（{tableData.length} 行）</span>
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 2l2 2-8 8H4v-2l8-8z" /></svg>
                  </button>
                </div>
              </Show>
            </div>
          </Show>

          <Show when={!isTextElement() && !hasClassEditor() && propKeys().filter(k => k !== 'className').length === 0}>
            <div class="text-[12px] text-slate-400 py-2">该组件暂不支持快速修改</div>
          </Show>

          <Show when={menuPanelOpen()}>
            <Portal>
              <div class="fixed inset-0 z-[300] flex items-center justify-center" style={{ background: "rgba(0,0,0,0.3)" }}
                onMouseDown={(e) => {
                  /** 仅"直接点在遮罩空白处"才关面板：e.target 校验挡住一切子元素/弹层冒泡上来的 mousedown
                   *  （含图标弹窗搜索框原生清除按钮等异常路径）；图标弹窗打开时点遮罩只关弹窗，不关面板 */
                  if (e.target !== e.currentTarget) return
                  if (menuIconPicker()) { setMenuIconPicker(null); return }
                  setMenuPanelOpen(false)
                }}>
                <div ref={menuPanelRef} class="flex flex-col gap-2 w-[440px] max-w-[92vw] p-3"
                  style={{ background: "#fff", border: "1px solid #e2e8f0", "border-radius": "8px", "box-shadow": "0 8px 24px rgba(0,0,0,0.2)" }}
                  onMouseDown={(e) => e.stopPropagation()}>
                  <div class="flex items-center justify-between">
                    <span class="text-[13px] font-semibold text-slate-700">编辑菜单</span>
                    <button onClick={() => setMenuPanelOpen(false)}
                      class="text-slate-400 hover:text-slate-600 flex items-center justify-center w-5 h-5">
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                        <line x1="2" y1="2" x2="10" y2="10" /><line x1="10" y1="2" x2="2" y2="10" />
                      </svg>
                    </button>
                  </div>
                  <div class="flex flex-col gap-1.5 max-h-[320px] overflow-y-auto">
                    <For each={menuTree}>
                      {(n) => {
                        const i = () => menuTree.findIndex(x => x.id === n.id)
                        return (
                          <>
                            <div class="flex items-center gap-1 w-full min-w-0">
                              <button onClick={() => setMenuTree(i(), 'expanded', !menuTree[i()].expanded)}
                                class={n.expanded ? 'prop-chip-active h-6 w-6 p-0 flex items-center justify-center shrink-0' : 'prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0'}
                                title="展开（openKeys）">
                                <span class="text-[10px]">展</span>
                              </button>
                              <button onClick={() => setMenuTree(i(), 'selected', !menuTree[i()].selected)}
                                class={n.selected ? 'prop-chip-active h-6 w-6 p-0 flex items-center justify-center shrink-0' : 'prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0'}
                                title="选中（selectedKeys）">
                                <span class="text-[10px]">选</span>
                              </button>
                              <input value={n.title}
                                onInput={(e) => setMenuTree(i(), 'title', e.currentTarget.value)}
                                type="text" placeholder="标题"
                                class={`flex-1 min-w-0 rounded-sm bg-[#F4F4F5] h-6 text-[12px] px-2 outline-none border ${!n.title ? 'border-red-400' : 'border-transparent'} focus:border-[#3D99FF] focus:ring-1 focus:ring-[#3D99FF] shadow-none`} />
                              {/* 菜单项图标：下拉触发器（小预览+名称+箭头），点击打开图标弹窗（embedded，只回传名称） */}
                              <button type="button"
                                onClick={(e) => { e.stopPropagation(); setMenuIconPicker({ parent: i(), child: -1, anchor: e.currentTarget }) }}
                                class="flex h-6 w-[92px] shrink-0 cursor-pointer items-center rounded-sm border border-transparent bg-[#F4F4F5] text-[12px] outline-none shadow-none hover:border-[#3D99FF]"
                                style={{ position: 'relative', overflow: 'hidden' }}>
                                <span style={{ position: 'absolute', left: '6px', top: '50%', transform: 'translateY(-50%)', display: 'inline-flex' }}>
                                  <IconFieldPreview name={n.icon} />
                                </span>
                                <span class="text-left text-slate-600"
                                  style={{ position: 'absolute', left: '26px', right: '14px', top: '50%', transform: 'translateY(-50%)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{n.icon || '图标'}</span>
                                <svg style={{ position: 'absolute', right: '4px', top: '50%', transform: 'translateY(-50%)' }} class="h-3 w-3 text-slate-400" viewBox="0 0 8 5" fill="none"><path d="M1 1L4 4L7 1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
                              </button>
                              <button onClick={() => setMenuTree(menuTree.filter(x => x.id !== n.id))}
                                class="prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0">
                                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8h10" /></svg>
                              </button>
                            </div>
                            <Show when={n.expanded}>
                              <div class="flex flex-col gap-1.5 pl-6">
                                <For each={n.children ?? []}>
                                  {(c) => {
                                    const ci = () => (menuTree[i()].children ?? []).findIndex(x => x.id === c.id)
                                    return (
                                      <div class="flex items-center gap-1 w-full min-w-0">
                                        <button onClick={() => setMenuTree(i(), 'children', ci(), 'selected', !(menuTree[i()].children![ci()].selected))}
                                          class={c.selected ? 'prop-chip-active h-6 w-6 p-0 flex items-center justify-center shrink-0' : 'prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0'}
                                          title="选中">
                                          <span class="text-[10px]">选</span>
                                        </button>
                                        <input value={c.title}
                                          onInput={(e) => setMenuTree(i(), 'children', ci(), 'title', e.currentTarget.value)}
                                          type="text" placeholder="子项标题"
                                          class={`flex-1 min-w-0 rounded-sm bg-[#F4F4F5] h-6 text-[12px] px-2 outline-none border ${!c.title ? 'border-red-400' : 'border-transparent'} focus:border-[#3D99FF] focus:ring-1 focus:ring-[#3D99FF] shadow-none`} />
                                        {/* 子项图标：同顶层项，embedded 模式只回传名称 */}
                                        <button type="button"
                                          onClick={(e) => { e.stopPropagation(); setMenuIconPicker({ parent: i(), child: ci(), anchor: e.currentTarget }) }}
                                          class="flex h-6 w-[92px] shrink-0 cursor-pointer items-center rounded-sm border border-transparent bg-[#F4F4F5] text-[12px] outline-none shadow-none hover:border-[#3D99FF]"
                                          style={{ position: 'relative', overflow: 'hidden' }}>
                                          <span style={{ position: 'absolute', left: '6px', top: '50%', transform: 'translateY(-50%)', display: 'inline-flex' }}>
                                            <IconFieldPreview name={c.icon} />
                                          </span>
                                          <span class="text-left text-slate-600"
                                            style={{ position: 'absolute', left: '26px', right: '14px', top: '50%', transform: 'translateY(-50%)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{c.icon || '图标'}</span>
                                          <svg style={{ position: 'absolute', right: '4px', top: '50%', transform: 'translateY(-50%)' }} class="h-3 w-3 text-slate-400" viewBox="0 0 8 5" fill="none"><path d="M1 1L4 4L7 1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
                                        </button>
                                        <button onClick={() => setMenuTree(i(), 'children', (menuTree[i()].children ?? []).filter(x => x.id !== c.id))}
                                          class="prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0">
                                          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8h10" /></svg>
                                        </button>
                                      </div>
                                    )
                                  }}
                                </For>
                                <button onClick={() => setMenuTree(i(), 'children', [...(menuTree[i()].children ?? []), { id: ++menuNodeIdCounter, key: `key-${Date.now()}`, title: '子项', icon: '', expanded: false, selected: false, raw: {} } as MenuNode])}
                                  class="self-start prop-chip h-6 px-2 flex items-center gap-1 text-[11px]">
                                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3v10M3 8h10" /></svg>
                                  子项
                                </button>
                              </div>
                            </Show>
                          </>
                        )
                      }}
                    </For>
                    <button onClick={() => setMenuTree([...menuTree, { id: ++menuNodeIdCounter, key: `key-${Date.now()}`, title: '新菜单项', icon: '', expanded: false, selected: false, raw: {} } as MenuNode])}
                      class="self-start prop-chip h-6 px-2 flex items-center gap-1 text-[11px]">
                      <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3v10M3 8h10" /></svg>
                      顶层项
                    </button>
                  </div>
                  <Show when={menuErrors().length > 0}>
                    <div class="flex flex-col gap-0.5">
                      <For each={menuErrors()}>
                        {(er) => (
                          <span class={er.type === 'error' ? 'text-[11px] text-red-500' : 'text-[11px] text-amber-500'}>{er.msg}</span>
                        )}
                      </For>
                    </div>
                  </Show>
                  <button onClick={confirmMenuItems}
                    class="h-8 rounded-[6px] bg-[#3D99FF] text-white text-[13px] font-medium hover:bg-[#2b87f0]">
                    确认修改
                  </button>
                </div>
              </div>
              {/* 菜单项图标弹窗：挂在菜单面板 Show 内（随面板卸载），embedded 模式只回传名称写入对应菜单项 */}
              <Show when={menuIconPicker()}>
                <IconPickerPopup
                  mode="embedded"
                  current={(menuIconPicker()!.child >= 0
                    ? menuTree[menuIconPicker()!.parent]?.children?.[menuIconPicker()!.child]?.icon
                    : menuTree[menuIconPicker()!.parent]?.icon) ?? ''}
                  anchor={menuIconPicker()!.anchor}
                  sessionId={props.sessionId}
                  htmlFilePath={props.htmlFilePath}
                  onPick={(pick) => {
                    const t = menuIconPicker()!
                    if (t.child >= 0) setMenuTree(t.parent, 'children', t.child, 'icon', pick.name)
                    else setMenuTree(t.parent, 'icon', pick.name)
                    setMenuIconPicker(null)
                  }}
                  onClose={() => setMenuIconPicker(null)} />
              </Show>
            </Portal>
          </Show>

          <Show when={tablePanelOpen()}>
            <Portal>
              <div class="fixed inset-0 z-[400] flex items-center justify-center" style={{ background: "rgba(0,0,0,0.3)" }}
                onMouseDown={() => setTablePanelOpen(false)}>
                <div ref={tablePanelRef} class="flex flex-col gap-2 w-[480px] max-w-[92vw] p-3"
                  style={{ background: "#fff", border: "1px solid #e2e8f0", "border-radius": "8px", "box-shadow": "0 8px 24px rgba(0,0,0,0.2)" }}
                  onMouseDown={(e) => e.stopPropagation()}>
                  <div class="flex items-center justify-between">
                    <span class="text-[13px] font-semibold text-slate-700">编辑表格列</span>
                    <button onClick={() => setTablePanelOpen(false)}
                      class="text-slate-400 hover:text-slate-600 flex items-center justify-center w-5 h-5">
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                        <line x1="2" y1="2" x2="10" y2="10" /><line x1="10" y1="2" x2="2" y2="10" />
                      </svg>
                    </button>
                  </div>
                  <div class="flex flex-col gap-2 max-h-[340px] overflow-y-auto">
                    <For each={tableColumns}>
                      {(c) => {
                        const i = () => tableColumns.findIndex(x => x.id === c.id)
                        const move = (dir: number) => {
                          const idx = i(); const j = idx + dir
                          if (j < 0 || j >= tableColumns.length) return
                          const arr = tableColumns.slice()
                          const t = arr[idx]; arr[idx] = arr[j]; arr[j] = t
                          setTableColumns(arr)
                        }
                        return (
                          <div class="flex flex-col gap-1.5 p-2 rounded-[6px] bg-[#F9FAFB] border border-slate-200">
                            <div class="flex items-center gap-1 w-full min-w-0">
                              <button onClick={() => move(-1)} class="prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0" title="上移">
                                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3l-5 5h10z" /></svg>
                              </button>
                              <button onClick={() => move(1)} class="prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0" title="下移">
                                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 13l5-5H3z" /></svg>
                              </button>
                              <input value={c.title}
                                onInput={(e) => setTableColumns(i(), 'title', e.currentTarget.value)}
                                type="text" placeholder="标题"
                                class={`flex-1 min-w-0 rounded-sm bg-white h-6 text-[12px] px-2 outline-none border ${!c.title ? 'border-red-400' : 'border-slate-200'} focus:border-[#3D99FF] focus:ring-1 focus:ring-[#3D99FF] shadow-none`} />
                              <input value={c.dataIndex}
                                onInput={(e) => {
                                  const idx = i()
                                  const oldField = tableColumns[idx].dataIndex
                                  const newField = e.currentTarget.value
                                  setTableColumns(idx, 'dataIndex', newField)
                                  if (oldField && oldField !== newField && newField) {
                                    setTableData(tableData.map(r =>
                                      oldField in r.row ? { ...r, row: renameRowField([r.row], oldField, newField)[0] } : r
                                    ))
                                  }
                                }}
                                type="text" placeholder="字段"
                                class={`w-24 shrink-0 rounded-sm bg-white h-6 text-[12px] px-2 outline-none border ${!c.dataIndex ? 'border-red-400' : 'border-slate-200'} focus:border-[#3D99FF] focus:ring-1 focus:ring-[#3D99FF] shadow-none`} />
                              <button onClick={() => setTableColumns(tableColumns.filter(x => x.id !== c.id))}
                                class="prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0">
                                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8h10" /></svg>
                              </button>
                            </div>
                            <div class="flex items-center gap-1 w-full min-w-0">
                              <CustomSelect
                                value={c.align}
                                options={[{ label: '默认', value: '' }, { label: '左', value: 'left' }, { label: '中', value: 'center' }, { label: '右', value: 'right' }]}
                                onChange={(v) => setTableColumns(i(), 'align', v)}
                                class="w-20 shrink-0"
                              />
                              <input value={c.width}
                                onInput={(e) => setTableColumns(i(), 'width', e.currentTarget.value)}
                                type="text" placeholder="宽度"
                                class="w-20 shrink-0 rounded-sm bg-white h-6 text-[12px] px-2 outline-none border border-slate-200 focus:border-[#3D99FF] focus:ring-1 focus:ring-[#3D99FF] shadow-none" />
                              <input value={c.minWidth}
                                onInput={(e) => setTableColumns(i(), 'minWidth', e.currentTarget.value)}
                                type="text" placeholder="最小宽度"
                                class="w-24 shrink-0 rounded-sm bg-white h-6 text-[12px] px-2 outline-none border border-slate-200 focus:border-[#3D99FF] focus:ring-1 focus:ring-[#3D99FF] shadow-none" />
                              <button onClick={() => setTableColumns(i(), 'sort', !tableColumns[i()].sort)}
                                class={c.sort ? 'prop-chip-active h-6 px-2 flex items-center gap-1 text-[11px] shrink-0' : 'prop-chip h-6 px-2 flex items-center gap-1 text-[11px] shrink-0'}
                                title="可排序">
                                排序
                              </button>
                            </div>
                          </div>
                        )
                      }}
                    </For>
                    <button onClick={() => setTableColumns([...tableColumns, { id: ++tableColIdCounter, title: '新列', dataIndex: 'field', align: '', width: '', minWidth: '', sort: false, raw: {} } as TableColumn])}
                      class="self-start prop-chip h-6 px-2 flex items-center gap-1 text-[11px]">
                      <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3v10M3 8h10" /></svg>
                      添加列
                    </button>
                  </div>
                  <Show when={tableErrors().length > 0}>
                    <div class="flex flex-col gap-0.5">
                      <For each={tableErrors()}>
                        {(er) => <span class="text-[11px] text-red-500">{er.msg}</span>}
                      </For>
                    </div>
                  </Show>
                  <button onClick={confirmTableColumns}
                    class="h-8 rounded-[6px] bg-[#3D99FF] text-white text-[13px] font-medium hover:bg-[#2b87f0]">
                    确认修改
                  </button>
                </div>
              </div>
            </Portal>
          </Show>

          <Show when={dataPanelOpen()}>
            <Portal>
              <div class="fixed inset-0 z-[400] flex items-center justify-center" style={{ background: "rgba(0,0,0,0.3)" }}
                onMouseDown={() => setDataPanelOpen(false)}>
                <div ref={dataPanelRef} class="flex flex-col gap-2 w-[560px] max-w-[94vw] p-3"
                  style={{ background: "#fff", border: "1px solid #e2e8f0", "border-radius": "8px", "box-shadow": "0 8px 24px rgba(0,0,0,0.2)" }}
                  onMouseDown={(e) => e.stopPropagation()}>
                  <div class="flex items-center justify-between">
                    <span class="text-[13px] font-semibold text-slate-700">编辑表格数据</span>
                    <button onClick={() => setDataPanelOpen(false)}
                      class="text-slate-400 hover:text-slate-600 flex items-center justify-center w-5 h-5">
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                        <line x1="2" y1="2" x2="10" y2="10" /><line x1="10" y1="2" x2="2" y2="10" />
                      </svg>
                    </button>
                  </div>
                  <div class="overflow-x-auto max-h-[360px] overflow-y-auto">
                    <div class="min-w-max flex flex-col gap-1">
                      <div class="flex items-center gap-1">
                        <div class="w-8 shrink-0" />
                        <For each={dataFields()}>
                          {(f) => (
                            <div class="w-28 shrink-0 text-[11px] font-medium text-slate-500 px-1 truncate" title={f}>{f}</div>
                          )}
                        </For>
                      </div>
                      <For each={tableData}>
                        {(r) => {
                          const i = () => tableData.findIndex(x => x.id === r.id)
                          return (
                            <div class="flex items-center gap-1">
                              <button onClick={() => setTableData(tableData.filter(x => x.id !== r.id))}
                                class="prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0" title="删除行">
                                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8h10" /></svg>
                              </button>
                              <For each={dataFields()}>
                                {(f) => (
                                  <input
                                    value={String(r.row[f] ?? '')}
                                    onInput={(e) => setTableData(i(), 'row', f, e.currentTarget.value)}
                                    type="text" placeholder={f}
                                    class="w-28 shrink-0 rounded-sm bg-[#F4F4F5] h-6 text-[12px] px-2 outline-none border border-transparent focus:border-[#3D99FF] focus:ring-1 focus:ring-[#3D99FF] shadow-none" />
                                )}
                              </For>
                            </div>
                          )
                        }}
                      </For>
                    </div>
                  </div>
                  <button onClick={() => setTableData([...tableData, { id: ++tableDataIdCounter, row: {} } as TableDataRow])}
                    class="self-start prop-chip h-6 px-2 flex items-center gap-1 text-[11px]">
                    <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3v10M3 8h10" /></svg>
                    添加行
                  </button>
                  <button onClick={confirmTableData}
                    class="h-8 rounded-[6px] bg-[#3D99FF] text-white text-[13px] font-medium hover:bg-[#2b87f0]">
                    确认修改
                  </button>
                </div>
              </div>
            </Portal>
          </Show>

          <Show when={hasClassEditor()}>

            <Show when={isTextElement()}>
            <div class="grid gap-2 py-2 border-slate-100 border-t -mx-4 px-4 border-[#e5e7eb]">
              <span class="text-[12px] font-semibold text-slate-500">
                {editFlexDir() ? '弹性布局' : '布局'}
              </span>
              <div class="flex gap-1 rounded-[6px] p-[1px] bg-[#E4E4E7] ">
                <button onClick={() => setEditFlexDir('')}
                  class={!editFlexDir() ? 'prop-chip-active h-6 flex-1 flex items-center justify-center' : 'prop-chip h-6 flex-1 flex items-center justify-center'}>
                  <FreeformIcon />
                </button>
                <button onClick={() => setEditFlexDir('row')}
                  class={editFlexDir() === 'row' ? 'prop-chip-active h-6 flex-1 flex items-center justify-center' : 'prop-chip h-6 flex-1 flex items-center justify-center'}>
                  <RowIcon />
                </button>
                <button onClick={() => setEditFlexDir('col')}
                  class={editFlexDir() === 'col' ? 'prop-chip-active h-6 flex-1 flex items-center justify-center' : 'prop-chip h-6 flex-1 flex items-center justify-center'}>
                  <ColIcon />
                </button>
              </div>

              <Show when={!!editFlexDir()}>
                <div class="flex gap-2">
                  <div class="flex-1">
                    <div class="text-[12px] font-semibold text-slate-500 mb-1">对齐</div>
                    <div class="grid grid-cols-3 gap-1 grid-rows-3  rounded-[6px] bg-[#F4F4F5]">
                      <For each={GRID_POSITIONS}>
                        {(p) => {
                          const selected = () => editJustify() === p.justify && editAlignItems() === p.align
                          const spaceMode = () => editJustify() === 'between' || editJustify() === 'around'
                          const isRowBar = () => spaceMode() && editFlexDir() === 'row' && p.align === (editAlignItems() || 'center')
                          const isColBar = () => spaceMode() && editFlexDir() === 'col' && p.justify === (editAlignItems() || 'center')
                          return (
                            <button
                              onClick={() => {
                                if (spaceMode()) {
                                  if (editFlexDir() === 'row') setEditAlignItems(p.align)
                                  else setEditAlignItems(p.justify)
                                  return
                                }
                                setEditJustify(p.justify); setEditAlignItems(p.align)
                              }}
                              class="flex items-center justify-center rounded-sm w-6 h-6 p-0 border border-transparent hover:bg-[#E4E4E7]"
                              title={p.label}
                            >
                              <div class="flex items-center justify-center w-full h-full">
                                <Show when={isRowBar()}>
                                  <div class={`transition-all bg-[#3D99FF] rounded-[1px] w-1 ${p.justify === 'center' ? 'h-2' : 'h-4'}`} />
                                </Show>
                                <Show when={isColBar()}>
                                  <div class={`transition-all bg-[#3D99FF] rounded-[1px] h-1 ${p.align === 'center' ? 'w-2' : 'w-4'}`} />
                                </Show>
                                <Show when={!isRowBar() && !isColBar()}>
                                  <div class={selected() ? 'transition-all w-2 h-2 rounded-[2px] bg-[#3D99FF]' : 'transition-all w-0.5 h-0.5 bg-current'} />
                                </Show>
                              </div>
                            </button>
                          )
                        }}
                      </For>
                    </div>
                  </div>
                  <div class="flex-1">
                    <div class="text-[12px] text-slate-400 mb-1">间距</div>

                    <label class="flex items-center gap-2 mb-1.5 cursor-pointer"
                      style={{ opacity: editJustify() !== 'between' && editJustify() !== 'around' ? 1 : 0.4 }}>
                      <input type="radio" name="justify-mode"
                        checked={editJustify() !== 'between' && editJustify() !== 'around'}
                        onChange={() => setEditJustify('start')} />
                      <DragInput value={editFlexGap} setValue={setEditFlexGap} setFound={setFoundFlexGap} found={foundFlexGap} placeholder="间距" class="w-16" flex1={false} />


                    </label>

                    <label class="flex items-center gap-2 mb-1.5 cursor-pointer">
                      <input type="radio" name="justify-mode"
                        checked={editJustify() === 'between'}
                        onChange={() => setEditJustify('between')} />
                      <span class="text-[10px] text-slate-400">两端对齐</span>
                    </label>

                    <label class="flex items-center gap-2 cursor-pointer">
                      <input type="radio" name="justify-mode"
                        checked={editJustify() === 'around'}
                        onChange={() => setEditJustify('around')} />
                      <span class="text-[10px] text-slate-400">环绕分布</span>
                    </label>
                  </div>
                </div>
              </Show>
            </div>
            </Show>

            <div class="grid gap-2 py-2 border-slate-100 min-w-0 border-t -mx-4 px-4 border-[#e5e7eb]">
              <Show when={isTextElement()}>
              <div class="flex items-center justify-between">
                <span class="text-[12px] font-semibold text-slate-500">内边距</span>
                <div class="relative padding-dropdown-area">
                  <button onClick={() => setPaddingOpen(!paddingOpen())}
                    class="prop-chip h-5 w-5 p-0 flex items-center justify-center">
                    <span class="w-3 h-3"><SettingsIcon /></span>
                  </button>
                  <Show when={paddingOpen()}>
                    <div class="absolute right-0 top-full mt-1 z-[301] py-1 w-[100px]"
                      style={{ background: "#fff", border: "1px solid #e2e8f0", "border-radius": "6px", "box-shadow": "0 4px 12px rgba(0,0,0,0.15)" }}
                      onClick={(e) => e.stopPropagation()}>
                      <button onClick={() => { setPaddingMode('all'); setPaddingOpen(false) }}
                        class="w-full text-left px-3 py-2 text-[12px] text-slate-700 hover:bg-[#F4F4F5]">
                        四周
                      </button>
                      <button onClick={() => { setPaddingMode('hv'); setPaddingOpen(false) }}
                        class="w-full text-left px-3 py-2 text-[12px] text-slate-700 hover:bg-[#F4F4F5]">
                        水平/垂直
                      </button>
                      <button onClick={() => { setPaddingMode('trbl'); setPaddingOpen(false) }}
                        class="w-full text-left px-3 py-2 text-[12px] text-slate-700 hover:bg-[#F4F4F5]">
                        上/右/下/左
                      </button>
                    </div>
                  </Show>
                </div>
              </div>
              <Show when={paddingMode() === 'all'}>
                <div class="flex items-center gap-1.5 w-full min-w-0">
                  <DragInput
                    value={editPt} setValue={(v) => { setEditPt(v); setEditPr(v); setEditPb(v); setEditPl(v) }}
                    setFound={(v) => { setFoundPt(v); setFoundPr(v); setFoundPb(v); setFoundPl(v) }}
                    found={foundPt} placeholder="-" icon={PaddingIcon()} />
                </div>
              </Show>
              <Show when={paddingMode() === 'hv'}>
                <div class="flex items-center gap-1.5 w-full min-w-0">
                  <DragInput
                    value={editPr} setValue={(v) => { setEditPr(v); setEditPl(v) }}
                    setFound={(v) => { setFoundPr(v); setFoundPl(v) }}
                    found={foundPr} placeholder="水平" icon={HorizontalPaddingIcon()} />
                  <DragInput
                    value={editPt} setValue={(v) => { setEditPt(v); setEditPb(v) }}
                    setFound={(v) => { setFoundPt(v); setFoundPb(v) }}
                    found={foundPt} placeholder="垂直" icon={VerticalPaddingIcon()} />
                </div>
              </Show>
              <Show when={paddingMode() === 'trbl'}>
                {renderTrblGrid(
                  { value: editPt, setValue: setEditPt, setFound: setFoundPt, found: foundPt, placeholder: "上", icon: "↑" },
                  { value: editPr, setValue: setEditPr, setFound: setFoundPr, found: foundPr, placeholder: "右", icon: "→" },
                  { value: editPb, setValue: setEditPb, setFound: setFoundPb, found: foundPb, placeholder: "下", icon: "↓" },
                  { value: editPl, setValue: setEditPl, setFound: setFoundPl, found: foundPl, placeholder: "左", icon: "←" },
                )}
              </Show>
              </Show>

                            <div class="flex items-center justify-between">
                <span class="text-[12px] font-semibold text-slate-500">外边距</span>
                <div class="relative margin-dropdown-area">
                  <button onClick={() => setMarginOpen(!marginOpen())}
                    class="prop-chip h-5 w-5 p-0 flex items-center justify-center">
                    <span class="w-3 h-3"><SettingsIcon /></span>
                  </button>
                  <Show when={marginOpen()}>
                    <div class="absolute right-0 top-full mt-1 z-[301] py-1 w-[100px]"
                      style={{ background: "#fff", border: "1px solid #e2e8f0", "border-radius": "6px", "box-shadow": "0 4px 12px rgba(0,0,0,0.15)" }}
                      onClick={(e) => e.stopPropagation()}>
                      <button onClick={() => { setMarginMode('all'); setMarginOpen(false) }}
                        class="w-full text-left px-3 py-2 text-[12px] text-slate-700 hover:bg-[#F4F4F5]">
                        四周
                      </button>
                      <button onClick={() => { setMarginMode('hv'); setMarginOpen(false) }}
                        class="w-full text-left px-3 py-2 text-[12px] text-slate-700 hover:bg-[#F4F4F5]">
                        水平/垂直
                      </button>
                      <button onClick={() => { setMarginMode('trbl'); setMarginOpen(false) }}
                        class="w-full text-left px-3 py-2 text-[12px] text-slate-700 hover:bg-[#F4F4F5]">
                        上/右/下/左
                      </button>
                    </div>
                  </Show>
                </div>
              </div>
              <Show when={marginMode() === 'all'}>
                <div class="flex items-center gap-1.5 w-full min-w-0">
                  <DragInput
                    value={editMt} setValue={(v) => { setEditMt(v); setEditMr(v); setEditMb(v); setEditMl(v) }}
                    setFound={(v) => { setFoundMt(v); setFoundMr(v); setFoundMb(v); setFoundMl(v) }}
                    found={foundMt} placeholder="-" icon={MarginIcon()} min={-9999} />
                </div>
              </Show>
              <Show when={marginMode() === 'hv'}>
                <div class="flex items-center gap-1.5 w-full min-w-0">
                  <DragInput
                    value={editMr} setValue={(v) => { setEditMr(v); setEditMl(v) }}
                    setFound={(v) => { setFoundMr(v); setFoundMl(v) }}
                    found={foundMr} placeholder="水平" icon={HorizontalPaddingIcon()} min={-9999} />
                  <DragInput
                    value={editMt} setValue={(v) => { setEditMt(v); setEditMb(v) }}
                    setFound={(v) => { setFoundMt(v); setFoundMb(v) }}
                    found={foundMt} placeholder="垂直" icon={VerticalPaddingIcon()} min={-9999} />
                </div>
              </Show>
              <Show when={marginMode() === 'trbl'}>
                {renderTrblGrid(
                  { value: editMt, setValue: setEditMt, setFound: setFoundMt, found: foundMt, placeholder: "上", icon: "↑", min: -9999 },
                  { value: editMr, setValue: setEditMr, setFound: setFoundMr, found: foundMr, placeholder: "右", icon: "→", min: -9999 },
                  { value: editMb, setValue: setEditMb, setFound: setFoundMb, found: foundMb, placeholder: "下", icon: "↓", min: -9999 },
                  { value: editMl, setValue: setEditMl, setFound: setFoundMl, found: foundMl, placeholder: "左", icon: "←", min: -9999 },
                )}
              </Show>
            </div>

            {/* <div class="grid gap-2 py-2 border-slate-100 min-w-0">

            </div> */}

            {/* 宽高组：图标类组件不展示（宽高由图标弹窗确认时写入），其余组件保持原样 */}
            <Show when={!isIconComponent()}>
              <div class="grid gap-2 py-2 border-slate-100 min-w-0 border-t -mx-4 px-4 border-[#e5e7eb]">
                <span class="text-[12px] font-semibold text-slate-500">宽高</span>
                <div class="flex items-center gap-1.5 w-full min-w-0">
                  <DragInput value={editWidthPx} setValue={setEditWidthPx} setFound={setFoundWidthPx} found={foundWidthPx} placeholder="宽" icon="W" />
                  <DragInput value={editHeightPx} setValue={setEditHeightPx} setFound={setFoundHeightPx} found={foundHeightPx} placeholder="高" icon="H" />
                </div>
                <div class="grid grid-cols-2 gap-x-2 gap-y-1">
                  <label class="flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={fillWidth()} onChange={(e) => { if (e.currentTarget.checked) { setFillWidth(true); setHugWidth(false) } else revertGroup('width', 'fill') }} />
                    <span class="text-[10px] text-slate-500">填充宽度</span>
                  </label>
                  <label class="flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={fillHeight()} onChange={(e) => { if (e.currentTarget.checked) { setFillHeight(true); setHugHeight(false) } else revertGroup('height', 'fill') }} />
                    <span class="text-[10px] text-slate-500">填充高度</span>
                  </label>
                  <label class="flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={hugWidth()} onChange={(e) => { if (e.currentTarget.checked) { setHugWidth(true); setFillWidth(false) } else revertGroup('width', 'hug') }} />
                    <span class="text-[10px] text-slate-500">适应宽度</span>
                  </label>
                  <label class="flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={hugHeight()} onChange={(e) => { if (e.currentTarget.checked) { setHugHeight(true); setFillHeight(false) } else revertGroup('height', 'hug') }} />
                    <span class="text-[10px] text-slate-500">适应高度</span>
                  </label>
                  <label class="flex items-center gap-1 cursor-pointer col-span-2">
                    <input type="checkbox" checked={clipContent()} onChange={(e) => setClipContent(e.currentTarget.checked)} />
                    <span class="text-[10px] text-slate-500">裁剪内容</span>
                  </label>
                </div>
              </div>
            </Show>

            <Show when={isTextElement()}>
            <div class="grid gap-2 py-2 border-slate-100 min-w-0 border-t -mx-4 px-4 border-[#e5e7eb]">
              <span class="text-[12px] font-semibold text-slate-500">外观</span>
              <div class="flex items-center gap-1.5 w-full min-w-0">
                <DragInput value={editOpacity} setValue={setEditOpacity} setFound={setFoundOpacity} found={foundOpacity} placeholder="透明度" max={100} icon={OpacityIcon()} suffixIcon="%"/>
                <DragInput value={editRadius} setValue={setEditRadius} setFound={setFoundRadius} found={foundRadius} placeholder="圆角" display={cornerOpen() && (foundRadiusTl() || foundRadiusTr() || foundRadiusBr() || foundRadiusBl()) ? 'mixed' : undefined} icon={CornerCurveIcon()} suffixIcon={BorderRadiusIcon()} />
                <button onClick={() => setCornerOpen(!cornerOpen())}
                  class={cornerOpen() ? 'prop-chip-active h-6 w-6 p-0 flex items-center justify-center shrink-0' : 'prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0'}>
                  <span class="text-[10px]">◱</span>
                </button>
              </div>
              <Show when={cornerOpen()}>
                {renderTrblGrid(
                  { value: editRadiusTl, setValue: setEditRadiusTl, setFound: setFoundRadiusTl, found: foundRadiusTl, placeholder: "左上", icon: TopLeftBorderRadiusIcon() },
                  { value: editRadiusTr, setValue: setEditRadiusTr, setFound: setFoundRadiusTr, found: foundRadiusTr, placeholder: "右上", icon: TopRightBorderRadiusIcon() },
                  { value: editRadiusBl, setValue: setEditRadiusBl, setFound: setFoundRadiusBl, found: foundRadiusBl, placeholder: "左下", icon: BottomLeftBorderRadiusIcon() },
                  { value: editRadiusBr, setValue: setEditRadiusBr, setFound: setFoundRadiusBr, found: foundRadiusBr, placeholder: "右下", icon: BottomRightBorderRadiusIcon() },
                  true,
                )}
              </Show>
            </div>
            </Show>

            <Show when={isTextElement()}>
            <div class="pt-2 border-t -mx-4 px-4 border-[#e5e7eb]">
               <ColorPicker value={editBgColor()} onChange={setEditBgColor} onTokenChange={setBgColorToken} label="背景色" tokens={BG_COLOR_TOKENS} placeholder="无" />
            </div>

            <div class="flex items-center gap-2 pb-2 -mx-4 px-4">
              <label class="text-[12px] font-semibold text-slate-500 w-14 shrink-0">背景图</label>
              <button onClick={openBgPicker} class="flex items-center gap-4 h-6 py-2 px-2 rounded-[4px] bg-[#F4F4F5] text-[10px] text-slate-600 hover:bg-[#E4E4E7] w-full whitespace-nowrap transition-colors">
                <ImageUploadIcon />
                <span>上传</span>
              </button>
              <Show when={editBgUrl() && editBgUrl() !== 'none'}>
                <span class="text-[10px] text-slate-500 truncate flex-1">{editBgUrl()}</span>
              </Show>
              <Show when={editBgUrl() && editBgUrl() !== 'none'}>
                <button onClick={() => setEditBgUrl('')} class="text-xs text-slate-400 hover:text-slate-600 ml-auto">✕</button>
              </Show>
            </div>

            <div class="grid gap-2 py-2 border-slate-100 min-w-0 border-t -mx-4 px-4 border-[#e5e7eb]">
              <span class="text-[12px] font-semibold text-slate-500">文字</span>
              <div class="flex items-center gap-1.5 w-full min-w-0">
                <span class="text-[10px] text-slate-400 w-8 shrink-0">字体</span>
                <CustomSelect
                  value={editFontFamily()}
                  options={[{ label: 'Default', value: '' }, { label: 'Sans', value: 'sans' }, { label: 'Serif', value: 'serif' }, { label: 'Mono', value: 'mono' }]}
                  onChange={(v) => setEditFontFamily(v)}
                />
              </div>
              <div class="flex items-center gap-1.5 w-full min-w-0">
                <span class="text-[10px] text-slate-400 w-8 shrink-0">字重</span>
                <CustomSelect
                  value={String(editFontWeight())}
                  options={[
                    { label: 'Thin', value: '100' },
                    { label: 'Extra Light', value: '200' },
                    { label: 'Light', value: '300' },
                    { label: 'Regular', value: '400' },
                    { label: 'Medium', value: '500' },
                    { label: 'Semi Bold', value: '600' },
                    { label: 'Bold', value: '700' },
                    { label: 'Extra Bold', value: '800' },
                    { label: 'Black', value: '900' },
                  ]}
                  onChange={(v) => { setEditFontWeight(Number(v)); setFoundFontWeight(true) }}
                />
              </div>
              <div class="flex items-center gap-1.5 w-full min-w-0">
                <span class="text-[10px] text-slate-400 w-8 shrink-0">字号</span>
                <DragInput value={editFontSize} setValue={setEditFontSize} setFound={setFoundFontSize} found={foundFontSize} placeholder="字号" icon={"S"} />
              </div>

              <ColorPicker value={editTextColor()} onChange={setEditTextColor} onTokenChange={setTextColorToken} label="文字色" tokens={TEXT_COLOR_TOKENS} />

              <div class="flex items-center gap-1.5 w-full min-w-0">
                <div class="flex flex-col gap-0.5 flex-1 min-w-0">
                  <span class="text-[10px] text-slate-400">行高</span>
                  <DragInput value={() => editLineHeight() === 'auto' ? 0 : parseFloat(editLineHeight()) || 0} setValue={(v) => { const suf = (editLineHeight().match(/(px|rem|em)$/) ?? [])[1] ?? ''; setEditLineHeight(v + suf) }} setFound={() => { }} found={() => editLineHeight() !== '' && editLineHeight() !== 'auto'} placeholder="auto" flex1={false} icon={LineHeightIcon()} />
                </div>
                <div class="flex flex-col gap-0.5 flex-1 min-w-0">
                  <span class="text-[10px] text-slate-400">字间距</span>
                  <DragInput value={editLetterSpacing} setValue={setEditLetterSpacing} setFound={() => { }} found={() => true} placeholder="0" flex1={false} icon={LetterSpacingIcon()} />
                </div>
              </div>
              <div class="flex items-start gap-2 w-full min-w-0">
                <div class="flex flex-col gap-0.5 flex-4 min-w-0">
                  <span class="text-[10px] text-slate-400">水平对齐</span>
                  <div class="flex gap-0.5 rounded-[6px] bg-[#E4E4E7] p-[1px]">
                    {(['left', 'center', 'right', 'justify'] as const).map(a => (
                      <button onClick={() => setEditAlign(a === editAlign() ? '' : a)} title={{ left: '左对齐', center: '居中', right: '右对齐', justify: '两端' }[a]}
                        class={editAlign() === a ? 'prop-chip-active h-5 flex-1 flex items-center justify-center p-0' : 'prop-chip h-5 flex-1 flex items-center justify-center p-0'}>
                        <HAlignIcon value={a} />
                      </button>
                    ))}
                  </div>
                </div>
                <div class="flex flex-col gap-0.5 flex-3 min-w-0">
                  <span class="text-[10px] text-slate-400">垂直对齐</span>
                  <div class="flex gap-0.5 rounded-[6px] bg-[#E4E4E7] p-[1px]">
                    {(['start', 'center', 'end'] as const).map(a => (
                      <button onClick={() => setEditVAlign(a === editVAlign() ? '' : a)} title={{ start: '顶部对齐', center: '居中', end: '底部对齐' }[a]}
                        class={editVAlign() === a ? 'prop-chip-active h-5 flex-1 flex items-center justify-center p-0' : 'prop-chip h-5 flex-1 flex items-center justify-center p-0'}>
                        <VAlignIcon value={a} />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div class="grid gap-2 pt-2 border-slate-100 min-w-0 border-t -mx-4 px-4 border-[#e5e7eb]">
              <div class="flex items-center justify-between">
                <span class="text-[12px] font-semibold text-slate-500">描边</span>
                <button onClick={() => { setStrokes([...strokes, { id: ++strokeIdCounter, color: '#000000', visible: true, position: 'center', width: 1, widthTop: 0, widthRight: 0, widthBottom: 0, widthLeft: 0, foundWidth: true, foundWidthTop: false, foundWidthRight: false, foundWidthBottom: false, foundWidthLeft: false, individualOpen: false }]) }}
                  class="prop-chip h-5 w-5 p-0 flex items-center justify-center">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3v10M3 8h10" /></svg>
                </button>
              </div>
              <For each={strokes}>
                {(s) => {
                  return (
                    <>
                      <div class="flex items-center gap-1.5 w-full min-w-0">
                        <div class="flex items-center gap-1.5 bg-[#f5f7fa] rounded-sm px-1.5 h-6">
                          <div class="relative shrink-0 w-3.5 h-3.5 rounded-[1px] overflow-hidden" style={{ background: s.color }}>
                            <input type="color" value={s.color}
                              onInput={(e) => { const i = strokes.findIndex(x => x.id === s.id); if (i >= 0) setStrokes(i, 'color', e.currentTarget.value) }}
                              class="absolute inset-0 opacity-0 w-full h-full cursor-pointer" />
                          </div>
                          <span class="text-[12px] text-slate-600 font-mono">{s.color}</span>
                        </div>
                        <button onClick={() => { const i = strokes.findIndex(x => x.id === s.id); if (i >= 0) setStrokes(i, 'visible', !strokes[i].visible) }}
                          class="prop-chip h-5 w-5 p-0 flex items-center justify-center shrink-0">
                          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                            {s.visible
                              ? <><path d="M2 8s2-5 6-5 6 5 6 5-2 5-6 5-6-5-6-5z" /><circle cx="8" cy="8" r="2" /></>
                              : <><path d="M1 1l14 14M4 4c-1.3.8-2.5 2-3 4 0 0 2 5 6 5 1.5 0 2.8-.5 3.8-1.2M14 12c1.3-.8 2.5-2 3-4 0 0-2-5-6-5-1.5 0-2.8.5-3.8 1.2" /></>
                            }
                          </svg>
                        </button>
                        <button onClick={() => setStrokes(strokes.filter(x => x.id !== s.id))}
                          class="prop-chip h-5 w-5 p-0 flex items-center justify-center shrink-0">
                          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8h10" /></svg>
                        </button>
                      </div>
                      <div class="flex items-center gap-1.5 w-full min-w-0">
                        <CustomSelect
                          value={s.position}
                          options={[{ label: '居中', value: 'center' }, { label: '内部', value: 'inside' }, { label: '外部', value: 'outside' }]}
                          onChange={(v) => { const i = strokes.findIndex(x => x.id === s.id); if (i >= 0) setStrokes(i, 'position', v as 'center' | 'inside' | 'outside') }}
                        />
                        <DragInput value={() => s.width} setValue={(v) => { const i = strokes.findIndex(x => x.id === s.id); if (i >= 0) { setStrokes(i, 'width', v); setStrokes(i, 'foundWidth', true) } }} setFound={() => { }} found={() => s.foundWidth} placeholder="宽度" display={s.individualOpen && (s.foundWidthTop || s.foundWidthRight || s.foundWidthBottom || s.foundWidthLeft) ? 'mixed' : undefined} />
                        <button onClick={() => { const i = strokes.findIndex(x => x.id === s.id); if (i >= 0) setStrokes(i, 'individualOpen', !strokes[i].individualOpen) }}
                          class={s.individualOpen ? 'prop-chip-active h-6 w-6 p-0 flex items-center justify-center shrink-0' : 'prop-chip h-6 w-6 p-0 flex items-center justify-center shrink-0'}>
                          <span class="text-[10px]">◱</span>
                        </button>
                      </div>
                      <Show when={s.individualOpen}>
                        {renderTrblGrid(
                          { value: () => s.widthTop, setValue: (v) => { const i = strokes.findIndex(x => x.id === s.id); if (i >= 0) { setStrokes(i, 'widthTop', v); setStrokes(i, 'foundWidthTop', true) } }, setFound: () => { }, found: () => s.foundWidthTop, placeholder: "上" },
                          { value: () => s.widthRight, setValue: (v) => { const i = strokes.findIndex(x => x.id === s.id); if (i >= 0) { setStrokes(i, 'widthRight', v); setStrokes(i, 'foundWidthRight', true) } }, setFound: () => { }, found: () => s.foundWidthRight, placeholder: "右" },
                          { value: () => s.widthBottom, setValue: (v) => { const i = strokes.findIndex(x => x.id === s.id); if (i >= 0) { setStrokes(i, 'widthBottom', v); setStrokes(i, 'foundWidthBottom', true) } }, setFound: () => { }, found: () => s.foundWidthBottom, placeholder: "下" },
                          { value: () => s.widthLeft, setValue: (v) => { const i = strokes.findIndex(x => x.id === s.id); if (i >= 0) { setStrokes(i, 'widthLeft', v); setStrokes(i, 'foundWidthLeft', true) } }, setFound: () => { }, found: () => s.foundWidthLeft, placeholder: "左" },
                          true,
                        )}
                      </Show>
                    </>
                  )
                }}
              </For>
            </div>

            <div class="grid gap-2 pt-2 border-slate-100 min-w-0 border-t -mx-4 px-4 border-[#e5e7eb]">
              <div class="flex items-center justify-between">
                <span class="text-[12px] font-semibold text-slate-500">效果</span>
                <button onClick={() => { setEffects([...effects, { id: ++effectIdCounter, type: 'drop-shadow', visible: true, expanded: false, color: '#000000', opacity: 100, blur: 0, offsetX: 2, offsetY: 2, foundBlur: false, foundOffsetX: true, foundOffsetY: true, layerBlur: 0, foundLayerBlur: false, bgBlur: 0, foundBgBlur: false }]) }}
                  class="prop-chip h-5 w-5 p-0 flex items-center justify-center">
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3v10M3 8h10" /></svg>
                </button>
              </div>
              <For each={effects}>
                {(e) => {
                  let triggerRef!: HTMLButtonElement
                  let popupRef!: HTMLDivElement
                  const [panelPos, setPanelPos] = createSignal({ x: 0, y: 0 })
                  createEffect(() => {
                    if (!e.expanded) return
                    const handler = (ev: MouseEvent) => {
                      if (popupRef && !popupRef.contains(ev.target as Node)) {
                        const i = effects.findIndex(x => x.id === e.id)
                        if (i >= 0) setEffects(i, 'expanded', false)
                      }
                    }
                    if (triggerRef) {
                      const rect = triggerRef.getBoundingClientRect()
                      const estW = 200, estH = 200
                      const fitsLeft = rect.left - estW - 8 >= 0
                      const x = Math.min(fitsLeft ? rect.left - estW - 8 : rect.right + 8, window.innerWidth - estW - 4)
                      const fitsDown = rect.bottom + estH <= window.innerHeight
                      const y = Math.max(4, fitsDown ? rect.top : rect.bottom - estH)
                      setPanelPos({ x, y })
                      requestAnimationFrame(() => {
                        if (!popupRef) return
                        const pr = popupRef.getBoundingClientRect()
                        if (!pr.height) return
                        const reFitsDown = rect.bottom + pr.height <= window.innerHeight
                        const ay = Math.max(4, reFitsDown ? rect.top : rect.bottom - pr.height)
                        setPanelPos({ x, y: ay })
                      })
                    }
                    document.addEventListener('mousedown', handler)
                    onCleanup(() => document.removeEventListener('mousedown', handler))
                  })
                  return (
                    <div class="relative">
                      <div class="flex items-center gap-1.5 w-full min-w-0">
                        <button ref={triggerRef} onClick={(ev) => { ev.stopPropagation(); const i = effects.findIndex(x => x.id === e.id); if (i >= 0) setEffects(i, 'expanded', !e.expanded) }}
                          class={e.expanded ? 'prop-chip-active h-5 w-5 p-0 flex items-center justify-center shrink-0' : 'prop-chip h-5 w-5 p-0 flex items-center justify-center shrink-0'}>
                          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 2l2 2-8 8H4v-2l8-8z" /></svg>
                        </button>
                        <CustomSelect
                          value={e.type}
                          options={[{ label: '阴影', value: 'drop-shadow' }, { label: '模糊', value: 'layer-blur' }, { label: '背景模糊', value: 'background-blur' }]}
                          onChange={(v) => { const i = effects.findIndex(x => x.id === e.id); if (i >= 0) setEffects(i, 'type', v as 'drop-shadow' | 'layer-blur' | 'background-blur') }}
                        />
                        <button onClick={() => { const i = effects.findIndex(x => x.id === e.id); if (i >= 0) setEffects(i, 'visible', !effects[i].visible) }}
                          class="prop-chip h-5 w-5 p-0 flex items-center justify-center shrink-0">
                          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                            {e.visible
                              ? <><path d="M2 8s2-5 6-5 6 5 6 5-2 5-6 5-6-5-6-5z" /><circle cx="8" cy="8" r="2" /></>
                              : <><path d="M1 1l14 14M4 4c-1.3.8-2.5 2-3 4 0 0 2 5 6 5 1.5 0 2.8-.5 3.8-1.2M14 12c1.3-.8 2.5-2 3-4 0 0-2-5-6-5-1.5 0-2.8.5-3.8 1.2" /></>
                            }
                          </svg>
                        </button>
                        <button onClick={() => setEffects(effects.filter(x => x.id !== e.id))}
                          class="prop-chip h-5 w-5 p-0 flex items-center justify-center shrink-0">
                          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8h10" /></svg>
                        </button>
                      </div>
                      <Show when={e.expanded}>
                        <Portal>
                          <div ref={popupRef} class="fixed z-[302] py-2 px-3 w-[200px]"
                            style={{ left: panelPos().x + 'px', top: panelPos().y + 'px', background: "#fff", border: "1px solid #e2e8f0", "border-radius": "6px", "box-shadow": "0 4px 12px rgba(0,0,0,0.15)" }}
                            onMouseDown={(ev) => ev.stopPropagation()}>
                            <Show when={e.type === 'drop-shadow'} fallback={
                              <Show when={e.type === 'layer-blur'} fallback={
                                <div class="flex flex-col gap-1.5">
                                  <span class="text-[12px] font-semibold text-slate-500">背景模糊</span>
                                  <DragInput value={() => e.bgBlur} setValue={(v) => { const i = effects.findIndex(x => x.id === e.id); if (i >= 0) { setEffects(i, 'bgBlur', v); setEffects(i, 'foundBgBlur', true) } }} setFound={() => { }} found={() => e.foundBgBlur} placeholder="模糊值" />
                                </div>
                              }>
                                <div class="flex flex-col gap-1.5">
                                  <span class="text-[12px] font-semibold text-slate-500">模糊</span>
                                  <DragInput value={() => e.layerBlur} setValue={(v) => { const i = effects.findIndex(x => x.id === e.id); if (i >= 0) { setEffects(i, 'layerBlur', v); setEffects(i, 'foundLayerBlur', true) } }} setFound={() => { }} found={() => e.foundLayerBlur} placeholder="模糊值" />
                                </div>
                              </Show>
                            }>
                              <div class="flex flex-col gap-1.5">
                                <span class="text-[12px] font-semibold text-slate-500">阴影</span>
                                <div class="flex items-center gap-1.5">
                                  <div class="relative shrink-0 w-5 h-5 rounded-sm border border-slate-200 overflow-hidden" style={{ background: e.color }}>
                                    <input type="color" value={e.color}
                                      onInput={(ev) => { const i = effects.findIndex(x => x.id === e.id); if (i >= 0) setEffects(i, 'color', ev.currentTarget.value) }}
                                      class="absolute inset-0 opacity-0 w-full h-full cursor-pointer" />
                                  </div>
                                  <input type="text" value={e.color}
                                    onInput={(ev) => { const i = effects.findIndex(x => x.id === e.id); if (i >= 0) setEffects(i, 'color', ev.currentTarget.value) }}
                                    class="font-mono flex-1 min-w-0 bg-transparent outline-none text-[12px] h-6 border-0 shadow-none" />
                                  <DragInput value={() => e.opacity} setValue={(v) => { const i = effects.findIndex(x => x.id === e.id); if (i >= 0) setEffects(i, 'opacity', Math.max(0, Math.min(100, v))) }} setFound={() => { }} found={() => true} placeholder="100%" max={100} suffix="%" />
                                </div>
                                <DragInput value={() => e.blur} setValue={(v) => { const i = effects.findIndex(x => x.id === e.id); if (i >= 0) { setEffects(i, 'blur', v); setEffects(i, 'foundBlur', true) } }} setFound={() => { }} found={() => e.foundBlur} placeholder="模糊值" />
                                <div class="flex items-center gap-1.5">
                                  <DragInput value={() => e.offsetX} setValue={(v) => { const i = effects.findIndex(x => x.id === e.id); if (i >= 0) { setEffects(i, 'offsetX', v); setEffects(i, 'foundOffsetX', true) } }} setFound={() => { }} found={() => e.foundOffsetX} placeholder="X" />
                                  <DragInput value={() => e.offsetY} setValue={(v) => { const i = effects.findIndex(x => x.id === e.id); if (i >= 0) { setEffects(i, 'offsetY', v); setEffects(i, 'foundOffsetY', true) } }} setFound={() => { }} found={() => e.foundOffsetY} placeholder="Y" />
                                </div>
                              </div>
                            </Show>
                          </div>
                        </Portal>
                      </Show>
                    </div>
                  )
                }}
              </For>
            </div>
            </Show>
          </Show>

          <Show when={iconPickerOpen() && iconPickerKey()}>
            <IconPickerPopup
              current={(editProps as Record<string, string>)[iconPickerKey()!] ?? ''}
              currentId={(editProps as Record<string, string>)[`${iconPickerKey()!}Id`]}
              currentCustom={iconCustomFlag(iconPickerKey()!)}
              mode={iconPickerMode(iconPickerKey()!)}
              sessionId={props.sessionId}
              htmlFilePath={props.htmlFilePath}
              initialSize={(editProps as Record<string, string>)[`${iconPickerKey()!}Size`]
                ?? (editHeightPx() || editWidthPx() ? String(editHeightPx() || editWidthPx()) : undefined)
                ?? (editProps as Record<string, string>)['size']
                ?? '24'}
              initialStyle={(editProps as Record<string, string>)[`${iconPickerKey()!}Style`] ?? (editProps as Record<string, string>)['shape']}
              initialColor={(editProps as Record<string, string>)[`${iconPickerKey()!}Color`] ?? (editProps as Record<string, string>)['color']}
              anchor={iconPickerAnchor()}
              onPick={handleIconPick}
              onClose={() => setIconPickerOpen(false)}
            />
          </Show>

        </div>
      </div>
    </Show>
  )
}
