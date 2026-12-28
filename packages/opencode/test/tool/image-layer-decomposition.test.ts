import { expect, test } from "bun:test"
import {
  buildLayerDecompositionRequestBody,
  createInternalGeneration,
  decomposeImageLayers,
  executeInternelImageGenerate,
  extractImageLayers,
  imageSizeFromBytes,
  interactiveEditTaskType,
  LAYER_DECOMPOSITION_TASK_TYPE,
  queryInternalGeneration,
} from "@/tool/internel_image_generate"

// 图层拆分任务成功后的返回：底图的 z_index 是 0，其余是各个图层
const response = {
  resp_code: 200,
  result: {
    status: 2,
    progress: 100,
    results_v2: [
      {
        status: 2,
        output: {
          image: "https://example.test/base.png",
          clean_bg: "",
          layers: [
            { image: "https://example.test/base.png", clean_bg: "", z_index: 0, size: "1824x2256", output_format: "jpeg" },
            {
              image: "https://example.test/cloud.png",
              clean_bg: "",
              z_index: 2,
              size: "1616x1555",
              output_format: "png",
              bounding_box: { absolute: [1213, 282, 1824, 871], normalized: [665, 125, 1000, 386] },
              name: "右侧棉花糖云朵",
              description: "提取右侧蓬松的棉花糖质感云朵，不包含其他无关元素。",
            },
            {
              image: "https://example.test/toast.png",
              clean_bg: "",
              z_index: 1,
              size: "1264x1362",
              output_format: "png",
              bounding_box: { absolute: [0, 936, 495, 1469], normalized: [0, 415, 271, 651] },
              name: "左侧弹尤克里里吐司角色",
              description: "提取左侧手持尤克里里的拟人吐司角色。",
            },
          ],
        },
      },
    ],
  },
}

// 只有文件头的 PNG：签名、IHDR 块的长度和名称、宽、高
function pngHeader(width: number, height: number) {
  const bytes = new Uint8Array(24)
  ;[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].forEach((byte, index) => {
    bytes[index] = byte
  })
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

// 只含 SOI、APP0 和 SOF0 三段的 JPEG：SOF0 段里依次是长度、精度、高、宽
function jpegHeader(width: number, height: number) {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0),
    0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff,
  ])
}

test("the image size is read from PNG and JPEG headers", () => {
  expect(imageSizeFromBytes(pngHeader(1824, 2256))).toEqual({ width: 1824, height: 2256 })
  expect(imageSizeFromBytes(jpegHeader(640, 480))).toEqual({ width: 640, height: 480 })
  // 读不出来的格式（例如 WebP）不返回尺寸
  expect(imageSizeFromBytes(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0]))).toBeUndefined()
})

test("the layer decomposition request follows the structure verified on the test gateway", () => {
  const image = `data:image/png;base64,${Buffer.from(pngHeader(1824, 2256)).toString("base64")}`
  expect(buildLayerDecompositionRequestBody({ image, resolution: "1.5K" }, { userIdx: "160147547" })).toEqual({
    user: { idx: "160147547" },
    task_type: LAYER_DECOMPOSITION_TASK_TYPE,
    args: {
      tag_name: "即梦",
      num_image: 1,
      target_size: { width: 1824, height: 2256 },
      mode: "1.5K",
      image: Buffer.from(pngHeader(1824, 2256)).toString("base64"),
      prompt: "",
    },
  })
  // 分辨率（mode）只接受 1K、1.5K、2K，其余按 1K；读不出图片尺寸时按 1024×1024
  for (const resolution of ["1K", "1.5K", "2K"]) {
    expect((buildLayerDecompositionRequestBody({ image, resolution }, { userIdx: "u" }).args as { mode: string }).mode).toBe(resolution)
  }
  const fallback = buildLayerDecompositionRequestBody({ image: "AAAA", resolution: "4k" }, { userIdx: "u" }).args as {
    mode: string
    target_size: { width: number; height: number }
  }
  expect([fallback.mode, fallback.target_size]).toEqual(["1K", { width: 1024, height: 1024 }])
})

