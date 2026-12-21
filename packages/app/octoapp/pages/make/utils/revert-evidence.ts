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
  /** 预览与执行共用的证据版本；任何影响删除/恢复集合的变化都会改变它。 */
  version: string
}

export type RevertEvidenceSnapshot = {
  messages: Record<string, readonly RevertEvidenceMessage[]>
  parts: Record<string, readonly RevertDraftPart[]>
}

/**
 * 完整历史校验后只捕获 store 引用，不深拷贝全部消息 Part：
 * 预览/执行在同步段内消费快照，避免为完整历史再复制一份内存与 CPU 开销。
 */
export function captureRevertEvidenceSnapshot(input: {
  sessionIDs: readonly string[]
  messages: Record<string, readonly RevertEvidenceMessage[] | undefined>
  parts: Record<string, readonly RevertDraftPart[] | undefined>
  isComplete: (sessionID: string) => boolean
}): RevertEvidenceSnapshot {
  assertRevertEvidenceComplete(input.sessionIDs, input.isComplete)
  const messages: RevertEvidenceSnapshot["messages"] = {}
  const parts: RevertEvidenceSnapshot["parts"] = {}
  for (const sessionID of input.sessionIDs) {
    const list = input.messages[sessionID] ?? []
    messages[sessionID] = list
    for (const message of list) {
      parts[message.id] = input.parts[message.id] ?? []
    }
  }
  return { messages, parts }
}

function evidenceVersion(source: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${hash.toString(16).padStart(8, "0")}-${source.length}`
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
    const version = evidenceVersion(
      JSON.stringify({ sessionID, messageID, revertID: revertID ?? null, targetFound: false }),
    )
    return { preview: [], involved: [], writeEvidence: new Map(), targetFound: false, version }
  }

  const opts = { sessionId: sessionID, projectDir: input.projectDir, kind: input.kind }
  const normalizePath = (p: string) => p.replace(/\\/g, "/")
  const beforePaths = new Set<string>()
  const afterPaths = new Map<string, string>()
  const addBefore = (parts: readonly RevertDraftPart[]) => {
    for (const path of collectRevertedFiles(parts as RevertDraftPart[], opts)) beforePaths.add(normalizePath(path))
  }
  const addAfter = (parts: readonly RevertDraftPart[]) => {
    for (const path of collectRevertedFiles(parts as RevertDraftPart[], opts)) {
      const normalized = normalizePath(path)
      if (!afterPaths.has(normalized)) afterPaths.set(normalized, path)
    }
  }
  const writeEvidence = new Map<string, WriteEvidence>()
  for (let i = 0; i < liveMain.length; i++) {
    const m = liveMain[i]
    const parts = (input.parts[m.id] ?? []) as RevertDraftPart[]
    recordWriteEvidence(parts, m.id, writeEvidence)
    if (i < idx) addBefore(parts)
    else if (i > idx) addAfter(parts)
  }

  for (const childID of input.childSessionIDs ?? []) {
    const childMsgs = (input.messages[childID] ?? []) as readonly RevertEvidenceMessage[]
    const liveChild = revertID ? childMsgs.filter((m) => m.id < revertID) : childMsgs
    for (const m of liveChild) {
      const childParts = (input.parts[m.id] ?? []) as RevertDraftPart[]
      recordWriteEvidence(childParts, m.id, writeEvidence)
      if (m.id > messageID) addAfter(childParts)
      else addBefore(childParts)
    }
  }

  const afterFiles = [...afterPaths.values()]
  const preview = afterFiles
    .filter((path) => /\.html?$/i.test(path.replace(/\\/g, "/")))
    .map((path) => ({
      path,
      created: !beforePaths.has(normalizePath(path)),
    }))
  const involved = [...afterPaths.keys()]
  const version = evidenceVersion(
    JSON.stringify({
      sessionID,
      messageID,
      revertID: revertID ?? null,
      childSessionIDs: [...(input.childSessionIDs ?? [])].sort(),
      preview,
      involved,
      writeEvidence: [...writeEvidence.entries()]
        .map(([path, evidence]) => [path, evidence.msgId, evidence.existed ?? null])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      targetFound: true,
    }),
  )

  return { preview, involved, writeEvidence, targetFound: true, version }
}
