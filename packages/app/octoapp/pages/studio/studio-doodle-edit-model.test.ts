import { expect, test } from "bun:test"
import {
  clampBounds,
  commitHistory,
  createRect,
  createRegion,
  createStroke,
  createText,
  DOODLE_DEFAULTS,
  DOODLE_EDIT_STATE_VERSION,
  doodleEditOutputSize,
  elementsInRect,
  eraseAt,
  fitUploadedImage,
  hitElement,
  hitHandle,
  hitRegionCorner,
  HANDLE_CURSORS,
  imageDisplayBounds,
  initialDoodleImageElements,
  isFinishedDraft,
  isMarqueeRegion,
  interactiveEditPrompt,
  layerAtPoint,
  layerBounds,
  isResizable,
  isValidRect,
  moveElements,
  moveRegion,
  normalizeRect,
  parseDoodleEditState,
  redoHistory,
  referenceStageScale,
  regionAtPoint,
  REGION_LIMIT,
  resizeBounds,
  resizeElement,
  resizeHandles,
  resizeRegion,
  sealErases,
  selectionBounds,
  resolveDoodleEditStateImages,
  undoHistory,
  upgradeDoodleEditState,
  type Bounds,
  type DoodleElement,
  type DoodleHistory,
  type DoodleLayer,
  type DoodleSnapshot,
} from "./studio-doodle-edit-model"

// 范围的数值保留三位小数后比较（图片的显示尺寸可能是小数）
const round = (bounds: Bounds) => ({
  x: +bounds.x.toFixed(3),
  y: +bounds.y.toFixed(3),
  width: +bounds.width.toFixed(3),
  height: +bounds.height.toFixed(3),
})

// 一条从 (10,10) 画到 (110,10) 的水平笔画
const stroke = (): DoodleElement => ({ id: "stroke", type: "stroke", points: [10, 10, 110, 10], color: "#000000", size: 6, erases: [] })
const rect = (): DoodleElement => ({ id: "rect", type: "rect", x: 200, y: 200, width: 100, height: 50, color: "#000000" })
const draftRect = (width: number, height: number): DoodleElement => ({ id: "draft", type: "rect", x: 0, y: 0, width, height, color: "#000000" })
const draftStroke = (points: number[]): DoodleElement => ({ id: "draft", type: "stroke", points, color: "#000000", size: 6, erases: [] })

test("doodle defaults follow the reference editor", () => {
  expect(DOODLE_DEFAULTS).toMatchObject({ color: "#ee3f38", brushSize: 6, eraserSize: 6, rectCornerRadius: 2, minSize: 12, textFontSize: 24, textLineHeight: 1.25 })
  expect(createStroke(5, 6)).toMatchObject({ type: "stroke", points: [5, 6], color: "#ee3f38", size: 6, erases: [] })
  // 可以指定笔画的粗细和颜色
  expect(createStroke(5, 6, 24)).toMatchObject({ type: "stroke", size: 24 })
  expect(createStroke(5, 6, 24, "#197fff")).toMatchObject({ type: "stroke", size: 24, color: "#197fff" })
  expect(createRect(5, 6)).toMatchObject({ type: "rect", x: 5, y: 6, width: 0, height: 0, color: "#ee3f38" })
  // 可以指定矩形的颜色
  expect(createRect(5, 6, "#197fff")).toMatchObject({ type: "rect", color: "#197fff" })
  expect(createText(1, 2)).toMatchObject({ type: "text", x: 1, y: 2, width: 104, height: 30, fontSize: 24, text: "", color: "#ee3f38" })
  // 可以指定文字的颜色
  expect(createText(1, 2, "#197fff")).toMatchObject({ type: "text", color: "#197fff" })
})

test("hit testing picks the topmost element under the point", () => {
  const line = stroke()
  const box = rect()
  // 笔画两侧各留出半个笔触粗细，另有 4px 的点击容差
  expect(hitElement([line], 60, 12)?.id).toBe("stroke")
  expect(hitElement([line], 60, 30)).toBeUndefined()
  expect(hitElement([box], 250, 225)?.id).toBe("rect")
  expect(hitElement([box], 150, 100)).toBeUndefined()
  // 重叠时取最上层的元素
  expect(hitElement([box, { ...box, id: "top" }], 250, 225)?.id).toBe("top")
})

