import { batch, createEffect, on, onCleanup } from "solid-js"
import type { Attachment } from "../components/attachment-bar"
import { sanitizeAttachmentsForDraft } from "./attachment-draft"
import { resolveComposerDraft, type RecoverableDraft } from "./draft-recovery"
import type { PromptDraftStorage } from "./prompt-draft-storage"
import { isSameSessionView, type SessionView } from "./session-view"

export type RecoveryBinding =
  | { scope: "session"; sessionId: string; transactionId: string }
  | { scope: "new-chat"; directory: string | undefined; transactionId: string }

export function createComposerDraftController(input: {
  promptDoc: () => any
  setPromptDoc: (value: any) => void
  attachments: () => Attachment[]
  setAttachments: (value: Attachment[]) => void
  storage: PromptDraftStorage
  readPending: (sessionId: string | undefined) => RecoverableDraft | null
  readNewChat: (directory: string | undefined) => RecoverableDraft | null
  onReplaceDoc: (doc: any) => void
  onAfterHydrate?: (sessionId: string | undefined, directory: string | undefined) => void
  saveDelayMs?: number
}) {
  let sessionId: string | undefined
  let directory: string | undefined
  let hydrated = false
  let activeBinding: RecoveryBinding | null = null
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  const saveDelayMs = input.saveDelayMs ?? 150
  let lastPersistedKey: string | undefined

  const snapshotKey = () =>
    JSON.stringify([
      sessionId ?? null,
      directory ?? null,
      input.promptDoc() ?? null,
      sanitizeAttachmentsForDraft(input.attachments()),
      activeBinding?.transactionId ?? null,
    ])
  const saveSnapshot = (force = false) => {
    const key = snapshotKey()
    // 会话切换/组件销毁时的 flush 只应落盘真实变化；重复写会刷新 updatedAt，
    // 让旧的普通草稿在版本比较时压过更新的事务恢复草稿。
    if (!force && key === lastPersistedKey) return true
    const saved = input.storage.save(
      sessionId,
      directory,
      input.promptDoc(),
      input.attachments(),
      activeBinding?.transactionId,
    )
    if (saved) lastPersistedKey = key
    return saved
  }
  const flush = () => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
      saveTimer = undefined
    }
    if (!hydrated) return
    saveSnapshot()
  }
  createEffect(on(() => [input.promptDoc(), input.attachments()] as const, () => {
    if (!hydrated) return
    if (saveTimer !== undefined) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      if (!hydrated) return
      saveSnapshot()
    }, saveDelayMs)
  }, { defer: true }))
  onCleanup(flush)

  const hydrate = (nextSessionId: string | undefined, nextDirectory: string | undefined) => {
    // 先保存旧会话完整草稿快照，再加载新会话正文和附件
    if (hydrated) flush()
    sessionId = nextSessionId
    directory = nextDirectory
    const normal = input.storage.load(sessionId, directory)
    const recovery = sessionId ? input.readPending(sessionId) : input.readNewChat(directory)
    const resolved = resolveComposerDraft(normal, recovery)
    activeBinding = resolved.recoveryTransactionId
      ? sessionId
        ? { scope: "session", sessionId, transactionId: resolved.recoveryTransactionId }
        : { scope: "new-chat", directory, transactionId: resolved.recoveryTransactionId }
      : null
    hydrated = false
    batch(() => {
      input.setPromptDoc(resolved.docJSON)
      input.setAttachments((resolved.attachments ?? []) as Attachment[])
    })
    if (resolved.source === "recovery") {
      saveSnapshot(true)
    } else {
      // 普通草稿已存在于 storage；仅更新基线，不在 hydrate 时刷新其版本。
      lastPersistedKey = snapshotKey()
    }
    hydrated = true
    input.onReplaceDoc(resolved.docJSON)
    input.onAfterHydrate?.(sessionId, directory)
  }

  return {
    hydrate,
    flush,
    get binding() {
      return activeBinding
    },
    setBinding(binding: RecoveryBinding | null) {
      activeBinding = binding
    },
    clearBindingIf(transactionId: string) {
      if (activeBinding?.transactionId === transactionId) activeBinding = null
    },
  }
}

/** 异步会话操作完成后，只有仍停留在发起时的视图才允许修改草稿事务绑定。 */
export function applyRecoveryBindingForView(input: {
  view: SessionView
  currentView: SessionView
  binding: RecoveryBinding | null
  setBinding: (binding: RecoveryBinding | null) => void
}): boolean {
  if (!isSameSessionView(input.view, input.currentView)) return false
  input.setBinding(input.binding)
  return true
}
