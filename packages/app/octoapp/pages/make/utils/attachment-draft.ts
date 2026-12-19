export type PersistedDraftAttachment = {
  id: string
  filename: string
  mime: string
  size: number
  status: "done" | "error"
  source: "external" | "local" | "pending"
  path?: string
  kind?: string
  url?: string
}

type AttachmentLike = {
  id?: unknown
  filename?: unknown
  mime?: unknown
  size?: unknown
  status?: unknown
  source?: unknown
  path?: unknown
  kind?: unknown
  url?: unknown
  previewUrl?: unknown
  dataUrl?: unknown
  error?: unknown
  retriable?: unknown
}

export function isRecoverableAttachmentPath(path: unknown): path is string {
  if (typeof path !== "string") return false
  const trimmed = path.trim()
  if (!trimmed) return false
  return !/^(?:blob:|data:)/i.test(trimmed)
}

export function sanitizeAttachmentForDraft(input: AttachmentLike | null | undefined): PersistedDraftAttachment | null {
  if (!input || typeof input !== "object") return null
  const id = typeof input.id === "string" ? input.id : ""
  const filename = typeof input.filename === "string" ? input.filename : ""
  if (!id || !filename) return null
  const path = isRecoverableAttachmentPath(input.path) ? input.path.trim() : undefined
  const url =
    typeof input.url === "string" && input.url.trim() && !/^blob:/i.test(input.url.trim())
      ? input.url.trim()
      : undefined
  if (!path && !url) return null
  const status =
    input.status === "error"
      ? "error"
      : input.status === "uploading"
        ? "done"
        : "done"
  const source: PersistedDraftAttachment["source"] =
    input.source === "external" || input.source === "local" || input.source === "pending"
      ? input.source
      : "local"
  return {
    id,
    filename,
    mime: typeof input.mime === "string" ? input.mime : "",
    size: typeof input.size === "number" ? input.size : 0,
    status,
    source,
    ...(path ? { path } : {}),
    ...(typeof input.kind === "string" && input.kind ? { kind: input.kind } : {}),
    ...(url ? { url } : {}),
  }
}

export function sanitizeAttachmentsForDraft(list: readonly unknown[] | null | undefined): PersistedDraftAttachment[] {
  if (!Array.isArray(list)) return []
  return list
    .map((item) => sanitizeAttachmentForDraft(item as AttachmentLike))
    .filter((item): item is PersistedDraftAttachment => item !== null)
}