test("a dragged rect is normalized and only kept when it is large enough", () => {
  expect(normalizeRect(50, 60, 10, 20)).toEqual({ x: 10, y: 20, width: 40, height: 40 })
  expect(isFinishedDraft(draftRect(11, 40))).toBe(false)
  expect(isFinishedDraft(draftRect(12, 12))).toBe(true)
  // 最小尺寸按画板像素计：画板在容器里显示得越小，屏幕上允许的最小尺寸也越小
  expect(isValidRect({ x: 0, y: 0, width: 8, height: 40 })).toBe(false)
  expect(isValidRect({ x: 0, y: 0, width: 8, height: 40 }, 0.5)).toBe(true)
  // 只点了一下、没有拖动的笔画不保留
  expect(isFinishedDraft(draftStroke([1, 1]))).toBe(false)
  expect(isFinishedDraft(draftStroke([1, 1, 2, 2]))).toBe(true)
})

test("rect selection finds intersecting elements and moves the selection together", () => {
  const line = stroke()
  const box = rect()
  expect(elementsInRect([line, box], normalizeRect(190, 190, 210, 210)).map((element) => element.id)).toEqual(["rect"])
  // 笔画的范围包含半个笔触粗细：从 (7,7) 开始
  expect(selectionBounds([line, box], ["stroke", "rect"])).toEqual({ x: 7, y: 7, width: 293, height: 243 })
  expect(selectionBounds([line, box], [])).toBeUndefined()
  const moved = moveElements([line, box], ["stroke", "rect"], 5, -2)
  expect(moved[0]).toMatchObject({ points: [15, 8, 115, 8] })
  expect(moved[1]).toMatchObject({ x: 205, y: 198 })
  // 未选中的元素保持不变
  expect(moveElements([line, box], ["rect"], 5, -2)[0]).toBe(line)
  // 限制在图片的显示范围内拖动：拖到边缘时整组元素贴着边缘，不会拖出图片
  const boxed = moveElements([box], ["rect"], 1000, 1000, { x: 0, y: 0, width: 588, height: 500 })
  expect(boxed[0]).toMatchObject({ x: 488, y: 450 })
})

test("the eraser records erase paths on nearby strokes only", () => {
  const line = stroke()
  const elements = [line]
  // 没有碰到笔画时原样返回，调用方据此判断内容是否有变化
  expect(eraseAt(elements, 60, 60, 6)).toBe(elements)
  const erased = eraseAt(elements, 60, 10, 6)
  expect(erased[0]).toMatchObject({ erases: [{ points: [60, 10], size: 6, sealed: false }] })
  // 同一次拖动里的点记在同一条轨迹上；封存之后再擦除会开始新的轨迹
  expect(eraseAt(erased, 70, 10, 6)[0]).toMatchObject({ erases: [{ points: [60, 10, 70, 10], sealed: false }] })
  const sealed = sealErases(eraseAt(erased, 70, 10, 6))
  expect(eraseAt(sealed, 80, 10, 6)[0]).toMatchObject({
    erases: [
      { points: [60, 10, 70, 10], size: 6, sealed: true },
      { points: [80, 10], size: 6, sealed: false },
    ],
  })
  // 橡皮擦比笔画粗时，擦除范围按两者粗细之和的一半计算
  expect(eraseAt([line], 60, 11, 6)).not.toBe([line])
})

test("uploaded images keep their size, never exceed 82% of the container and are centered", () => {
  // 小图不被放大
  expect(fitUploadedImage(100, 100)).toEqual({ width: 100, height: 100, x: 244, y: 200 })
  // 大图等比缩小到容器的 82% 以内，并放在容器中央
  const wide = fitUploadedImage(3000, 1000)
  expect(Object.values(wide).map((value) => Math.round(value * 100) / 100)).toEqual([482.16, 160.72, 52.92, 169.64])
  const tall = fitUploadedImage(1000, 3000)
  expect(Object.values(tall).map((value) => Math.round(value * 100) / 100)).toEqual([136.67, 410, 225.67, 45])
  // 传入原图的显示范围时，按这个范围的 82% 计算并居中在它里面（小图 300×200 居中后的范围是 x 144~444、y 150~350）
  const small = fitUploadedImage(3000, 1000, 1, { x: 144, y: 150, width: 300, height: 200 })
  expect(Object.values(small).map((value) => Math.round(value * 100) / 100)).toEqual([246, 82, 171, 209])
  // 上传图片最小按画板像素计，但不会超出原图的显示范围
  const tiny = fitUploadedImage(10, 10, 1, { x: 144, y: 150, width: 4, height: 4 })
  expect(tiny).toEqual({ width: 4, height: 4, x: 144, y: 150 })
})

