import type { IncomingMessage, ServerResponse } from "node:http"
import {
  MOCK_CANCEL_RESPONSE,
  MOCK_DELAY_MS,
  MOCK_HISTORY_RESPONSE,
  mockCreateTaskResponse,
  mockQueryTaskResponse,
} from "./data.js"

// 内部生图网关的本地 mock（对应 packages/opencode 里 OCTO_CHANNEL=local 的接口地址）
export const prefix = [
  "/create_task",
  "/layer_dec_create_task",
  "/query_task",
  "/get_history",
  "/cancel_task",
  "/reboot_task",
  // 权限与提示词标签也走内部网关，本地验证 Studio（尤其 Seedream 权限）时需要一并 mock
  "/check_permissions",
  "/get_prompt_tags",
]

const mockEnabled = () => process.env.MOCK_API !== "false"

// 检查结果顺序对应 [视频, Seedream, 风格模板]：本地 mock 全部放开，便于验证图层分离
const MOCK_CHECK_PERMISSIONS_RESPONSE = {
  code: 200,
  resp_code: 200,
  data: [true, true, true],
}

// 提示词词库：返回空列表即可
const MOCK_PROMPT_TAGS_RESPONSE = {
  resp_code: 200,
  data: [],
}

type MockTask = {
  taskId: string
  taskType?: string
  count?: number
  layerSeparation?: boolean
  createdAt: number
}

const tasks = new Map<string, MockTask>()
let taskSequence = 0

function setCors(res: ServerResponse) {
  res.setHeader("Content-Type", "application/json")
  res.setHeader("Access-Control-Allow-Origin", "*")
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
  res.setHeader("Access-Control-Allow-Headers", "Content-Type")
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = ""
    req.on("data", (chunk) => {
      body += chunk
    })
    req.on("end", () => resolve(body))
  })
}

function sanitize(value: unknown): unknown {
  if (typeof value === "string") {
    if (/^data:image\//i.test(value)) {
      const index = value.indexOf(",")
      const base64 = index >= 0 ? value.slice(index + 1) : ""
      return `${index >= 0 ? value.slice(0, index + 1) : "data:image/;base64,"}<${base64.length} chars>`
    }
    if (value.length > 200 && /^[A-Za-z0-9+/=\s]+$/.test(value.slice(0, 200))) {
      return `<base64 ${value.length} chars>`
    }
    return value
  }
  if (Array.isArray(value)) return value.map(sanitize)
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitize(item)]))
  }
  return value
}

function parseTaskId(url: string) {
  try {
    return new URL(url, "http://localhost").searchParams.get("task_id") ?? ""
  } catch {
    return ""
  }
}

function cleanupExpiredTasks(now = Date.now()) {
  for (const [taskId, task] of tasks) {
    if (now - task.createdAt > 10 * 60_000) tasks.delete(taskId)
  }
}

function sendJson(res: ServerResponse, payload: unknown, delay = MOCK_DELAY_MS) {
  setCors(res)
  res.statusCode = 200
  setTimeout(() => res.end(JSON.stringify(payload)), delay)
}

export function handle(req: IncomingMessage, res: ServerResponse, next: () => void) {
  if (!mockEnabled()) return next()

  const pathname = (req.url ?? "").split("?")[0] ?? ""
  const isMockRoute = prefix.some((item) => pathname === item || pathname.startsWith(`${item}/`))
  if (!isMockRoute) return next()

  if (req.method === "OPTIONS") {
    setCors(res)
    res.statusCode = 204
    res.end()
    return
  }

  if (pathname === "/create_task" || pathname === "/reboot_task" || pathname === "/layer_dec_create_task") {
    if (req.method !== "POST") return next()
    void readBody(req).then((body) => {
      let payload: Record<string, unknown> = {}
      try {
        payload = JSON.parse(body) as Record<string, unknown>
      } catch {
        payload = {}
      }
      const now = Date.now()
      cleanupExpiredTasks(now)
      const args = payload.args && typeof payload.args === "object" && !Array.isArray(payload.args)
        ? (payload.args as Record<string, unknown>)
        : {}
      const taskId = `mock-studio-task-${now}-${++taskSequence}`
      const taskType = typeof payload.task_type === "string" ? payload.task_type : undefined
      const count = typeof args.num_image === "number" ? args.num_image : undefined
      // 图层分离/拆分走 layer_dec_jimeng + /layer_dec_create_task；同时也兼容旧结构（纯 base64 image 且无 ref_img_list）
      // 图生视频任务也会带 image，需要排除
      const layerSeparation =
        taskType === "layer_dec_jimeng" ||
        (typeof args.image === "string" &&
          !Array.isArray(args.ref_img_list) &&
          taskType !== "i2v_seedance" &&
          taskType !== "multi-i2v_seedance" &&
          taskType !== "t2v_seedance")
      tasks.set(taskId, { taskId, taskType, count, layerSeparation, createdAt: now })
      console.log(
        `[octo:studio-mock:${pathname.slice(1)}]`,
        JSON.stringify(
          {
            user: payload.user,
            task_type: taskType,
            args: sanitize(args),
            topLevelFields: sanitize(
              Object.fromEntries(Object.entries(payload).filter(([key]) => !["user", "task_type", "args"].includes(key))),
            ),
          },
          null,
          2,
        ),
      )
      sendJson(res, mockCreateTaskResponse(taskId))
    })
    return
  }

  if (pathname === "/query_task") {
    if (req.method !== "GET") return next()
    const now = Date.now()
    const taskId = parseTaskId(req.url ?? "")
    const task = tasks.get(taskId)
    // 没有记录的任务（例如服务重启后）直接返回成功，避免轮询卡住
    const created = task ?? { taskId, taskType: undefined, count: 1, layerSeparation: false, createdAt: now - 60_000 }
    if (!task) tasks.set(taskId, created)
    sendJson(
      res,
      mockQueryTaskResponse({
        taskId,
        taskType: created.taskType,
        count: created.count,
        layerSeparation: created.layerSeparation,
        elapsedMs: now - created.createdAt,
      }),
    )
    return
  }

  if (pathname === "/get_history") {
    if (req.method !== "POST") return next()
    void readBody(req).then(() => sendJson(res, MOCK_HISTORY_RESPONSE))
    return
  }

  if (pathname === "/check_permissions") {
    if (req.method !== "POST") return next()
    void readBody(req).then(() => {
      console.log("[octo:studio-mock:check_permissions] allow all (video/seedream/style-template)")
      sendJson(res, MOCK_CHECK_PERMISSIONS_RESPONSE)
    })
    return
  }

  if (pathname === "/get_prompt_tags") {
    if (req.method !== "GET") return next()
    console.log("[octo:studio-mock:get_prompt_tags] empty tag list")
    sendJson(res, MOCK_PROMPT_TAGS_RESPONSE)
    return
  }

  if (pathname === "/cancel_task") {
    if (req.method !== "GET") return next()
    const taskId = parseTaskId(req.url ?? "")
    if (taskId) tasks.delete(taskId)
    sendJson(res, MOCK_CANCEL_RESPONSE)
    return
  }

  return next()
}
