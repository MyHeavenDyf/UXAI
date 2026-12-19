import { batch, createEffect, on, onCleanup } from "solid-js"
import type { Attachment } from "../components/attachment-bar"
import { resolveComposerDraft, type RecoverableDraft } from "./draft-recovery"
import type { PromptDraftStorage } from "./prompt-draft-storage"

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

  const saveSnapshot = () => {
    input.storage.save(
      sessionId,
      directory,
      input.promptDoc(),
      input.attachments(),
      activeBinding?.transactionId,
    )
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
    if (resolved.source === "recovery" || resolved.docJSON !== undefined || resolved.attachments.length > 0) {
      input.storage.save(
        sessionId,
        directory,
        resolved.docJSON,
        resolved.attachments as Attachment[],
        activeBinding?.transactionId,
      )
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