test("resize handles keep the aspect ratio at the corners and stretch at the edges", () => {
  const bounds = { x: 100, y: 100, width: 200, height: 100 }
  expect(hitHandle(bounds, 100, 100)).toBe("nw")
  expect(hitHandle(bounds, 300, 150)).toBe("e")
  expect(hitHandle(bounds, 200, 150)).toBeUndefined()
  // 拖动右下角：左上角固定，按两个方向上较大的缩放比例等比放大
  expect(resizeBounds(bounds, "se", 400, 200)).toEqual({ x: 100, y: 100, width: 300, height: 150 })
  // 拖动左上角：右下角固定
  expect(resizeBounds(bounds, "nw", 50, 75)).toEqual({ x: 50, y: 75, width: 250, height: 125 })
  // 最小缩到 12×12（最小尺寸按画板像素计：显示比例是 0.5 时最小是 6×6）
  expect(resizeBounds(bounds, "se", 101, 100)).toEqual({ x: 100, y: 100, width: 12, height: 12 })
  expect(resizeBounds(bounds, "se", 101, 100, 0.5)).toEqual({ x: 100, y: 100, width: 6, height: 6 })
  // 拖动边缘：只改变该方向的尺寸
  expect(resizeBounds(bounds, "e", 350, 999)).toEqual({ x: 100, y: 100, width: 250, height: 100 })
  expect(resizeBounds(bounds, "w", 50, 999)).toEqual({ x: 50, y: 100, width: 250, height: 100 })
  expect(resizeBounds(bounds, "n", 999, 60)).toEqual({ x: 100, y: 60, width: 200, height: 140 })
  expect(resizeBounds(bounds, "s", 999, 160)).toEqual({ x: 100, y: 100, width: 200, height: 60 })
  // 往回拖到小于最小尺寸时，停在该边距离对边 12px 的位置
  expect(resizeBounds(bounds, "s", 999, 105)).toEqual({ x: 100, y: 100, width: 200, height: 12 })
  expect(resizeBounds(bounds, "w", 999, 105)).toEqual({ x: 288, y: 100, width: 12, height: 100 })
  // 只有矩形和上传的图片可以缩放（文字也可以拖动手柄改变大小）
  const line = stroke()
  expect(isResizable(line)).toBe(false)
  expect(resizeElement(line, bounds)).toBe(line)
  expect(isResizable({ id: "image", type: "image", src: "a.png", x: 0, y: 0, width: 10, height: 10 })).toBe(true)
  expect(isResizable(createText(0, 0))).toBe(true)
  expect(resizeElement(rect(), { x: 1, y: 2, width: 30, height: 40 })).toMatchObject({ x: 1, y: 2, width: 30, height: 40 })
  // 文字拖动四个角时字号跟着等比变化
  expect(resizeElement(createText(1, 2), { x: 1, y: 2, width: 208, height: 60 }, 2)).toMatchObject({ x: 1, y: 2, width: 208, height: 60, fontSize: 48 })
  // 文字没有上下两条边的中点：只有 4 个角和左右两条边的中点
  expect(resizeHandles(createText(0, 0))).toEqual(["nw", "ne", "sw", "se", "e", "w"])
  expect(resizeHandles(rect())).toEqual(["nw", "ne", "sw", "se", "n", "e", "s", "w"])
  expect(hitHandle(bounds, 200, 100)).toBe("n")
  expect(hitHandle(bounds, 200, 100, resizeHandles(createText(0, 0)))).toBeUndefined()
  expect(hitHandle(bounds, 300, 150, resizeHandles(createText(0, 0)))).toBe("e")
})

test("each resize handle shows the matching resize cursor", () => {
  // 与参考编辑器一致：左上、右下角的箭头沿左上到右下方向；右上、左下角沿右上到左下方向
  expect(HANDLE_CURSORS).toEqual({
    nw: "nwse-resize",
    se: "nwse-resize",
    ne: "nesw-resize",
    sw: "nesw-resize",
    n: "ns-resize",
    s: "ns-resize",
    e: "ew-resize",
    w: "ew-resize",
  })
})