test("the request fields sit in args by default and can be moved with an environment variable", () => {
  const previous = process.env.IMAGE_DOODLE_REQUEST_FIELDS
  const image = `data:image/png;base64,${Buffer.from(pngHeader(64, 32)).toString("base64")}`
  try {
    delete process.env.IMAGE_DOODLE_REQUEST_FIELDS
    expect(Object.keys(buildLayerDecompositionRequestBody({ image }, { userIdx: "u" }))).toEqual(["user", "task_type", "args"])
    // 放到请求里时仍带着一个空的 args（网关要求请求体里必须有 args）
    process.env.IMAGE_DOODLE_REQUEST_FIELDS = "top"
    expect(buildLayerDecompositionRequestBody({ image }, { userIdx: "u" })).toEqual({
      user: { idx: "u" },
      task_type: LAYER_DECOMPOSITION_TASK_TYPE,
      args: {},
      tag_name: "即梦",
      num_image: 1,
      target_size: { width: 64, height: 32 },
      mode: "1K",
      image: Buffer.from(pngHeader(64, 32)).toString("base64"),
      prompt: "",
    })
    process.env.IMAGE_DOODLE_REQUEST_FIELDS = "both"
    const both = buildLayerDecompositionRequestBody({ image }, { userIdx: "u" })
    expect([Object.keys(both), (both.args as Record<string, unknown>).mode, both.mode]).toEqual([
      ["user", "task_type", "args", "tag_name", "num_image", "target_size", "mode", "image", "prompt"],
      "1K",
      "1K",
    ])
  } finally {
    if (previous === undefined) delete process.env.IMAGE_DOODLE_REQUEST_FIELDS
    else process.env.IMAGE_DOODLE_REQUEST_FIELDS = previous
  }
})

test("layer decomposition results are read from results_v2 as the base image and the layers sorted by z_index", () => {
  const result = extractImageLayers(response)
  expect(result.image).toBe("https://example.test/base.png")
  expect(result.layers.map((layer) => [layer.zIndex, layer.name, layer.image])).toEqual([
    [1, "左侧弹尤克里里吐司角色", "https://example.test/toast.png"],
    [2, "右侧棉花糖云朵", "https://example.test/cloud.png"],
  ])
  expect(result.layers[1]!.boundingBox).toEqual({ absolute: [1213, 282, 1824, 871], normalized: [665, 125, 1000, 386] })
  expect(result.layers[1]).toMatchObject({ size: "1616x1555", outputFormat: "png", description: "提取右侧蓬松的棉花糖质感云朵，不包含其他无关元素。" })
})

test("layer results are found wherever the output sits, and an output without layers yields no layers", () => {
  const output = response.result.results_v2[0]!.output
  // 结果直接是 output、在 result.output 里、在 data.output 里、在 result 本身，或者就是返回数据本身
  for (const shaped of [
    { resp_code: 200, result: { output } },
    { resp_code: 200, data: { output } },
    { resp_code: 200, result: output },
    output,
  ]) {
    expect(extractImageLayers(shaped)).toEqual(extractImageLayers(response))
  }
  expect(extractImageLayers({ resp_code: 200, result: { status: 2, output: { image: "https://example.test/base.png" } } })).toEqual({
    image: "https://example.test/base.png",
    layers: [],
  })
  expect(extractImageLayers({})).toEqual({ image: "", layers: [] })
  // z_index 0 输出底图优先于 output.image（output.image 可能是上传原图或其它预览字段）
  const basePreferred = extractImageLayers({
    resp_code: 200,
    result: {
      output: {
        image: "https://example.test/uploaded-original.png",
        layers: [
          { image: "https://example.test/base.png", z_index: 0 },
          { image: "https://example.test/toast.png", z_index: 1 },
        ],
      },
    },
  })
  expect(basePreferred.image).toBe("https://example.test/base.png")
  expect(basePreferred.layers.map((layer) => layer.image)).toEqual(["https://example.test/toast.png"])
})

