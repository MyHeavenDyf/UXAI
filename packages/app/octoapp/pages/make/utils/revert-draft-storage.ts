import { sanitizeAttachmentsForDraft } from "./attachment-draft"

export type StoredRevertDraft = {
  transactionId: string
  docJSON: any
  attachments: unknown[]
  updatedAt: number
}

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
        transactionId:
          typeof parsed.transactionId === "string" && parsed.transactionId ? parsed.transactionId : "legacy",
        docJSON: parsed.docJSON,
        attachments: sanitizeAttachmentsForDraft(Array.isArray(parsed.attachments) ? parsed.attachments : []),
        updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
      }
    } catch {
      return null
    }
  }

  const save = (
    key: string,
    transactionId: string,
    draft: { docJSON: any; attachments?: unknown[] },
  ): boolean => {
    try {
      storage.setItem(
        key,
        JSON.stringify({
          transactionId,
          docJSON: draft.docJSON,
          attachments: sanitizeAttachmentsForDraft(draft.attachments ?? []),
          updatedAt: Date.now(),
        }),
      )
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

  const clear = (key: string, transactionId?: string): void => {
    try {
      if (transactionId) {
        const current = parse(storage.getItem(key))
        if (!current || current.transactionId !== transactionId) return
      }
      storage.removeItem(key)
    } catch {}
  }

  return {
    savePending(
      sessionId: string,
      transactionId: string,
      draft: { docJSON: any; attachments?: unknown[] },
    ): boolean {
      if (!sessionId) return false
      return save(PENDING_REVERT_PREFIX + sessionId, transactionId, draft)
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
    clearPending(sessionId: string, transactionId?: string): void {
      if (!sessionId) return
      clear(PENDING_REVERT_PREFIX + sessionId, transactionId)
    },
    saveNewChatRecovery(
      directory: string | undefined,
      transactionId: string,
      draft: { docJSON: any; attachments?: unknown[] },
    ): boolean {
      return save(NEW_CHAT_RECOVERY_PREFIX + (directory ?? ""), transactionId, draft)
    },
    readNewChatRecovery(directory: string | undefined): StoredRevertDraft | null {
      return read(NEW_CHAT_RECOVERY_PREFIX + (directory ?? ""))
    },
    clearNewChatRecovery(directory: string | undefined, transactionId?: string): void {
      clear(NEW_CHAT_RECOVERY_PREFIX + (directory ?? ""), transactionId)
    },
  }
}