test("the interactive edit prompt locates each subject with normalized bbox coordinates", () => {
  const regions = [
    { index: 1, x: 0.2, y: 0.1, width: 0.3, height: 0.4 },
    { index: 2, x: 0.6, y: 0.5, width: 0.25, height: 0.3 },
  ]
  // 输入的文字原样保留，@主体N 换成「图1<bbox>左 上 右 下</bbox>」（坐标 0~999）
  expect(interactiveEditPrompt("@主体1把@主体2换成蓝色", regions)).toBe(
    "图1<bbox>200 100 500 500</bbox>把图1<bbox>600 500 850 800</bbox>换成蓝色",
  )
  // 文字里没有提到的主体物，在末尾列出它们的位置
  expect(interactiveEditPrompt("把云朵换成红色", regions)).toBe("把云朵换成红色。要编辑的位置：图1<bbox>200 100 500 500</bbox>、图1<bbox>600 500 850 800</bbox>。")
  expect(interactiveEditPrompt("把云朵换成红色", [])).toBe("把云朵换成红色")
  // 坐标限制在 0~999：贴到右边、底边时是 999 而不是 1000
  expect(interactiveEditPrompt("@主体1", [{ index: 1, x: 0.2, y: 0.1, width: 0.8, height: 0.9 }])).toBe(
    "图1<bbox>200 100 999 999</bbox>",
  )
  expect(interactiveEditPrompt("@主体1", [{ index: 1, x: -0.2, y: 1, width: 1.5, height: 0 }])).toBe(
    "图1<bbox>0 999 999 999</bbox>",
  )
})

test("only a custom doodle size is handed to the page as width and height, so an edit made with a preset ratio is not recorded as a custom size", () => {
  // 预设比例：请求里的宽高是分辨率档位对应的输出尺寸，而页面按「传入了宽高」判断是否为自定义尺寸，所以不能传
  // （输出尺寸由后端按分辨率档位和比例查表得到）
  expect(doodleEditOutputSize({ isCustom: false, width: 1424, height: 800 })).toBeUndefined()
  // 自定义尺寸：填写的宽高交给页面
  expect(doodleEditOutputSize({ isCustom: true, width: 1280, height: 720 })).toEqual({ width: 1280, height: 720 })
  // 选了自定义但宽高还没有填写完整：不传
  expect([doodleEditOutputSize({ isCustom: true, width: 0, height: 0 }), doodleEditOutputSize({ isCustom: true, width: 1280, height: 0 })]).toEqual([undefined, undefined])
})

test("the reference image keeps its aspect ratio and sits in the centre of the image container, whatever its shape", () => {
  // 图片容器最大 588×500：超出时横图宽度占满、上下留空；竖图高度占满、左右留空；大正方形显示为 500×500、左右留空
  expect([imageDisplayBounds(1920, 1080), imageDisplayBounds(1080, 1920), imageDisplayBounds(1024, 1024)].map(round)).toEqual([
    { x: 0, y: 84.625, width: 588, height: 330.75 },
    { x: 153.375, y: 0, width: 281.25, height: 500 },
    { x: 44, y: 0, width: 500, height: 500 },
  ])
  // 小于容器最大宽高的图片按原图尺寸显示、居中，不放大
  expect(round(imageDisplayBounds(300, 200))).toEqual({ x: 144, y: 150, width: 300, height: 200 })
  // 只有一边超出容器时按超出的一边缩放
  expect(round(imageDisplayBounds(300, 600))).toEqual({ x: 169, y: 0, width: 250, height: 500 })
  // 图片的尺寸未知时按整个容器算
  expect(imageDisplayBounds(0, 0)).toEqual({ x: 0, y: 0, width: 588, height: 500 })
})

test("layer separation layers become uploaded-style image elements inside the base image display area", () => {
  // 原图 300×200 在容器里居中显示为 x 144~444、y 150~350；图层的坐标和大小按原图显示范围的百分比换算
  const elements = initialDoodleImageElements([
    { src: "data:image/png;base64,AAAA", left: 10, top: 20, width: 30, height: 40, name: "素材 1" },
    { src: "data:image/png;base64,BBBB", left: 0, top: 0, width: 0, height: 10 },
    { src: "data:image/png;base64,CCCC", left: 50, top: 60, width: 50, height: 40 },
  ], 300, 200)
  expect(elements.map((element) => ({ ...element, id: "id" }))).toEqual([
    { id: "id", type: "image", src: "data:image/png;base64,AAAA", x: 174, y: 190, width: 90, height: 80 },
    { id: "id", type: "image", src: "data:image/png;base64,CCCC", x: 294, y: 270, width: 150, height: 80 },
  ])
})

