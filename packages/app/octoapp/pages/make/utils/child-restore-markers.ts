import type { Message } from "@opencode-ai/sdk/v2/client"
import { scanDesignPlanFromMessages } from "./design-plan-scanner"
import { scanModuleListFromMessages, scanPatternMatchFromMessages } from "./pattern-sub-scanner"

export type ChildRestoreMarkerKind = "plan" | "pattern"

type RestorePartLike = { type: string; text?: string }
export type RestorePartStore = Record<string, readonly RestorePartLike[] | undefined>

const MODULE_MATCH_PROMPT = "[模块匹配]"

function concatText(parts: readonly RestorePartLike[] | undefined): string {
  if (!parts?.length) return ""
  return parts
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text!)
    .join("\n")
}

/** 子会话恢复所需的最小业务标记是否已在当前已加载分页中。 */
export function hasChildRestoreMarker(input: {
  kind: ChildRestoreMarkerKind
  sessionID: string
  messages: readonly Message[] | undefined
  parts: RestorePartStore
}): boolean {
  const messages = input.messages as Message[] | undefined
  const parts = input.parts as Record<string, RestorePartLike[] | undefined>
  if (input.kind === "plan") {
    return !!scanDesignPlanFromMessages(messages, parts, input.sessionID)
  }
  if (scanPatternMatchFromMessages(messages, parts) || scanModuleListFromMessages(messages, parts)) return true
  for (const message of input.messages ?? []) {
    if (message.role !== "user") continue
    if (concatText(input.parts[message.id]).includes(MODULE_MATCH_PROMPT)) return true
  }
  // 最新一轮停在用户输入且尚无 assistant 标记：当前阶段就是 match，无需回溯旧历史弹旧匹配。
  return input.messages?.at(-1)?.role === "user"
}

export type ChildRestoreMarkerLoadStop = "found" | "complete" | "limit" | "cancelled" | "busy"

/**
 * 恢复 Plan/Pattern 业务状态时按页补齐历史，直到找到标记、历史耗尽、取消或达到页上限。
 * 不发起全量历史初始化请求；已加载最近页包含标记时直接返回，不产生额外请求。
 */
export async function loadChildRestoreMarkerHistory(input: {
  kind: ChildRestoreMarkerKind
  sessionID: string
  pageSize: number
  maxPages: number
  isCurrent: () => boolean
  hasMore: () => boolean
  isLoading?: () => boolean
  read: () => { messages?: readonly Message[]; parts: RestorePartStore }
  loadMore: (limit: number) => Promise<unknown>
}): Promise<{ stop: ChildRestoreMarkerLoadStop; pagesLoaded: number }> {
  let pagesLoaded = 0
  const found = () => {
    const snapshot = input.read()
    return hasChildRestoreMarker({
      kind: input.kind,
      sessionID: input.sessionID,
      messages: snapshot.messages,
      parts: snapshot.parts,
    })
  }
  while (true) {
    if (!input.isCurrent()) return { stop: "cancelled", pagesLoaded }
    if (found()) return { stop: "found", pagesLoaded }
    if (!input.hasMore()) return { stop: "complete", pagesLoaded }
    if (pagesLoaded >= input.maxPages) return { stop: "limit", pagesLoaded }
    if (input.isLoading?.()) return { stop: "busy", pagesLoaded }
    await input.loadMore(input.pageSize)
    pagesLoaded++
  }
}
