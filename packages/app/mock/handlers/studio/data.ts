import { MOCK_STUDIO_RESULT_IMAGE } from "./result-image.js"

export const MOCK_DELAY_MS = 200

// 创建任务后多久返回成功（毫秒）。留几秒时间让前端看到「生成中」状态
export const MOCK_TASK_DURATION_MS = 5000

export const MOCK_LAYER_SEPARATION_TASK_TYPE = "layer_dec_jimeng"

export const MOCK_HISTORY_RESPONSE = {
  resp_code: 200,
  resp_msg: "success",
  result: [],
}

export const MOCK_CANCEL_RESPONSE = {
  resp_code: 200,
  resp_msg: "success",
  result: true,
}

export function mockCreateTaskResponse(taskId: string) {
  return {
    resp_code: 200,
    resp_msg: "success",
    result: {
      task_id: taskId,
    },
  }
}

export function mockLayerSeparationLayerImage(index: number) {
  const palette = [
    ["#ff8a65", "#ffccbc"],
    ["#4db6ac", "#b2dfdb"],
    ["#7986cb", "#c5cae9"],
    ["#ffb74d", "#ffe0b2"],
    ["#ba68c8", "#e1bee7"],
    ["#4fc3f7", "#b3e5fc"],
  ] as const
  const [from, to] = palette[(index - 1) % palette.length]!
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120" viewBox="0 0 160 120">',
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>`,
    `<rect x="18" y="14" width="124" height="92" rx="20" fill="url(#g)"/>`,
    `<text x="80" y="74" text-anchor="middle" font-family="Arial, sans-serif" font-size="42" font-weight="700" fill="#ffffff">${index}</text>`,
    "</svg>",
  ].join("")
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`
}

export function mockQueryTaskResponse(input: {
  taskId: string
  taskType?: string
  count?: number
  elapsedMs: number
  layerSeparation?: boolean
}) {
  if (input.elapsedMs < MOCK_TASK_DURATION_MS) {
    const progress = Math.min(99, Math.max(1, Math.round((input.elapsedMs / MOCK_TASK_DURATION_MS) * 100)))
    return {
      resp_code: 200,
      resp_msg: "success",
      result: {
        task_id: input.taskId,
        task_type: input.taskType ?? MOCK_LAYER_SEPARATION_TASK_TYPE,
        status: 1,
        progress,
        results_v2: [],
      },
    }
  }
  const count = Math.min(4, Math.max(1, input.count ?? 1))
  const layerSeparationLayers = input.layerSeparation
    ? [
        {
          image: MOCK_STUDIO_RESULT_IMAGE,
          clean_bg: "",
          z_index: 0,
          size: "1024x1024",
          output_format: "png",
          name: "底图",
          description: "图层分离底图",
        },
        ...Array.from({ length: 12 }, (_, index) => ({
          image: mockLayerSeparationLayerImage(index + 1),
          clean_bg: "",
          z_index: index + 1,
          size: "160x120",
          output_format: "svg",
          bounding_box: {
            absolute: [80 + index * 20, 120 + index * 10, 240 + index * 20, 240 + index * 10],
            normalized: [80, 120, 240, 240],
          },
          name: `拆分素材 ${index + 1}`,
          description: `图层分离 mock 素材 ${index + 1}`,
        })),
      ]
    : undefined
  return {
    resp_code: 200,
    resp_msg: "success",
    result: {
      task_id: input.taskId,
      task_type: input.taskType ?? MOCK_LAYER_SEPARATION_TASK_TYPE,
      status: 2,
      progress: 100,
      results_v2: Array.from({ length: count }, (_, index) => ({
        status: 2,
        progress: 100,
        execution_id: `mock-execution-${index + 1}`,
        output: layerSeparationLayers
          ? {
              image: MOCK_STUDIO_RESULT_IMAGE,
              clean_bg: "",
              layers: layerSeparationLayers,
            }
          : {
              image: MOCK_STUDIO_RESULT_IMAGE,
            },
      })),
    },
  }
}