test("a recognized subject is placed where it appears on the image, for landscape, portrait and square images", () => {
  const landscape = imageDisplayBounds(1920, 1080)
  const portrait = imageDisplayBounds(1080, 1920)
  const square = imageDisplayBounds(1024, 1024)
  // 主体在图片左侧 10% 的位置（归一化坐标 [0, 0, 100, 1000]）：在图片容器里，它从图片显示范围的左边开始，
  // 而不是从整个容器的左边开始
  const left: DoodleLayer["bbox"] = [0, 0, 100, 1000]
  expect([layerBounds(left, landscape), layerBounds(left, portrait), layerBounds(left, square)].map(round)).toEqual([
    { x: 0, y: 84.625, width: 58.8, height: 330.75 },
    { x: 153.375, y: 0, width: 28.125, height: 500 },
    { x: 44, y: 0, width: 50, height: 500 },
  ])
  // 主体在图片右侧的一半、竖直方向 40%~80% 的位置（归一化坐标 [500, 400, 1000, 800]）
  const right: DoodleLayer["bbox"] = [500, 400, 1000, 800]
  expect([layerBounds(right, landscape), layerBounds(right, portrait)].map(round)).toEqual([
    { x: 294, y: 216.925, width: 294, height: 132.3 },
    { x: 294, y: 200, width: 140.625, height: 200 },
  ])
  // 点击的位置（图片容器的坐标）也按图片的显示范围判断：点在图片之外（留白的地方）不会选中图片里的主体
  const layers = [{ image: "a.png", name: "左侧", bbox: left }]
  // 横图：(30, 20) 在图片上方的留白里；(30, 100) 在图片里，并且点在了主体上
  expect([layerAtPoint(layers, 30, 20, landscape), layerAtPoint(layers, 30, 100, landscape)?.layer.name]).toEqual([undefined, "左侧"])
  // 竖图：(10, 250) 在图片左侧的留白里；(160, 250) 在图片里左侧 10% 的位置（容器的 x 153.375~181.5）；(200, 250) 在图片里，但不在主体上
  expect([
    layerAtPoint(layers, 10, 250, portrait),
    layerAtPoint(layers, 160, 250, portrait)?.layer.name,
    layerAtPoint(layers, 200, 250, portrait),
  ]).toEqual([undefined, "左侧", undefined])
  // 正方形图片：(10, 250) 在留白里；(50, 250) 在主体上（容器的 x 44~94）
  expect([layerAtPoint(layers, 10, 250, square), layerAtPoint(layers, 50, 250, square)?.layer.name]).toEqual([undefined, "左侧"])
  // 多个主体重叠时取排在后面的那个
  const stacked = [{ image: "a.png", name: "后面的", bbox: left }, { image: "b.png", name: "前面的", bbox: left }]
  expect(layerAtPoint(stacked, 160, 250, portrait)?.layer.name).toBe("前面的")
})

test("a saved doodle edit state is read back for re-editing, skipping incomplete items", () => {
  const stroke = { id: "s1", type: "stroke" as const, points: [10, 10, 110, 10], color: "#000000", size: 6, erases: [{ points: [20, 10, 30, 10], size: 8 }] }
  const state = parseDoodleEditState({
    version: 2,
    image: "data:image/png;base64,AAAA",
    elements: [stroke, { id: "r1", type: "rect", x: 1, y: 2, width: 30, height: 40, color: "#ff0000" }, { type: "rect", x: "broken" }, { type: "unknown" }],
    regions: [{ x: 1, y: 2, width: 30, height: 40, name: "左侧人物" }, { x: "no" }],
    prompt: "@主体1换成蓝色",
    resolution: "2K",
    aspectRatio: "3:4",
    count: 3,
    isCustom: true,
    width: 864,
    height: 1152,
    x: 24.5,
    y: -30,
    zoom: 150,
  })!
  expect(state).toEqual({
    version: 2,
    image: "data:image/png;base64,AAAA",
    // 画完的笔画上已完成的擦除按「已封存」恢复
    elements: [{ ...stroke, erases: [{ points: [20, 10, 30, 10], size: 8, sealed: true }] }, { id: "r1", type: "rect", x: 1, y: 2, width: 30, height: 40, color: "#ff0000" }],
    regions: [{ x: 1, y: 2, width: 30, height: 40, name: "左侧人物" }],
    prompt: "@主体1换成蓝色",
    resolution: "2K",
    aspectRatio: "3:4",
    count: 3,
    isCustom: true,
    width: 864,
    height: 1152,
    x: 24.5,
    y: -30,
    zoom: 150,
  })
})

test("a doodle edit state without a readable source image is not restored, and missing settings take their defaults", () => {
  // 读不出原图时不返回（例如旧记录没有保存）
  expect([parseDoodleEditState(undefined), parseDoodleEditState({ elements: [] })]).toEqual([undefined, undefined])
  expect(parseDoodleEditState({ image: "data:image/png;base64,AAAA", count: 9, width: -1, x: "no", zoom: 5 })).toMatchObject({
    version: 1,
    elements: [],
    regions: [],
    prompt: "",
    resolution: "1K",
    aspectRatio: "1:1",
    count: 1,
    isCustom: false,
    width: 0,
    height: 0,
    x: 0,
    y: 0,
    zoom: 100,
  })
})

