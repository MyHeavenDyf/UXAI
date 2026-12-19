import type { Message, Part } from "@opencode-ai/sdk/v2/client"
import type { WorkspaceKind } from "@/context/server"
import { isVisibleUserMessage } from "./visible-message"
import { collectRevertedFiles, recordWriteEvidence, type RevertDraftPart, type WriteEvidence } from "./restore-draft"

export type RevertEvidenceMessage = { id: string }

export type AuthoritativeChildSession = { id: string; parentID?: string }

/** 完整回退证据要求所有涉及会话都已同步且历史完整；缺失不能当作空消息。 */
export function assertRevertEvidenceComplete(
  sessionIDs: readonly string[],
  isComplete: (sessionID: string) => boolean,
): void {
  for (const sessionID of sessionIDs) {
    if (!isComplete(sessionID)) throw new Error("回退证据缺失或缓存已失效，请重试")
  }
}

export function selectAuthoritativeChildSessionIDs(
  parentID: string,
  children: readonly AuthoritativeChildSession[] | undefined,
): string[] {
  const ids = new Set<string>()
  for (const child of children ?? []) {
    if (child?.id && child.parentID === parentID) ids.add(child.id)
  }
  return [...ids].sort()
}

export type RevertUserMessage = { id: string; role?: string; time?: { created?: number } }
export type RevertVisiblePart = { type: string; synthetic?: boolean; metadata?: unknown }

/** 完整历史加载后判断目标消息是否为合并时间线（主+权威子会话）的首条可见用户消息。 */
export function isFirstVisibleUserMessage(input: {
  sessionID: string
  messageID: string
  revertID?: string
  messages: Record<string, readonly RevertUserMessage[] | undefined>
  parts: Record<string, readonly RevertVisiblePart[] | undefined>
  childSessionIDs?: readonly string[]
}): boolean {
  const visible: RevertUserMessage[] = []
  for (const sessionID of [input.sessionID, ...(input.childSessionIDs ?? [])]) {
    for (const message of input.messages[sessionID] ?? []) {
      if (message.role !== "user") continue
      if (input.revertID && message.id >= input.revertID) continue
      const parts = input.parts[message.id] as unknown as Part[] | undefined
      if (!isVisibleUserMessage(message as unknown as Message, parts)) continue
      visible.push(message)
    }
  }
  visible.sort(
    (a, b) =>
      (a.time?.created ?? 0) - (b.time?.created ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
  return visible[0]?.id === input.messageID
}

export type RevertEvidence = {
  preview: Array<{ path: string; created: boolean }>
  involved: string[]
  writeEvidence: Map<string, WriteEvidence>
  targetFound: boolean
}

/**
 * 回退预览（InsightTurn）与回退执行（executeRevert）共用的证据收集。
 * 预览与执行必须基于同一份消息/Part 与相同边界，避免“预览显示”和“实际删除”不一致。
 */
export function collectRevertEvidence(input: {
  sessionID: string
  messageID: string
  revertID?: string
  projectDir?: string
  kind?: WorkspaceKind
  childSessionIDs?: readonly string[]
  messages: Record<string, readonly RevertEvidenceMessage[] | undefined>
  parts: Record<string, readonly RevertDraftPart[] | undefined>
}): RevertEvidence {
  const { sessionID, messageID, revertID } = input
  const mainMsgs = (input.messages[sessionID] ?? []) as readonly RevertEvidenceMessage[]
  const liveMain = revertID ? mainMsgs.filter((m) => m.id < revertID) : mainMsgs
  const idx = liveMain.findIndex((m) => m.id === messageID)
  if (idx === -1) {
    return { preview: [], involved: [], writeEvidence: new Map(), targetFound: false }
  }

  const opts = { sessionId: sessionID, projectDir: input.projectDir, kind: input.kind }
  const beforeParts: RevertDraftPart[] = []
  const afterParts: RevertDraftPart[] = []
  for (let i = 0; i < idx; i++) {
    beforeParts.push(...((input.parts[liveMain[i].id] ?? []) as RevertDraftPart[]))
  }
  for (let i = idx + 1; i < liveMain.length; i++) {
    afterParts.push(...((input.parts[liveMain[i].id] ?? []) as RevertDraftPart[]))
  }

  const writeEvidence = new Map<string, WriteEvidence>()
  for (const m of liveMain) {
    recordWriteEvidence((input.parts[m.id] ?? []) as RevertDraftPart[], m.id, writeEvidence)
  }

  for (const childID of input.childSessionIDs ?? []) {
    const childMsgs = (input.messages[childID] ?? []) as readonly RevertEvidenceMessage[]
    const liveChild = revertID ? childMsgs.filter((m) => m.id < revertID) : childMsgs
    for (const m of liveChild) {
      const childParts = (input.parts[m.id] ?? []) as RevertDraftPart[]
      recordWriteEvidence(childParts, m.id, writeEvidence)
      if (m.id > messageID) afterParts.push(...childParts)
      else beforeParts.push(...childParts)
    }
  }

  const normalizePath = (p: string) => p.replace(/\\/g, "/")
  const existedBefore = new Set(collectRevertedFiles(beforeParts, opts).map(normalizePath))
  const afterFiles = collectRevertedFiles(afterParts, opts)
  const preview = afterFiles
    .filter((path) => /\.html?$/i.test(path.replace(/\\/g, "/")))
    .map((path) => ({
      path,
      created: !existedBefore.has(normalizePath(path)),
    }))
  const involved = [...new Set(afterFiles.map(normalizePath))]

  return { preview, involved, writeEvidence, targetFound: true }
}
