export type RecoverableDraft = {
  docJSON: any
  attachments?: readonly unknown[]
  updatedAt?: number
  transactionId?: string
  recoveryTransactionId?: string
}

export type ResolvedComposerDraft = {
  docJSON: any
  attachments: readonly unknown[]
  source: "normal" | "recovery" | "none"
  updatedAt: number
  recoveryTransactionId?: string
}

function docHasContent(doc: any): boolean {
  if (!doc || typeof doc !== "object") return false
  if (typeof doc.text === "string" && doc.text.length > 0) return true
  if (doc.type === "mention") return true
  if (!Array.isArray(doc.content)) return false
  return doc.content.some((child: any) => docHasContent(child))
}

/**
 * 正文与附件作为同一草稿版本整体选择，禁止普通正文与旧恢复附件混用。
 * 空白普通草稿（如发送时清空）不覆盖唯一的恢复记录；用户编辑/删除附件后的新普通草稿优先。
 */
export function resolveComposerDraft(
  normal: RecoverableDraft | null | undefined,
  recovery: RecoverableDraft | null | undefined,
): ResolvedComposerDraft {
  const normalAttachments = normal?.attachments ?? []
  const normalHasContent =
    !!normal && (docHasContent(normal.docJSON) || normalAttachments.length > 0)
  if (!recovery) {
    return {
      docJSON: normal?.docJSON,
      attachments: normalAttachments,
      source: normal ? "normal" : "none",
      updatedAt: normal?.updatedAt ?? 0,
    }
  }
  if (!normalHasContent) {
    return {
      docJSON: recovery.docJSON,
      attachments: recovery.attachments ?? [],
      source: "recovery",
      updatedAt: recovery.updatedAt ?? 0,
      recoveryTransactionId: recovery.transactionId,
    }
  }
  const normalTime = normal!.updatedAt ?? 0
  const recoveryTime = recovery.updatedAt ?? 0
  const materializedFromRecovery =
    !!recovery.transactionId && normal!.recoveryTransactionId === recovery.transactionId
  if (materializedFromRecovery || normalTime >= recoveryTime) {
    const boundTx =
      recovery.transactionId && normal!.recoveryTransactionId === recovery.transactionId
        ? recovery.transactionId
        : undefined
    return {
      docJSON: normal!.docJSON,
      attachments: normalAttachments,
      source: "normal",
      updatedAt: normalTime,
      recoveryTransactionId: boundTx,
    }
  }
  return {
    docJSON: recovery.docJSON,
    attachments: recovery.attachments ?? [],
    source: "recovery",
    updatedAt: recoveryTime,
    recoveryTransactionId: recovery.transactionId,
  }
}