test("legacy doodle edit records are remapped onto the no-upscale image display when re-edited", () => {
  const state = parseDoodleEditState({
    image: "data:image/png;base64,AAAA",
    elements: [
      { id: "s1", type: "stroke", points: [0, 103, 147, 250], color: "#000000", size: 29.4, erases: [{ points: [147, 250], size: 14.7 }] },
      { id: "r1", type: "rect", x: 60, y: 130, width: 294, height: 147, color: "#ff0000" },
      { id: "t1", type: "text", x: 294, y: 103, width: 147, height: 73.5, text: "标题", color: "#000000", fontSize: 24 },
      { id: "i1", type: "image", x: 0, y: 103, width: 294, height: 147, src: "data:image/png;base64,BBBB" },
    ],
    regions: [{ x: 294, y: 103, width: 294, height: 147, name: "左侧人物" }],
    prompt: "@主体1换成蓝色",
  })!
  expect(state.version).toBe(1)
  // 200×100 的图片在旧版按 min(588/200, 500/100)=2.94 放大到 588×294，显示在图片容器的 (0,103)；
  // 现在按原图尺寸 200×100 显示在 (194,200)。旧坐标按 200/588 缩小并平移到新的显示范围
  const upgraded = upgradeDoodleEditState(state, 200, 100)
  const ratio = 200 / 588
  const mapX = (value: number) => 194 + value * ratio
  const mapY = (value: number) => 200 + (value - 103) * ratio
  const close = (actual: number, expected: number) => expect(actual).toBeCloseTo(expected, 6)
  expect(upgraded.version).toBe(DOODLE_EDIT_STATE_VERSION)
  const stroke = upgraded.elements[0]!
  expect(stroke.type).toBe("stroke")
  if (stroke.type !== "stroke") return
  close(stroke.points[0]!, mapX(0))
  close(stroke.points[1]!, mapY(103))
  close(stroke.points[2]!, mapX(147))
  close(stroke.points[3]!, mapY(250))
  close(stroke.size, 29.4 * ratio)
  close(stroke.erases[0]!.points[0]!, mapX(147))
  close(stroke.erases[0]!.points[1]!, mapY(250))
  close(stroke.erases[0]!.size, 14.7 * ratio)
  const rect = upgraded.elements[1]!
  expect(rect.type).toBe("rect")
  if (rect.type !== "rect") return
  close(rect.x, mapX(60))
  close(rect.y, mapY(130))
  close(rect.width, 294 * ratio)
  close(rect.height, 147 * ratio)
  // 换算后的矩形完整落在新图片的显示范围（x 194~394、y 200~300）之内
  expect([rect.x >= 194, rect.x + rect.width <= 394, rect.y >= 200, rect.y + rect.height <= 300]).toEqual([true, true, true, true])
  const text = upgraded.elements[2]!
  expect(text.type).toBe("text")
  if (text.type !== "text") return
  close(text.x, mapX(294))
  close(text.y, mapY(103))
  close(text.width, 147 * ratio)
  close(text.height, 73.5 * ratio)
  close(text.fontSize, 24 * ratio)
  const uploaded = upgraded.elements[3]!
  expect(uploaded.type).toBe("image")
  if (uploaded.type !== "image") return
  close(uploaded.x, mapX(0))
  close(uploaded.y, mapY(103))
  close(uploaded.width, 294 * ratio)
  close(uploaded.height, 147 * ratio)
  const region = upgraded.regions[0]!
  close(region.x, mapX(294))
  close(region.y, mapY(103))
  close(region.width, 294 * ratio)
  close(region.height, 147 * ratio)
  expect(region.name).toBe("左侧人物")
})

test("upgrading keeps current-version doodle state and larger images unchanged", () => {
  const legacy = parseDoodleEditState({
    image: "data:image/png;base64,AAAA",
    elements: [
      { id: "r1", type: "rect", x: 1, y: 2, width: 30, height: 40, color: "#ff0000" },
      { id: "s1", type: "stroke", points: [1, 2, 3, 4], color: "#000000", size: 6 },
    ],
    regions: [{ x: 1, y: 2, width: 30, height: 40 }],
  })!
  // 800×400 的图片在旧版和新版都按宽度缩到 588×294：坐标、粗细保持不变，只升级版本号
  const larger = upgradeDoodleEditState(legacy, 800, 400)
  expect(larger.version).toBe(DOODLE_EDIT_STATE_VERSION)
  expect(larger.elements).toEqual(legacy.elements)
  expect(larger.regions).toEqual(legacy.regions)
  // 当前版本的记录直接原样返回
  const current = { ...legacy, version: DOODLE_EDIT_STATE_VERSION }
  expect(upgradeDoodleEditState(current, 200, 100)).toBe(current)
})

