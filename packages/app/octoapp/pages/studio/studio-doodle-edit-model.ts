// 涂鸦编辑中的工具
export type DoodleTool = "select" | "rect-select" | "brush" | "eraser" | "text" | "rect"

// 画布内的图片容器：588×500，在画布内水平、垂直居中
export const IMAGE_CONTAINER = { width: 588, height: 500 }

// 涂鸦编辑使用的模型：Seedream 5.0 Pro。涂鸦编辑的入口只在这个模型下显示，图片设置按它计算尺寸范围和默认尺寸；
// 交互编辑的记录也按它保存，不随会话输入区当前选择的模型变化
export const DOODLE_EDIT_STYLE_MODEL = "seedream-5-pro"

// 矩形框选框出的主体物（要修改的位置）：范围用内容坐标（相对图片容器左上角），thumb 是这块内容的缩略图（图片数据地址），
// name 是主体识别给出的名称（例如「戴墨镜的吐司主唱角色」），手动框选的没有
export type DoodleRegion = Bounds & { id: string; thumb: string; name?: string }

// 主体识别（图层拆分）识别出的一个主体：带透明底的图片，以及它在图上的位置 bbox——
// 归一化坐标（0~1000）的 [左, 上, 右, 下]
export type DoodleLayer = { image: string; name?: string; description?: string; bbox: [number, number, number, number] }

// 最多可以框选的主体物数量
export const REGION_LIMIT = 6
// 点选主体物时，以点击的位置为中心选中一个这么大的正方形
export const REGION_PICK_SIZE = 30

export function createRegion(bounds: Bounds, thumb: string, name?: string): DoodleRegion {
  return { id: createElementId(), x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, thumb, ...(name ? { name } : {}) }
}

// 参考图在图片容器（最大 588×500）里的显示范围：保持宽高比，宽、高都不超出容器，并放在容器中央。
// 图片超出容器时按较小的缩放比例缩到容器内；图片小于容器的最大宽高时按原始尺寸显示（不放大）。
// 主体识别给出的范围是相对图片本身的，换算成容器里的范围时要按它来算
export function imageDisplayBounds(imageWidth: number, imageHeight: number): Bounds {
  if (!(imageWidth > 0) || !(imageHeight > 0)) return { x: 0, y: 0, width: IMAGE_CONTAINER.width, height: IMAGE_CONTAINER.height }
  const scale = Math.min(1, IMAGE_CONTAINER.width / imageWidth, IMAGE_CONTAINER.height / imageHeight)
  // 限制在容器的尺寸以内：缩放的结果可能带有极小的舍入误差（例如比容器高出不到一亿亿分之一）
  const width = Math.min(imageWidth * scale, IMAGE_CONTAINER.width)
  const height = Math.min(imageHeight * scale, IMAGE_CONTAINER.height)
  return { x: (IMAGE_CONTAINER.width - width) / 2, y: (IMAGE_CONTAINER.height - height) / 2, width, height }
}

// 涂鸦编辑打开时预先放进画布的图片元素（图层分离拆分出的各个图层）：left、top、width、height 是相对原图显示范围的百分比（0~100），
// 放入画布后与上传到涂鸦编辑的图片一样是可以拖动、缩放、擦除和删除的元素
export type DoodleInitialImage = {
  src: string
  left: number
  top: number
  width: number
  height: number
  name?: string
}

export function initialDoodleImageElements(
  images: readonly DoodleInitialImage[],
  imageWidth: number,
  imageHeight: number,
): Extract<DoodleElement, { type: "image" }>[] {
  const area = imageDisplayBounds(imageWidth, imageHeight)
  return images.flatMap((item) => {
    const width = (item.width / 100) * area.width
    const height = (item.height / 100) * area.height
    if (!(width > 0) || !(height > 0)) return []
    return [{
      id: createElementId(),
      type: "image" as const,
      src: item.src,
      x: area.x + (item.left / 100) * area.width,
      y: area.y + (item.top / 100) * area.height,
      width,
      height,
    }]
  })
}

// 主体范围（归一化坐标 0~1000，相对图片本身）换算成图片容器里的范围。image 是参考图在容器里的显示范围（见 imageDisplayBounds）
export function layerBounds([left, top, right, bottom]: DoodleLayer["bbox"], image: Bounds): Bounds {
  return {
    x: image.x + (left / 1000) * image.width,
    y: image.y + (top / 1000) * image.height,
    width: ((right - left) / 1000) * image.width,
    height: ((bottom - top) / 1000) * image.height,
  }
}