test("the interactive edit task type defaults to the Seedream 5.0 Pro task and can be overridden with an environment variable", () => {
  const previous = process.env.IMAGE_INTERACTIVE_EDIT_TASK_TYPE
  try {
    delete process.env.IMAGE_INTERACTIVE_EDIT_TASK_TYPE
    // 测试环境实测：网关没有专门的交互编辑任务类型，复用 Seedream 5.0 Pro 的生图任务
    expect(interactiveEditTaskType()).toBe("txt2img_jimeng_v2")
    process.env.IMAGE_INTERACTIVE_EDIT_TASK_TYPE = "img_edit_jimeng"
    expect(interactiveEditTaskType()).toBe("img_edit_jimeng")
  } finally {
    if (previous === undefined) delete process.env.IMAGE_INTERACTIVE_EDIT_TASK_TYPE
    else process.env.IMAGE_INTERACTIVE_EDIT_TASK_TYPE = previous
  }
})

test("a doodle edit is sent with the interactive edit request, while an ordinary Seedream 5.0 Pro generation keeps its own request", async () => {
  const requests: { task_type: string; args: Record<string, unknown> }[] = []
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/create_task") {
        requests.push(await request.json())
        return Response.json({ resp_code: 200, task_id: `doodle-test-${requests.length}` })
      }
      return Response.json({ resp_code: 200, result: [] })
    },
  })
  const previous = { IMAGE_CREATE_TASK_URL: process.env.IMAGE_CREATE_TASK_URL, IMAGE_GET_HISTORY_URL: process.env.IMAGE_GET_HISTORY_URL }
  using environment = {
    [Symbol.dispose]() {
      Object.entries(previous).forEach(([key, value]) => {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      })
    },
  }
  process.env.IMAGE_CREATE_TASK_URL = new URL("/create_task", server.url).href
  process.env.IMAGE_GET_HISTORY_URL = new URL("/get_history", server.url).href
  const image = `data:image/png;base64,${Buffer.from(pngHeader(1024, 1024)).toString("base64")}`
  const prompt = "图 1 <bbox>200 200 500 500</bbox>把logo换成红色"
  // 涂鸦编辑的发送：任务类型与普通的 Seedream 5.0 Pro 生图相同，靠请求里的 doodleEdit 标记区分
  await createInternalGeneration({
    capability: "image.generate",
    prompt,
    styleModel: "seedream-5-pro",
    referenceImages: [image],
    extra: { doodleEdit: true, resolution: "1K" },
  })
  // 普通的 Seedream 5.0 Pro 生图：不带标记，请求体不受影响
  await createInternalGeneration({ capability: "image.generate", prompt: "一只猫", styleModel: "seedream-5-pro", referenceImages: [image] })
  expect(requests.map((request) => request.task_type)).toEqual(["txt2img_jimeng_v2", "txt2img_jimeng_v2"])
  expect(requests[0]!.args).toEqual({
    tag_name: "即梦",
    num_image: 1,
    target_size: { width: 1024, height: 1024 },
    // 与普通的 Seedream 5.0 Pro 生图相同：mode 取风格模型的配置（performance），不把 1K/1.5K/2K 填进 mode
    mode: "performance",
    // 参考图列表：与会话区的生图请求格式相同（ref_type 是 kontext，image_base64 是带数据地址前缀的图片），
    // 放的是涂鸦编辑之后的原图；交互编辑不再带重复的 image 字段
    ref_img_list: [{ ref_type: "kontext", image_base64: image }],
    prompt,
  })
  // 普通的生图请求和涂鸦编辑的请求都不带单图的 image 字段，图片都放在参考图列表里
  expect([Object.keys(requests[0]!.args).includes("image"), Object.keys(requests[1]!.args).includes("ref_img_list"), "image" in requests[1]!.args]).toEqual([false, true, false])
  expect(requests[0]!.args.ref_img_list).toEqual(requests[1]!.args.ref_img_list)
  // 图片设置：数量随请求发出（num_image）；尺寸按普通 Seedream 模型的方式用像素宽高传递（target_size）：
  // 分辨率档位与宽高比对应官方分辨率表里的尺寸，修改后的自定义宽高优先
  await createInternalGeneration({
    capability: "image.generate",
    prompt,
    styleModel: "seedream-5-pro",
    referenceImages: [image],
    count: 3,
    aspectRatio: "3:4",
    extra: { doodleEdit: true, resolution: "1K" },
  })
  expect(requests[2]!.args).toMatchObject({ num_image: 3, target_size: { width: 864, height: 1152 }, mode: "performance" })
  await createInternalGeneration({
    capability: "image.generate",
    prompt,
    styleModel: "seedream-5-pro",
    referenceImages: [image],
    aspectRatio: "3:4",
    extra: { doodleEdit: true, resolution: "2K" },
  })
  expect(requests[3]!.args).toMatchObject({ target_size: { width: 1776, height: 2368 }, mode: "performance" })
  await createInternalGeneration({
    capability: "image.generate",
    prompt,
    styleModel: "seedream-5-pro",
    referenceImages: [image],
    extra: { doodleEdit: true, resolution: "1K", width: 1280, height: 720 },
  })
  expect(requests[4]!.args).toMatchObject({ target_size: { width: 1280, height: 720 }, mode: "performance" })
})