test("the images of a saved doodle edit state are resolved back to data urls", async () => {  const state = parseDoodleEditState({
    image: "/files/doodle-source.png",
    elements: [
      { id: "i1", type: "image", src: "/files/doodle-upload.png", x: 0, y: 0, width: 10, height: 10 },
      { id: "r1", type: "rect", x: 1, y: 2, width: 30, height: 40, color: "#ff0000" },
    ],
  })!
  const resolved = await resolveDoodleEditStateImages(state, async (source) => `data:image/png;base64,${source.split("/").at(-1)}`)
  expect([resolved.image, resolved.elements[0]]).toEqual(["data:image/png;base64,doodle-source.png", { id: "i1", type: "image", src: "data:image/png;base64,doodle-upload.png", x: 0, y: 0, width: 10, height: 10 }])
  // 不含图片的元素原样保留
  expect(resolved.elements[1]).toEqual(state.elements[1])
})

test("undo and redo walk through the recorded canvas contents", () => {
  // 编辑前后的画布内容：涂鸦的元素和框选的主体物
  const first = { elements: [stroke()], regions: [createRegion({ x: 1, y: 2, width: 30, height: 40 }, "data:image/png;base64,a")] }
  const second = { elements: [...first.elements, rect()], regions: [] }
  const undone = undoHistory(commitHistory({ past: [], future: [] }, first), second)!
  expect(undone.snapshot).toBe(first)
  expect(undone.history).toEqual({ past: [], future: [second] })
  const redone = redoHistory(undone.history, first)!
  expect(redone.snapshot).toBe(second)
  expect(redone.history.past).toEqual([first])
  // 没有可撤销或重做的记录时不返回结果
  expect(undoHistory({ past: [], future: [] }, second)).toBeUndefined()
  expect(redoHistory({ past: [], future: [] }, second)).toBeUndefined()
  // 新的编辑会清空重做记录
  expect(commitHistory(undone.history, second).future).toEqual([])
})

test("brush and rect sizes follow the reference stage: the image is capped at 1080 and shown inside 776×430 without upscaling", () => {
  // 横图受画布高度限制（2400×1600 先缩到 1080×720）
  expect(referenceStageScale(2400, 1600)).toBeCloseTo(430 / 720, 5)
  // 竖图同样受高度限制（1600×2400 先缩到 720×1080）
  expect(referenceStageScale(1600, 2400)).toBeCloseTo(430 / 1080, 5)
  // 很宽的图片受宽度限制（4000×1000 先缩到 1080×270）
  expect(referenceStageScale(4000, 1000)).toBeCloseTo(776 / 1080, 5)
  // 方图受高度限制；超过 1080 的先缩到 1080
  expect(referenceStageScale(1024, 1024)).toBeCloseTo(430 / 1024, 5)
  expect(referenceStageScale(2048, 2048)).toBeCloseTo(430 / 1080, 5)
  // 比画布区域小的图片不放大
  expect(referenceStageScale(400, 300)).toBe(1)
})

test("subject regions are capped at six, a click picks a square around the point and only a large enough marquee counts as a selection", () => {
  expect(REGION_LIMIT).toBe(6)
  expect(createRegion({ x: 1, y: 2, width: 30, height: 40 }, "data:image/png;base64,a")).toMatchObject({
    x: 1,
    y: 2,
    width: 30,
    height: 40,
    thumb: "data:image/png;base64,a",
  })
  // 点选主体物：以点击的位置为中心取一个 30×30 的正方形
  expect(regionAtPoint(300, 250)).toEqual({ x: 285, y: 235, width: 30, height: 30 })
  // 靠近边缘时贴着图片容器的边缘
  expect(regionAtPoint(10, 490)).toEqual({ x: 0, y: 470, width: 30, height: 30 })
  // 传入原图的显示范围时贴着这个范围的边缘，并且不会比范围更大
  const small = { x: 144, y: 150, width: 300, height: 200 }
  expect(regionAtPoint(150, 160, small)).toEqual({ x: 144, y: 150, width: 30, height: 30 })
  expect(regionAtPoint(440, 345, small)).toEqual({ x: 414, y: 320, width: 30, height: 30 })
  expect(regionAtPoint(150, 160, { x: 10, y: 20, width: 20, height: 10 })).toEqual({ x: 10, y: 20, width: 20, height: 10 })
  // 把一个范围限制在另一个范围内：超出的部分被裁掉
  expect(clampBounds({ x: 100, y: 100, width: 300, height: 300 }, { x: 150, y: 150, width: 200, height: 100 })).toEqual({
    x: 150,
    y: 150,
    width: 200,
    height: 100,
  })
  // 拖出的框够大才算框选；只是点了一下的不算
  expect(isMarqueeRegion({ x: 0, y: 0, width: 8, height: 40 })).toBe(false)
  expect(isMarqueeRegion({ x: 0, y: 0, width: 12, height: 12 })).toBe(true)
})