// 点选主体物时，点击的位置（内容坐标，相对图片容器左上角）落在哪个识别出的主体上；多个主体重叠时取排在后面的那个。
// 点击的位置先换算成相对图片的归一化坐标再判断，所以点在图片之外（参考图周围的留白）时不会选中任何主体。
// 返回这个主体和它在图片容器里的范围；没有落在任何主体上时不返回
export function layerAtPoint(layers: DoodleLayer[], x: number, y: number, image: Bounds) {
  const px = ((x - image.x) / image.width) * 1000
  const py = ((y - image.y) / image.height) * 1000
  const layer = layers
    .slice()
    .reverse()
    .find((item) => {
      const [left, top, right, bottom] = item.bbox
      return px >= left && px <= right && py >= top && py <= bottom
    })
  return layer && { layer, bounds: layerBounds(layer.bbox, image) }
}

// 把一个点限制在范围内
function clampPosition(position: number, size: number, start: number, length: number) {
  const end = start + length - size
  if (end <= start) return start
  return Math.max(start, Math.min(end, position))
}

// 把一个范围限制在另一个范围内：超出另一个范围的部分被裁掉
export function clampBounds(bounds: Bounds, area: Bounds): Bounds {
  const left = Math.max(area.x, Math.min(area.x + area.width, bounds.x))
  const top = Math.max(area.y, Math.min(area.y + area.height, bounds.y))
  const right = Math.max(left, Math.min(area.x + area.width, bounds.x + bounds.width))
  const bottom = Math.max(top, Math.min(area.y + area.height, bounds.y + bounds.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

// 点选主体物：以点击的位置为中心取一个正方形，限制在图片的显示范围内
export function regionAtPoint(x: number, y: number, area: Bounds = { x: 0, y: 0, width: IMAGE_CONTAINER.width, height: IMAGE_CONTAINER.height }): Bounds {
  const width = Math.min(REGION_PICK_SIZE, area.width)
  const height = Math.min(REGION_PICK_SIZE, area.height)
  return {
    x: clampPosition(x - width / 2, width, area.x, area.width),
    y: clampPosition(y - height / 2, height, area.y, area.height),
    width,
    height,
  }
}

// 拖出的框足够大才算框选了一个主体物；只是点了一下的按点选处理
export function isMarqueeRegion(bounds: Bounds) {
  return bounds.width >= DOODLE_DEFAULTS.minSize && bounds.height >= DOODLE_DEFAULTS.minSize
}

// 主体物框选范围的四个角：每个角上有一个小方块，按住它拖动可以改变框选的大小
export type RegionCorner = "nw" | "ne" | "sw" | "se"
const REGION_CORNERS: readonly RegionCorner[] = ["nw", "ne", "sw", "se"]

// 鼠标是否停在某个主体物框选范围四角的小方块上。小方块画在范围的四个角上、大小不随缩放变化，
// 所以按画布坐标判断（frame 是范围在画布上的位置，x、y 是鼠标在画布上的位置）；返回停住的那个角
export function hitRegionCorner(frame: Bounds, x: number, y: number): RegionCorner | undefined {
  return REGION_CORNERS.find((corner) => {
    const [cornerX, cornerY] = handlePosition(frame, corner)
    return Math.abs(x - cornerX) <= 5 && Math.abs(y - cornerY) <= 5
  })
}

// 按住框选范围内部拖动后的新范围：整体移动 dx、dy（内容坐标），限制在图片的显示范围内
export function moveRegion(origin: Bounds, dx: number, dy: number, area: Bounds = { x: 0, y: 0, width: IMAGE_CONTAINER.width, height: IMAGE_CONTAINER.height }): Bounds {
  return {
    ...origin,
    x: clampPosition(origin.x + dx, origin.width, area.x, area.width),
    y: clampPosition(origin.y + dy, origin.height, area.y, area.height),
  }
}

// 按住四角的小方块拖动后的新范围：对角固定不动，被拖动的角跟随指针，不保持宽高比（方便贴合主体物）；
// 最小尺寸与框选时相同；指针拖过对角时范围翻转。传入 area 时范围限制在图片的显示范围内
export function resizeRegion(
  origin: Bounds,
  corner: RegionCorner,
  x: number,
  y: number,
  area?: Bounds,
): Bounds {
  const anchorX = corner === "nw" || corner === "sw" ? origin.x + origin.width : origin.x
  const anchorY = corner === "nw" || corner === "ne" ? origin.y + origin.height : origin.y
  const offsetX = x - anchorX
  const offsetY = y - anchorY
  const width = Math.max(DOODLE_DEFAULTS.minSize, Math.abs(offsetX))
  const height = Math.max(DOODLE_DEFAULTS.minSize, Math.abs(offsetY))
  const bounds = { x: offsetX < 0 ? anchorX - width : anchorX, y: offsetY < 0 ? anchorY - height : anchorY, width, height }
  return area ? clampBounds(bounds, area) : bounds
}

// 点击发送时交给页面去发送的内容：编辑后的整张图片、要修改的内容、生成分辨率、图片设置，以及框选的主体物。
// prompt 是输入框里的内容（其中的主体物写成 @主体N）；editPrompt 是发给模型的提示词，主体物用坐标指定（见 interactiveEditPrompt）。
// 图片设置与会话区的图片设置相同：aspectRatio 是选择的比例；isCustom 为 true 时表示选了「自定义」，
// width、height 是输出图片的宽高（预设比例下是当前分辨率与比例对应的尺寸，自定义时是填写的宽高）；
// count 是生成图片的数量（1~4）。
// state 是发送前的完整状态，页面把它随生成记录保存，点击「重新编辑」时用它恢复弹框。
// 主体物：序号从 1 开始，名称是「主体N」，位置是相对整张图片的比例（0~1），image 是这块内容的图片
export type DoodleSendRequest = {
  prompt: string
  editPrompt: string
  resolution: string
  count: 1 | 2 | 3 | 4
  aspectRatio: string
  isCustom: boolean
  width: number
  height: number
  image: string
  state: DoodleEditState
  regions: { index: number; name: string; x: number; y: number; width: number; height: number; image: string }[]
}

// 发送时作为自定义尺寸交给页面的宽高：只在选了「自定义」并且宽高都已填写时返回，否则返回 undefined。
// 页面把「传入了宽高」当作自定义尺寸（记录按自定义尺寸保存，不再保存所选的比例），所以预设比例下不能传；
// 这时输出尺寸由后端按分辨率档位和宽高比查交互编辑的分辨率映射表得到，与图片设置里显示的宽高相同
export function doodleEditOutputSize(request: Pick<DoodleSendRequest, "isCustom" | "width" | "height">) {
  return request.isCustom && request.width > 0 && request.height > 0 ? { width: request.width, height: request.height } : undefined
}

// 发给模型的提示词：输入的文字原样保留，主体物的标记 @主体N 换成交互编辑的写法「图1<bbox>左 上 右 下</bbox>」，
// 坐标是相对整张图片的归一化坐标（0~999，左上角 0 0、右下角 999 999）。输入的内容里没有标记的主体物，在末尾用同样的写法列出它们的位置
export function interactiveEditPrompt(prompt: string, regions: { index: number; x: number; y: number; width: number; height: number }[]) {
  const located = new Set<number>()
  const token = (region: { x: number; y: number; width: number; height: number }) => `图1<bbox>${bboxCoordinates(region)}</bbox>`
  const text = prompt.replace(/@主体(\d+)/g, (mention: string, index: string) => {
    const region = regions.find((item) => item.index === Number(index))
    if (!region) return mention
    located.add(region.index)
    return token(region)
  })
  const rest = regions.filter((region) => !located.has(region.index))
  if (rest.length === 0) return text
  return `${text}。要编辑的位置：${rest.map(token).join("、")}。`
}

// 交互编辑的坐标：按图片宽高换算到 0~999 的整数，与 Seedream 交互编辑指南一致（左上角 0 0、右下角 999 999）
function bboxCoordinates(region: { x: number; y: number; width: number; height: number }) {
  return [region.x, region.y, region.x + region.width, region.y + region.height]
    .map((value) => Math.max(0, Math.min(999, Math.round(value * 1000))))
    .join(" ")
}

// 参考编辑器的画布区域是 792×446，画板显示在其中、四周各留 8px，不放大。
// 画板就是图片本身：长边最多 1080，超过时等比缩小
export const ARTBOARD_MAX_EDGE = 1080
export const REFERENCE_STAGE = { width: 792 - 16, height: 446 - 16 } as const

// 画板在参考编辑器的画布里显示的比例。笔触和橡皮擦的粗细、矩形的描边和圆角、最小尺寸都按画板像素计，
// 它们在屏幕上的大小等于「像素值 × 这个比例」
export function referenceStageScale(imageWidth: number, imageHeight: number) {
  const longEdge = Math.max(imageWidth, imageHeight)
  const capped = longEdge > ARTBOARD_MAX_EDGE ? ARTBOARD_MAX_EDGE / longEdge : 1
  return Math.min(1, REFERENCE_STAGE.width / (imageWidth * capped), REFERENCE_STAGE.height / (imageHeight * capped))
}

// 上传图片的初始大小：不放大原图，最大占图片容器宽高的 82%，并放在容器中央（与参考编辑器一致）。
// scale 是画板在容器里的显示比例：最小尺寸按画板像素计，所以要乘以它；
// area 是图片在内容坐标中的实际显示范围，传入时按它的 82% 计算并居中在它里面
export function fitUploadedImage(
  imageWidth: number,
  imageHeight: number,
  scale = 1,
  area: Bounds = { x: 0, y: 0, width: IMAGE_CONTAINER.width, height: IMAGE_CONTAINER.height },
) {
  const fit = Math.min(1, (area.width * 0.82) / imageWidth, (area.height * 0.82) / imageHeight)
  const width = Math.min(area.width, Math.max(DOODLE_DEFAULTS.minSize * scale, imageWidth * fit))
  const height = Math.min(area.height, Math.max(DOODLE_DEFAULTS.minSize * scale, imageHeight * fit))
  return { width, height, x: area.x + (area.width - width) / 2, y: area.y + (area.height - height) / 2 }
}

// 橡皮擦在笔画上留下的一条擦除轨迹
type ErasePath = { points: number[]; size: number; sealed: boolean }

// 画布上的元素，坐标相对于图片容器左上角
export type DoodleElement =
  | { id: string; type: "stroke"; points: number[]; color: string; size: number; erases: ErasePath[] }
  | { id: string; type: "rect"; x: number; y: number; width: number; height: number; color: string }
  | { id: string; type: "text"; x: number; y: number; width: number; height: number; text: string; color: string; fontSize: number }
  | { id: string; type: "image"; src: string; x: number; y: number; width: number; height: number }

// 默认参数，与参考编辑器一致
export const DOODLE_DEFAULTS = {
  color: "#ee3f38",
  brushSize: 6,
  eraserSize: 6,
  rectCornerRadius: 2,
  // 矩形、文字的最小尺寸：拖拽出的矩形小于它时不生成
  minSize: 12,
  textFontSize: 24,
  textLineHeight: 1.25,
  // 新建文字时文本框的初始尺寸
  textBoxWidth: 104,
  textBoxHeight: 30,
} as const

export type Bounds = { x: number; y: number; width: number; height: number }

export type DoodleText = Extract<DoodleElement, { type: "text" }>

export function createElementId() {
  return crypto.randomUUID()
}

// 图片缩放比例（%）：初始为 100%，每次放大/缩小 10%，最小 10%，放大不设上限。
// 缩放以 100% 时的原图大小为基准，原图、涂鸦内容和上传的图片一起缩放
export const DOODLE_ZOOM = { min: 10, step: 10, default: 100 } as const

// 涂鸦编辑保存的状态的坐标版本：
// 1（以及没有版本号的旧记录）是早期版本，小于图片容器的图片会被放大到填满容器，坐标按放大后的图片计算；
// 2 是当前版本，小于图片容器的图片按原图尺寸显示，不再放大。
export const DOODLE_EDIT_STATE_VERSION = 2

// 涂鸦编辑发送前的完整状态：页面把它随生成记录保存，点击「重新编辑」时用它重新打开涂鸦编辑弹框。
// image 是原图（涂鸦之前的图片）；elements 是画布上的涂鸦内容；regions 是框选的主体物的范围（缩略图重新生成）；
// prompt 是输入框里的内容（主体物写成 @主体N）；x、y、zoom 是原图和所有内容在画布上的偏移和缩放；
// version 是坐标版本（见 DOODLE_EDIT_STATE_VERSION）；其余是分辨率和图片设置
export type DoodleEditState = {
  version: number
  image: string
  elements: DoodleElement[]
  regions: Omit<DoodleRegion, "id" | "thumb">[]
  prompt: string
  resolution: string
  aspectRatio: string
  count: 1 | 2 | 3 | 4
  isCustom: boolean
  width: number
  height: number
  x: number
  y: number
  zoom: number
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

// 一串数是否都是有限的数值，并且两两成对（x、y 坐标）
const isPointList = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length >= 2 && value.length % 2 === 0 && value.every((item) => typeof item === "number" && Number.isFinite(item))

// 从保存的数据里读出一个画布元素；数据不完整时不返回
function parseDoodleElement(value: unknown): DoodleElement | undefined {
  const item = record(value)
  if (!item) return
  const id = text(item.id) ?? createElementId()
  const color = text(item.color)
  if (item.type === "stroke") {
    const size = item.size
    if (!isPointList(item.points) || !color || typeof size !== "number") return
    const erases = (Array.isArray(item.erases) ? item.erases : []).flatMap((erase) => {
      const path = record(erase)
      // 恢复的笔画都是已经画完的，它上面的擦除也都是完成的
      return path && isPointList(path.points) && typeof path.size === "number" ? [{ points: path.points, size: path.size, sealed: true }] : []
    })
    return { id, type: "stroke", points: item.points, color, size, erases }
  }
  const box = [item.x, item.y, item.width, item.height].every((value) => typeof value === "number" && Number.isFinite(value))
  if (!box) return
  const bounds = { x: item.x as number, y: item.y as number, width: item.width as number, height: item.height as number }
  if (item.type === "rect") return color ? { id, type: "rect", ...bounds, color } : undefined
  const src = text(item.src)
  if (item.type === "image") return src ? { id, type: "image", ...bounds, src } : undefined
  const content = text(item.text)
  if (item.type === "text") return color && content !== undefined && typeof item.fontSize === "number" ? { id, type: "text", ...bounds, color, text: content, fontSize: item.fontSize } : undefined
  return undefined
}

// 从生成记录里读出保存的涂鸦编辑状态。记录里的数据可能不完整（例如旧记录没有保存、或者保存的是另一版结构），
// 所以逐项检查：读不出原图时不返回；画布元素和主体物的范围不完整的项被跳过
export function parseDoodleEditState(value: unknown): DoodleEditState | undefined {
  const state = record(value)
  const image = text(state?.image)
  if (!state || !image) return
  const regions = (Array.isArray(state.regions) ? state.regions : []).flatMap((item) => {
    const region = record(item)
    return region && [region.x, region.y, region.width, region.height].every((value) => typeof value === "number" && Number.isFinite(value))
      ? [{ x: region.x as number, y: region.y as number, width: region.width as number, height: region.height as number, ...(text(region.name) ? { name: region.name as string } : {}) }]
      : []
  })
  const dimension = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0)
  const offset = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0)
  const zoom = offset(state.zoom)
  const version =
    typeof state.version === "number" && Number.isFinite(state.version) && state.version >= DOODLE_EDIT_STATE_VERSION
      ? state.version
      : 1
  return {
    version,
    image,
    elements: (Array.isArray(state.elements) ? state.elements : []).flatMap((item) => {
      const element = parseDoodleElement(item)
      return element ? [element] : []
    }),
    regions,
    prompt: text(state.prompt) ?? "",
    resolution: text(state.resolution) ?? "1K",
    aspectRatio: text(state.aspectRatio) ?? "1:1",
    count: state.count === 2 || state.count === 3 || state.count === 4 ? state.count : 1,
    isCustom: state.isCustom === true,
    width: dimension(state.width),
    height: dimension(state.height),
    // 原图在画布上的偏移和缩放：没有保存或者数值无效时取初始值（不偏移、100%）
    x: offset(state.x),
    y: offset(state.y),
    zoom: zoom >= DOODLE_ZOOM.min ? zoom : DOODLE_ZOOM.default,
  }
}

// 旧版本的记录（坐标版本 < 2）：当时小于图片容器的图片会被放大到填满容器，画布元素的坐标按放大后的图片计算；
// 现在小图按原图尺寸显示，直接使用旧坐标会让内容错位甚至落到图片之外。
// 这里按原图的实际宽高把旧坐标换算到当前的显示范围：元素、笔画（含擦除轨迹和粗细）、文字字号、上传的图片和框选范围统一缩放、平移
export function upgradeDoodleEditState(state: DoodleEditState, imageWidth: number, imageHeight: number): DoodleEditState {
  if (state.version >= DOODLE_EDIT_STATE_VERSION) return state
  if (!(imageWidth > 0) || !(imageHeight > 0)) return { ...state, version: DOODLE_EDIT_STATE_VERSION }
  const oldScale = Math.min(IMAGE_CONTAINER.width / imageWidth, IMAGE_CONTAINER.height / imageHeight)
  const newScale = Math.min(1, oldScale)
  // 超过图片容器的图片新旧显示范围相同，不需要换算
  if (!(oldScale > newScale) || !Number.isFinite(oldScale) || !Number.isFinite(newScale)) {
    return { ...state, version: DOODLE_EDIT_STATE_VERSION }
  }
  const ratio = newScale / oldScale
  const oldX = (IMAGE_CONTAINER.width - imageWidth * oldScale) / 2
  const oldY = (IMAGE_CONTAINER.height - imageHeight * oldScale) / 2
  const newX = (IMAGE_CONTAINER.width - imageWidth * newScale) / 2
  const newY = (IMAGE_CONTAINER.height - imageHeight * newScale) / 2
  const mapX = (value: number) => newX + (value - oldX) * ratio
  const mapY = (value: number) => newY + (value - oldY) * ratio
  const mapPoints = (points: number[]) => points.map((value, index) => (index % 2 === 0 ? mapX(value) : mapY(value)))
  return {
    ...state,
    version: DOODLE_EDIT_STATE_VERSION,
    elements: state.elements.map((element) => {
      if (element.type === "stroke") {
        return {
          ...element,
          points: mapPoints(element.points),
          size: element.size * ratio,
          erases: element.erases.map((erase) => ({ ...erase, points: mapPoints(erase.points), size: erase.size * ratio })),
        }
      }
      const bounds = { x: mapX(element.x), y: mapY(element.y), width: element.width * ratio, height: element.height * ratio }
      if (element.type === "text") return { ...element, ...bounds, fontSize: element.fontSize * ratio }
      return { ...element, ...bounds }
    }),
    regions: state.regions.map((region) => ({
      ...region,
      x: mapX(region.x),
      y: mapY(region.y),
      width: region.width * ratio,
      height: region.height * ratio,
    })),
  }
}

// 保存状态里的原图和上传到画布上的图片可能被存成了文件路径：用 resolve（传入地址、返回图片的数据地址）把它们读成数据地址
export async function resolveDoodleEditStateImages(state: DoodleEditState, resolve: (source: string) => Promise<string>): Promise<DoodleEditState> {
  return {
    ...state,
    image: await resolve(state.image),
    elements: await Promise.all(
      state.elements.map(async (element) => (element.type === "image" ? { ...element, src: await resolve(element.src) } : element)),
    ),
  }
}

export function createStroke(x: number, y: number, size: number = DOODLE_DEFAULTS.brushSize, color: string = DOODLE_DEFAULTS.color) {
  return { id: createElementId(), type: "stroke", points: [x, y], color, size, erases: [] } as DoodleElement
}

export function createRect(x: number, y: number, color: string = DOODLE_DEFAULTS.color) {
  return { id: createElementId(), type: "rect", x, y, width: 0, height: 0, color } as DoodleElement
}

export function createText(x: number, y: number, color: string = DOODLE_DEFAULTS.color) {
  return {
    id: createElementId(),
    type: "text",
    x,
    y,
    width: DOODLE_DEFAULTS.textBoxWidth,
    height: DOODLE_DEFAULTS.textBoxHeight,
    text: "",
    color,
    fontSize: DOODLE_DEFAULTS.textFontSize,
  } as DoodleElement
}

// 笔画的外框：包含所有点，并留出半个笔触粗细
export function strokeBounds(points: number[], size: number): Bounds {
  const xs = points.filter((_, index) => index % 2 === 0)
  const ys = points.filter((_, index) => index % 2 === 1)
  const left = Math.min(...xs) - size / 2
  const top = Math.min(...ys) - size / 2
  return { x: left, y: top, width: Math.max(...xs) - left + size / 2, height: Math.max(...ys) - top + size / 2 }
}

export function elementBounds(element: DoodleElement): Bounds {
  if (element.type === "stroke") return strokeBounds(element.points, element.size)
  return { x: element.x, y: element.y, width: element.width, height: element.height }
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax
  const dy = by - ay
  const length = dx * dx + dy * dy
  const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

// 点到笔画的最近距离是否不超过 range
export function isNearStroke(points: number[], x: number, y: number, range: number) {
  for (let index = 0; index + 2 < points.length; index += 2) {
    if (distanceToSegment(x, y, points[index], points[index + 1], points[index + 2], points[index + 3]) <= range) return true
  }
  return points.length >= 2 && Math.hypot(x - points[0], y - points[1]) <= range
}

function contains(bounds: Bounds, x: number, y: number) {
  return x >= bounds.x && x <= bounds.x + bounds.width && y >= bounds.y && y <= bounds.y + bounds.height
}

// 点下的元素：从最上层开始找。笔画额外留出 4px 的点击容差
export function hitElement(elements: DoodleElement[], x: number, y: number) {
  for (let index = elements.length - 1; index >= 0; index--) {
    const element = elements[index]
    if (element.type === "stroke") {
      if (isNearStroke(element.points, x, y, element.size / 2 + 4)) return element
    } else if (contains(elementBounds(element), x, y)) return element
  }
  return undefined
}

// 点下最上层的文字。文字在任何工具下都会响应点击（与参考编辑器一致），其他元素只在选择工具下响应，
// 所以在别的工具下要跳过压在文字上面的笔画、矩形和图片，单独找文字
export function hitText(elements: DoodleElement[], x: number, y: number): DoodleText | undefined {
  for (let index = elements.length - 1; index >= 0; index--) {
    const element = elements[index]
    if (element.type === "text" && contains(elementBounds(element), x, y)) return element
  }
  return undefined
}

// 把拖拽的起点和终点整理成左上角加宽高的矩形
export function normalizeRect(startX: number, startY: number, endX: number, endY: number): Bounds {
  const x = Math.min(startX, endX)
  const y = Math.min(startY, endY)
  return { x, y, width: Math.abs(endX - startX), height: Math.abs(endY - startY) }
}

// 拖拽出的矩形是否足够大（两个方向都不小于最小尺寸；最小尺寸按画板像素计，scale 是画板在容器里的显示比例）
export function isValidRect(bounds: Bounds, scale = 1) {
  return bounds.width >= DOODLE_DEFAULTS.minSize * scale && bounds.height >= DOODLE_DEFAULTS.minSize * scale
}

export function rectsIntersect(a: Bounds, b: Bounds) {
  return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y
}

// 与给定范围相交的元素，用于矩形框选
export function elementsInRect(elements: DoodleElement[], bounds: Bounds) {
  return elements.filter((element) => rectsIntersect(elementBounds(element), bounds))
}

// 同时包含一组元素的最小范围
export function unionBounds(bounds: Bounds[]) {
  const left = Math.min(...bounds.map((item) => item.x))
  const top = Math.min(...bounds.map((item) => item.y))
  return {
    x: left,
    y: top,
    width: Math.max(...bounds.map((item) => item.x + item.width)) - left,
    height: Math.max(...bounds.map((item) => item.y + item.height)) - top,
  }
}

export function moveElement(element: DoodleElement, dx: number, dy: number): DoodleElement {
  if (element.type === "stroke") {
    return { ...element, points: element.points.map((value, index) => value + (index % 2 === 0 ? dx : dy)) }
  }
  return { ...element, x: element.x + dx, y: element.y + dy }
}

// 移动一组选中的元素；传入 area 时整组元素限制在 area 内（拖到边缘时贴着边缘）
export function moveElements(elements: DoodleElement[], ids: string[], dx: number, dy: number, area?: Bounds) {
  if (!area) return elements.map((element) => (ids.includes(element.id) ? moveElement(element, dx, dy) : element))
  const bounds = selectionBounds(elements, ids)
  if (!bounds) return elements
  const movedX = clampPosition(bounds.x + dx, bounds.width, area.x, area.width)
  const movedY = clampPosition(bounds.y + dy, bounds.height, area.y, area.height)
  return elements.map((element) => (ids.includes(element.id) ? moveElement(element, movedX - bounds.x, movedY - bounds.y) : element))
}

// 一组选中元素共同占据的范围
export function selectionBounds(elements: DoodleElement[], ids: string[]) {
  const selected = elements.filter((element) => ids.includes(element.id))
  return selected.length ? unionBounds(selected.map(elementBounds)) : undefined
}

// 可以拖动手柄改变大小的元素：矩形、上传的图片和文字
export function isResizable(element: DoodleElement) {
  return element.type === "rect" || element.type === "image" || element.type === "text"
}

// 缩放手柄所在的位置：四个角和四条边的中点
export type ResizeHandle = "nw" | "ne" | "sw" | "se" | "n" | "e" | "s" | "w"

// 元素可以显示的缩放手柄：矩形和图片有全部八个；文字没有上下两条边的中点（与参考编辑器一致）
const ALL_RESIZE_HANDLES: readonly ResizeHandle[] = ["nw", "ne", "sw", "se", "n", "e", "s", "w"]
const TEXT_RESIZE_HANDLES: readonly ResizeHandle[] = ["nw", "ne", "sw", "se", "e", "w"]

export function resizeHandles(element: DoodleElement): readonly ResizeHandle[] {
  return element.type === "text" ? TEXT_RESIZE_HANDLES : ALL_RESIZE_HANDLES
}

// 鼠标停在各手柄上时的样式（与参考编辑器一致）：四角的箭头沿该角所在的对角线方向——
// 左上、右下为左上到右下方向（nwse-resize），右上、左下为右上到左下方向（nesw-resize）；四边的箭头沿该边方向
export const HANDLE_CURSORS: Record<ResizeHandle, string> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
}

// 手柄在选中范围上的位置
export function handlePosition(bounds: Bounds, handle: ResizeHandle): [number, number] {
  const right = bounds.x + bounds.width
  const bottom = bounds.y + bounds.height
  const positions: Record<ResizeHandle, [number, number]> = {
    nw: [bounds.x, bounds.y],
    ne: [right, bounds.y],
    sw: [bounds.x, bottom],
    se: [right, bottom],
    n: [bounds.x + bounds.width / 2, bounds.y],
    e: [right, bounds.y + bounds.height / 2],
    s: [bounds.x + bounds.width / 2, bottom],
    w: [bounds.x, bounds.y + bounds.height / 2],
  }
  return positions[handle]
}

// 某个点是否落在选中范围的缩放手柄上（手柄是边长 8px 的小方块）；handles 限定哪些手柄参与判断
export function hitHandle(bounds: Bounds, x: number, y: number, handles: readonly ResizeHandle[] = ALL_RESIZE_HANDLES): ResizeHandle | undefined {
  return handles.find((handle) => {
    const [handleX, handleY] = handlePosition(bounds, handle)
    return Math.abs(x - handleX) <= 5 && Math.abs(y - handleY) <= 5
  })
}

// 拖动缩放手柄后的新范围：拖动四个角时对角固定不动，并保持原来的宽高比；拖动四条边时只拉伸该方向。
// 最小尺寸按画板像素计，scale 是画板在容器里的显示比例
export function resizeBounds(origin: Bounds, handle: ResizeHandle, x: number, y: number, scale = 1): Bounds {
  const minSize = DOODLE_DEFAULTS.minSize * scale
  const left = origin.x
  const top = origin.y
  const right = left + origin.width
  const bottom = top + origin.height
  // 四个角
  if (handle === "nw" || handle === "ne" || handle === "sw" || handle === "se") {
    const anchorX = handle === "nw" || handle === "sw" ? right : left
    const anchorY = handle === "nw" || handle === "ne" ? bottom : top
    const ratio = Math.max(Math.abs(x - anchorX) / origin.width, Math.abs(y - anchorY) / origin.height)
    const width = Math.max(minSize, origin.width * ratio)
    const height = Math.max(minSize, origin.height * ratio)
    return { x: anchorX === right ? right - width : left, y: anchorY === bottom ? bottom - height : top, width, height }
  }
  // 上边：只改变高度，下边不动
  if (handle === "n") {
    const newTop = Math.min(y, bottom - minSize)
    return { x: left, y: newTop, width: origin.width, height: bottom - newTop }
  }
  // 下边：只改变高度，上边不动
  if (handle === "s") return { x: left, y: top, width: origin.width, height: Math.max(minSize, y - top) }
  // 左边：只改变宽度，右边不动
  if (handle === "w") {
    const newLeft = Math.min(x, right - minSize)
    return { x: newLeft, y: top, width: right - newLeft, height: origin.height }
  }
  // 右边：只改变宽度，左边不动
  return { x: left, y: top, width: Math.max(minSize, x - left), height: origin.height }
}

// 拖动缩放手柄后的元素：文字在拖动四个角时字号跟着等比变化（fontScale 是字号的缩放比例）
export function resizeElement(element: DoodleElement, bounds: Bounds, fontScale = 1): DoodleElement {
  if (element.type === "text") return { ...element, x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, fontSize: element.fontSize * fontScale }
  return isResizable(element) ? { ...element, x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : element
}

// 松开鼠标时，正在绘制的笔画或矩形是否有效：笔画至少要两个点，矩形要不小于最小尺寸
export function isFinishedDraft(draft: DoodleElement, scale = 1) {
  return draft.type === "stroke" ? draft.points.length >= 4 : draft.type === "rect" && isValidRect(draft, scale)
}

// 橡皮擦经过某一点：把该点记到附近笔画的擦除轨迹上（同一次拖动内的点记在同一条轨迹上）。
// 没有碰到任何笔画时原样返回，调用方以此判断内容是否有变化
export function eraseAt(elements: DoodleElement[], x: number, y: number, size: number) {
  const next = elements.map((element) => {
    if (element.type !== "stroke" || !isNearStroke(element.points, x, y, (size + element.size) / 2)) return element
    const last = element.erases[element.erases.length - 1]
    const erases = last && !last.sealed ? [...element.erases.slice(0, -1), { ...last, points: [...last.points, x, y] }] : [...element.erases, { points: [x, y], size, sealed: false }]
    return { ...element, erases }
  })
  return next.some((element, index) => element !== elements[index]) ? next : elements
}

// 一次擦除结束后封存轨迹，之后的擦除记入新的轨迹
export function sealErases(elements: DoodleElement[]) {
  return elements.map((element) =>
    element.type === "stroke" && element.erases.some((erase) => !erase.sealed)
      ? { ...element, erases: element.erases.map((erase) => (erase.sealed ? erase : { ...erase, sealed: true })) }
      : element,
  )
}

// 一次编辑之前画布上的内容：涂鸦的元素和框选的主体物。撤销、重做在这两个内容之间来回切换
export type DoodleSnapshot = { elements: DoodleElement[]; regions: DoodleRegion[] }

// 撤销/重做记录：保存每次编辑之前的画布内容
export type DoodleHistory = { past: DoodleSnapshot[]; future: DoodleSnapshot[] }

// 记录一次编辑：保存编辑前的画布内容，并清空重做记录。
// 撤销记录不设步数上限：弹框打开期间的每一次编辑都可以撤销
export function commitHistory(history: DoodleHistory, previous: DoodleSnapshot): DoodleHistory {
  return { past: [...history.past, previous], future: [] }
}

// 撤销：回到最近一次记录的画布内容，当前的内容放到重做记录的最前面
export function undoHistory(history: DoodleHistory, current: DoodleSnapshot) {
  const previous = history.past[history.past.length - 1]
  if (!previous) return
  return {
    snapshot: previous,
    history: { past: history.past.slice(0, -1), future: [current, ...history.future] },
  }
}

// 重做：回到重做记录里最早的画布内容，当前的内容放到撤销记录的最后
export function redoHistory(history: DoodleHistory, current: DoodleSnapshot) {
  const next = history.future[0]
  if (!next) return
  return {
    snapshot: next,
    history: { past: [...history.past, current], future: history.future.slice(1) },
  }
}