test("layer separation creates a layer_dec_jimeng task through nexo with dynamic resolution, size and prompt", async () => {
  const requests: { task_type: string; args: Record<string, unknown> }[] = []
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/layer_dec_create_task") {
        requests.push(await request.json())
        return Response.json({ resp_code: 200, task_id: `layer-separation-${requests.length}` })
      }
      return Response.json({ resp_code: 200, result: [] })
    },
  })
  const previous = {
    IMAGE_CREATE_TASK_URL: process.env.IMAGE_CREATE_TASK_URL,
    IMAGE_LAYER_DECOMPOSE_CREATE_TASK_URL: process.env.IMAGE_LAYER_DECOMPOSE_CREATE_TASK_URL,
    IMAGE_GET_HISTORY_URL: process.env.IMAGE_GET_HISTORY_URL,
  }
  using environment = {
    [Symbol.dispose]() {
      Object.entries(previous).forEach(([key, value]) => {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      })
    },
  }
  process.env.IMAGE_LAYER_DECOMPOSE_CREATE_TASK_URL = new URL("/layer_dec_create_task", server.url).href
  process.env.IMAGE_GET_HISTORY_URL = new URL("/get_history", server.url).href
  const base64 = Buffer.from(pngHeader(800, 600)).toString("base64")
  const image = `data:image/png;base64,${base64}`
  // 任务类型是 layer_dec_jimeng，请求走 nexo 的 layer_dec_create_task；只传纯 base64 的 image，不传 ref_img_list
  // 分辨率档位 + 宽高比按官方分辨率表换算 target_size，mode 和 prompt 透传前端选择
  await createInternalGeneration({
    capability: "image.layer-separation",
    prompt: "分离主体图层",
    styleModel: "seedream-5-pro",
    referenceImages: [image],
    aspectRatio: "3:4",
    extra: { mode: "1.5K", resolution: "1.5K", skipPromptRefine: true },
  })
  expect(requests[0]!.task_type).toBe(LAYER_DECOMPOSITION_TASK_TYPE)
  expect(requests[0]!.args).toEqual({
    tag_name: "即梦",
    num_image: 1,
    target_size: { width: 1344, height: 1792 },
    mode: "1.5K",
    image: base64,
    prompt: "分离主体图层",
  })
  expect("ref_img_list" in requests[0]!.args).toBe(false)
  // 智能选项传 auto，未匹配比例时尺寸取原图本身，prompt 仍动态透传
  await createInternalGeneration({
    capability: "image.layer-separation",
    prompt: "继续分离",
    styleModel: "seedream-5-pro",
    referenceImages: [image],
    aspectRatio: "auto",
    extra: { mode: "auto", resolution: "auto" },
  })
  expect(requests[1]!.task_type).toBe(LAYER_DECOMPOSITION_TASK_TYPE)
  expect(requests[1]!.args).toEqual({
    tag_name: "即梦",
    num_image: 1,
    target_size: { width: 800, height: 600 },
    mode: "auto",
    image: base64,
    prompt: "继续分离",
  })
  expect(requests).toHaveLength(2)
})