test("the undo history keeps every edit and redo replays them in order", () => {
  // 不只是几步：连续 20 次编辑也都能一路撤销到最初，再全部重做回来
  const states: DoodleSnapshot[] = Array.from({ length: 21 }, (_, index) => ({
    elements: index === 0 ? [] : [{ ...stroke(), id: `stroke-${index}` }],
    regions: [],
  }))
  const history = states
    .slice(0, 20)
    .reduce((acc, _state, index) => commitHistory(acc, states[index]!), { past: [], future: [] } as DoodleHistory)
  expect(history.past).toEqual(states.slice(0, 20))
  // 逐步撤销：每次回到前一个状态，当前状态进入重做记录；最后停在最初的空画布上
  let current: DoodleSnapshot = states[20]!
  let record: DoodleHistory = history
  for (let step = 19; step >= 0; step--) {
    const undone = undoHistory(record, current)!
    expect(undone.snapshot).toEqual(states[step])
    current = undone.snapshot
    record = undone.history
  }
  expect(undoHistory(record, current)).toBeUndefined()
  // 再逐步重做：按原来的顺序全部回来
  for (let step = 1; step <= 20; step++) {
    const redone = redoHistory(record, current)!
    expect(redone.snapshot).toEqual(states[step])
    current = redone.snapshot
    record = redone.history
  }
  expect([record.past.length, record.future, redoHistory(record, current)]).toEqual([20, [], undefined])
})

test("a subject selection can be moved inside the image container, resized from its corner squares, and the squares respond to the pointer", () => {
  const origin = { x: 100, y: 100, width: 100, height: 80 }
  // 移动：拖出图片容器的部分贴着容器边缘
  expect(moveRegion(origin, 20, 30)).toEqual({ x: 120, y: 130, width: 100, height: 80 })
  expect(moveRegion(origin, -1000, -1000)).toEqual({ x: 0, y: 0, width: 100, height: 80 })
  // 拖动右下角：左上角固定不动，不保持宽高比
  expect(resizeRegion(origin, "se", 160, 220)).toEqual({ x: 100, y: 100, width: 60, height: 120 })
  // 拖动左上角：右下角固定不动
  expect(resizeRegion(origin, "nw", 70, 60)).toEqual({ x: 70, y: 60, width: 130, height: 120 })
  // 指针拖过对角时范围翻转
  expect(resizeRegion(origin, "nw", 260, 240)).toEqual({ x: 200, y: 180, width: 60, height: 60 })
  // 最小尺寸与框选时相同：指针离对角太近时停在这一侧的最小尺寸处
  expect(resizeRegion(origin, "se", 105, 102)).toEqual({ x: 100, y: 100, width: 12, height: 12 })
  expect(resizeRegion(origin, "nw", 198, 179)).toEqual({ x: 188, y: 168, width: 12, height: 12 })
  // 传入原图的显示范围时，移动和缩放后的范围都被限制在这个范围内
  const small = { x: 144, y: 150, width: 300, height: 200 }
  expect(moveRegion({ x: 160, y: 160, width: 100, height: 80 }, 1000, 1000, small)).toEqual({ x: 344, y: 270, width: 100, height: 80 })
  expect(resizeRegion({ x: 200, y: 200, width: 100, height: 80 }, "se", 500, 500, small)).toEqual({
    x: 200,
    y: 200,
    width: 244,
    height: 150,
  })
  // 四角的小方块：指针停在小方块上（周围 5px 以内）时返回这个角；停在框内其他位置或离小方块太远时不是
  const frame = { x: 100, y: 100, width: 200, height: 100 }
  expect([hitRegionCorner(frame, 100, 100), hitRegionCorner(frame, 300, 103), hitRegionCorner(frame, 100, 200), hitRegionCorner(frame, 300, 200)]).toEqual(["nw", "ne", "sw", "se"])
  expect([hitRegionCorner(frame, 200, 150), hitRegionCorner(frame, 309, 100)]).toEqual([undefined, undefined])
})
