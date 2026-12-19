export type StoredRevertDraft = { docJSON: any; attachments: unknown[] }

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">

const PENDING_REVERT_PREFIX = "octo:make:revert-draft:"
const NEW_CHAT_RECOVERY_PREFIX = "octo:make:revert-new-chat:"

export function createRevertDraftStorage(storage: StorageLike = localStorage) {
  const parse = (raw: string | null): StoredRevertDraft | null => {
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as Partial<StoredRevertDraft> | null
      if (!parsed || typeof parsed !== "object" || !parsed.docJSON) return null
      return {
        docJSON: parsed.docJSON,
        attachments: Array.isArray(parsed.attachments) ? parsed.attachments : [],
      }
    } catch {
      return null
    }
  }

  const save = (key: string, draft: { docJSON: any; attachments?: unknown[] }): boolean => {
    try {
      storage.setItem(key, JSON.stringify({ docJSON: draft.docJSON, attachments: draft.attachments ?? [] }))
      return true
    } catch (err) {
      console.warn("[octo:make] persist revert draft failed", { key, err })
      return false
    }
  }

  const read = (key: string): StoredRevertDraft | null => {
    try {
      const raw = storage.getItem(key)
      if (!raw) return null
      const parsed = parse(raw)
      if (!parsed) {
        storage.removeItem(key)
        return null
      }
      return parsed
    } catch {
      return null
    }
  }

  return {
    savePending(sessionId: string, draft: { docJSON: any; attachments?: unknown[] }): boolean {
      if (!sessionId) return false
      return save(PENDING_REVERT_PREFIX + sessionId, draft)
    },
    readPending(sessionId: string): StoredRevertDraft | null {
      if (!sessionId) return null
      return read(PENDING_REVERT_PREFIX + sessionId)
    },
    hasPending(sessionId: string): boolean {
      if (!sessionId) return false
      try {
        return !!storage.getItem(PENDING_REVERT_PREFIX + sessionId)
      } catch {
        return false
      }
    },
    clearPending(sessionId: string): void {
      if (!sessionId) return
      try { storage.removeItem(PENDING_REVERT_PREFIX + sessionId) } catch {}
    },
    saveNewChatRecovery(directory: string | undefined, draft: { docJSON: any; attachments?: unknown[] }): boolean {
      return save(NEW_CHAT_RECOVERY_PREFIX + (directory ?? ""), draft)
    },
    takeNewChatRecovery(directory: string | undefined): StoredRevertDraft | null {
      const key = NEW_CHAT_RECOVERY_PREFIX + (directory ?? "")
      const parsed = read(key)
      if (!parsed) return null
      try { storage.removeItem(key) } catch {}
      return parsed
    },
    clearNewChatRecovery(directory: string | undefined): void {
      try { storage.removeItem(NEW_CHAT_RECOVERY_PREFIX + (directory ?? "")) } catch {}
    },
  }
}