test("a succeeded layer separation query keeps the base image and returns layers sorted by zIndex", async () => {
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json(response)
    },
  })
  const previous = process.env.IMAGE_QUERY_TASK_BASE_URL
  using environment = {
    [Symbol.dispose]() {
      if (previous === undefined) delete process.env.IMAGE_QUERY_TASK_BASE_URL
      else process.env.IMAGE_QUERY_TASK_BASE_URL = previous
    },
  }
  process.env.IMAGE_QUERY_TASK_BASE_URL = new URL("/query_task", server.url).href
  const query = await queryInternalGeneration({
    provider: "internel",
    model: "txt2img_jimeng_v2",
    capability: "image.layer-separation",
    toolAction: "generate_image",
    taskId: "layer-task",
    request: {},
  })
  expect(query.status).toBe("succeeded")
  expect(query.images).toEqual([{ kind: "image", url: "https://example.test/base.png" }])
  expect(query.layers?.map((layer) => [layer.zIndex, layer.image])).toEqual([
    [1, "https://example.test/toast.png"],
    [2, "https://example.test/cloud.png"],
  ])
})

test("a layer separation task still counts as succeeded when status lags behind progress 100 and output is ready", async () => {
  const lagging = {
    resp_code: "200",
    result: {
      status: 1,
      progress: 100,
      results_v2: [{
        status: 2,
        progress: 100,
        output: {
          layers: [
            { image: "https://example.test/toast.png", z_index: 1, name: "toast" },
            { image: "https://example.test/cloud.png", z_index: 2, name: "cloud" },
          ],
        },
      }],
    },
  }
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json(lagging)
    },
  })
  const previous = process.env.IMAGE_QUERY_TASK_BASE_URL
  using environment = {
    [Symbol.dispose]() {
      if (previous === undefined) delete process.env.IMAGE_QUERY_TASK_BASE_URL
      else process.env.IMAGE_QUERY_TASK_BASE_URL = previous
    },
  }
  process.env.IMAGE_QUERY_TASK_BASE_URL = new URL("/query_task", server.url).href
  const query = await queryInternalGeneration({
    provider: "internel",
    model: "layer_dec_jimeng",
    capability: "image.layer-separation",
    toolAction: "generate_image",
    taskId: "layer-lagging",
    request: {},
  })
  expect(query.status).toBe("succeeded")
  expect(query.progress).toBe(100)
  expect(query.images).toEqual([])
  expect(query.layers?.map((layer) => layer.zIndex)).toEqual([1, 2])
})

test("an explicitly failed query is not treated as succeeded even when progress is 100", async () => {
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json({
        resp_code: 200,
        result: {
          status: 4,
          progress: 100,
          results_v2: [{ status: 2, output: { image: "https://example.test/base.png" } }],
        },
      })
    },
  })
  const previous = process.env.IMAGE_QUERY_TASK_BASE_URL
  using environment = {
    [Symbol.dispose]() {
      if (previous === undefined) delete process.env.IMAGE_QUERY_TASK_BASE_URL
      else process.env.IMAGE_QUERY_TASK_BASE_URL = previous
    },
  }
  process.env.IMAGE_QUERY_TASK_BASE_URL = new URL("/query_task", server.url).href
  const query = await queryInternalGeneration({
    provider: "internel",
    model: "layer_dec_jimeng",
    capability: "image.layer-separation",
    toolAction: "generate_image",
    taskId: "layer-failed",
    request: {},
  })
  expect(query.status).toBe("failed")
  expect(query.rawStatus).toBe(4)
})

