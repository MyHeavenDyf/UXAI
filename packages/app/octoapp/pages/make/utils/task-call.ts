import type { Message } from "@opencode-ai/sdk/v2/client"
import type { PartLike } from "./visible-message"
import { resolveToolStatus, type ToolStatusContext } from "./tool-interruption"

export type TaskDisplayStatus = "running" | "done" | "partial" | "unknown" | "interrupted" | "error" | "cancelled"

export type TaskResult = {
  status?: string
  content: string
}

/** 解析 task 工具输出的 <task_result>，兼容带 status 属性的 partial/error。 */
export function taskResultOf(output: string | undefined): TaskResult {
  if (!output) return { content: "" }
  const match = output.match(/<task_result(?:\s+status="([^"]+)")?>([\s\S]*?)<\/task_result>/)
  if (!match) return { content: "" }
  return { status: match[1]?.toLowerCase(), content: match[2]?.trim() ?? "" }
}

/** task 工具创建子会话时写入子用户消息 part 的真实调用标记。 */
export function taskCallIdOfParts(parts: readonly PartLike[] | undefined): string | undefined {
  for (const part of parts ?? []) {
    if (part.type !== "text") continue
    if (typeof part.metadata !== "object" || part.metadata === null) continue
    const id = (part.metadata as Record<string, unknown>).task_call_id
    if (typeof id === "string" && id.length > 0) return id
  }
  return undefined
}

/**
 * 按真实 task 调用标记切分子会话消息。
 * 同一 task_id 被多轮复用时，每次 task 调用创建的子用户消息带不同 task_call_id，
 * 后续续跑/表单回填消息归入当前调用，直到下一次 task 调用开始。
 */
export function groupChildMessagesByTask(
  messages: readonly Message[],
  partsOf: (messageID: string) => readonly PartLike[] | undefined,
): { groups: Map<string, Message[]>; unmarked: Message[] } {
  const groups = new Map<string, Message[]>()
  const unmarked: Message[] = []
  let current: string | undefined
  for (const message of messages) {
    if (message.role === "user") {
      const marker = taskCallIdOfParts(partsOf(message.id))
      if (marker) current = marker
    }
    if (!current) {
      unmarked.push(message)
      continue
    }
    const list = groups.get(current) ?? []
    list.push(message)
    groups.set(current, list)
  }
  return { groups, unmarked }
}

/** 旧历史没有调用标记时，用 task 工具调用的时间窗口兜底，避免把其它轮次的内容并进来。 */
export function messagesInTaskWindow(
  messages: readonly Message[],
  start: number | undefined,
  end: number | undefined,
): Message[] {
  if (start === undefined) return [...messages]
  const until = end ?? Date.now()
  return messages.filter((message) => {
    const created = message.time?.created
    if (typeof created !== "number") return true
    return created >= start && created <= until
  })
}

/** 由工具终态、metadata 业务状态和 <task_result status> 共同决定卡片状态。 */
export function taskDisplayStatus(input: {
  stateStatus?: string
  stateError?: string
  metadata?: Record<string, unknown>
  output?: string
  context?: ToolStatusContext
}): TaskDisplayStatus {
  const base = resolveToolStatus({
    stateStatus: input.stateStatus,
    stateError: input.stateError,
    metadata: input.metadata,
    context: input.context,
  })
  if (base === "running") return "running"
  if (base === "cancelled") return "cancelled"
  if (base === "interrupted") return "interrupted"
  if (base === "unknown") return "unknown"
  if (base === "error") return "error"
  const metadata = input.metadata ?? {}
  const result = taskResultOf(input.output)
  const taskStatus = typeof metadata.taskStatus === "string" ? metadata.taskStatus : undefined
  const recoveryStatus = typeof metadata.recoveryStatus === "string" ? metadata.recoveryStatus : undefined
  if (taskStatus === "failed" || result.status === "error" || result.status === "failed") return "error"
  if (taskStatus === "unknown" || recoveryStatus === "unknown") return "unknown"
  if (taskStatus === "pending" || recoveryStatus === "pending" || result.status === "partial") return "partial"
  if (taskStatus === "complete" || recoveryStatus === "complete" || result.status === "complete") return "done"
  if (result.content.length > 0) return "done"
  return "unknown"
}
