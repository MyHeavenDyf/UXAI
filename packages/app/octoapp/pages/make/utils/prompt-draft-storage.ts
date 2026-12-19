import { sanitizeAttachmentsForDraft } from "./attachment-draft"

export type StoredPromptDraft = {
  docJSON: any
  attachments: unknown[]
  updatedAt: number
  recoveryTransactionId?: string
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">

export function createPromptDraftStorage(
  storage: StorageLike = localStorage,
  parseTextDoc: (text: string) => any = (text) => text,
) {
  const PREFIX = "octo:make:prompt:"
  const LEGACY_DRAFT_KEY = PREFIX + "__draft__"
  const keyFor = (sessionId: string | undefined, directory: string | undefined) =>
    sessionId ? PREFIX + sessionId : `${PREFIX}draft:${directory ?? ""}`

  const parse = (raw: string | null): StoredPromptDraft | null => {
    if (!raw) return null
    if (!raw.startsWith("{")) {
      return { docJSON: parseTextDoc(raw), attachments: [], updatedAt: 0 }
    }
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown> | null
      if (!parsed || typeof parsed !== "object") return null
      const docJSON = "doc" in parsed ? parsed.doc : "docJSON" in parsed ? parsed.docJSON : undefined
      const attachments = sanitizeAttachmentsForDraft(Array.isArray(parsed.attachments) ? parsed.attachments : [])
      const updatedAt = typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0
      const recoveryTransactionId =
        typeof parsed.recoveryTransactionId === "string" && parsed.recoveryTransactionId
          ? parsed.recoveryTransactionId
          : undefined
      return { docJSON, attachments, updatedAt, recoveryTransactionId }
    } catch {
      return null
    }
  }

  return {
    keyFor,
    load(sessionId: string | undefined, directory: string | undefined): StoredPromptDraft | null {
      try {
        const key = keyFor(sessionId, directory)
        const raw = storage.getItem(key)
        if (raw) return parse(raw)
        if (sessionId) return null
        // 旧全局新会话草稿一次性迁移到当前工作目录作用域
        const legacyRaw = storage.getItem(LEGACY_DRAFT_KEY)
        if (!legacyRaw) return null
        const legacy = parse(legacyRaw)
        if (!legacy) return null
        const migrated = { ...legacy, updatedAt: 0 }
        try {
          storage.setItem(
            key,
            JSON.stringify({ v: 3, doc: migrated.docJSON ?? null, attachments: migrated.attachments, updatedAt: 0 }),
          )
          storage.removeItem(LEGACY_DRAFT_KEY)
        } catch {
          // 迁移写入失败时保留旧草稿，避免丢失
        }
        return migrated
      } catch {
        return null
      }
    },
    save(
      sessionId: string | undefined,
      directory: string | undefined,
      docJSON: any,
      attachments: unknown[],
      recoveryTransactionId?: string,
    ): boolean {
      try {
        storage.setItem(
          keyFor(sessionId, directory),
          JSON.stringify({
            v: 3,
            doc: docJSON ?? null,
            attachments: sanitizeAttachmentsForDraft(attachments ?? []),
            updatedAt: Date.now(),
            ...(recoveryTransactionId ? { recoveryTransactionId } : {}),
          }),
        )
        return true
      } catch (err) {
        console.warn("[octo:make] persist prompt draft failed", { sessionId, directory, err })
        return false
      }
    },
  }
}

export type PromptDraftStorage = ReturnType<typeof createPromptDraftStorage>