test("layer decomposition retries the whole task when a task succeeds without output", async () => {
  let createCount = 0
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/layer_dec_create_task") {
        createCount++
        return Response.json({ resp_code: 200, task_id: `retry-task-${createCount}` })
      }
      if (url.pathname === "/query_task") {
        if (url.searchParams.get("task_id") === "retry-task-1") {
          return Response.json({ resp_code: 200, result: { status: 2, progress: 100, results_v2: [{ status: 2, output: null }] } })
        }
        return Response.json(response)
      }
      return Response.json({ resp_code: 200, result: [] })
    },
  })
  const previous = {
    IMAGE_LAYER_DECOMPOSE_CREATE_TASK_URL: process.env.IMAGE_LAYER_DECOMPOSE_CREATE_TASK_URL,
    IMAGE_QUERY_TASK_BASE_URL: process.env.IMAGE_QUERY_TASK_BASE_URL,
    IMAGE_LAYER_DECOMPOSE_RETRY: process.env.IMAGE_LAYER_DECOMPOSE_RETRY,
  }
  using environment = {
    [Symbol.dispose]() {
      Object.entries(previous).forEach(([key, value]) => {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      })
    },
  }
  process.env.IMAGE_LAYER_DECOMPOSE_CREATE_TASK_URL = new URL("/layer_dec_create_task", server.url).href
  process.env.IMAGE_QUERY_TASK_BASE_URL = new URL("/query_task", server.url).href
  process.env.IMAGE_LAYER_DECOMPOSE_RETRY = "3"
  const image = `data:image/png;base64,${Buffer.from(pngHeader(1024, 1024)).toString("base64")}`
  const result = await decomposeImageLayers({ image })
  expect(createCount).toBe(2)
  expect(result.image).toBe("https://example.test/base.png")
  expect(result.layers.map((layer) => layer.zIndex)).toEqual([1, 2])
})

test("polling keeps waiting after a gateway 5xx instead of failing immediately", async () => {
  let queryCount = 0
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/create_task") {
        return Response.json({ resp_code: 200, task_id: "poll-5xx" })
      }
      if (url.pathname === "/query_task") {
        queryCount++
        if (queryCount === 1) return new Response("gateway error", { status: 502 })
        return Response.json({
          resp_code: 200,
          result: { status: 2, progress: 100, results_v2: [{ status: 2, output: { image: "https://example.test/ordinary.png" } }] },
        })
      }
      return Response.json({ resp_code: 200, result: [] })
    },
  })
  const previous = {
    IMAGE_CREATE_TASK_URL: process.env.IMAGE_CREATE_TASK_URL,
    IMAGE_GET_HISTORY_URL: process.env.IMAGE_GET_HISTORY_URL,
    IMAGE_QUERY_TASK_BASE_URL: process.env.IMAGE_QUERY_TASK_BASE_URL,
  }
  using environment = {
    [Symbol.dispose]() {
      Object.entries(previous).forEach(([key, value]) => {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      })
    },
  }
  process.env.IMAGE_CREATE_TASK_URL = new URL("/create_task", server.url).href
  process.env.IMAGE_GET_HISTORY_URL = new URL("/get_history", server.url).href
  process.env.IMAGE_QUERY_TASK_BASE_URL = new URL("/query_task", server.url).href
  const image = `data:image/png;base64,${Buffer.from(pngHeader(1024, 1024)).toString("base64")}`
  const result = await executeInternelImageGenerate({
    capability: "image.generate",
    prompt: "一只猫",
    styleModel: "seedream-5-pro",
    referenceImages: [image],
    extra: { pollIntervalMs: 1, maxPollCount: 5 },
  })
  expect(queryCount).toBe(2)
  expect(result.images).toEqual([{ kind: "image", url: "https://example.test/ordinary.png" }])
})
