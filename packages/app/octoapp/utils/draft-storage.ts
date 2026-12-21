/**
 * Local draft snapshot storage.
 *
 * Version 3 stores the complete draft identity and content so the last input
 * (including attachments) can be recovered even if the app exits before the
 * debounced server save completes. Older v2/plain-text payloads are read
 * without throwing; callers migrate them into the v3 shape.
 */
export type StoredDraftAttachment = {
  id?: string
  filename: string
  mime?: string
  size?: number
  status?: string
  source?: string
  url?: string
  previewUrl?: string
  path?: string
  kind?: string
}

export type StoredDraft = {
  v: 3
  draftId: string
  sessionId?: string
  projectId?: string
  groupId?: string
  directory?: string
  revision?: number
  content: { text: string; files: unknown[]; doc?: unknown }
  attachments: StoredDraftAttachment[]
  pending: boolean
  /** Optional edit version used by failed-send restore checks. */
  editVersion?: number
  at: number
}

type LegacyDocPayload = {
  doc?: unknown
  content?: { doc?: unknown; text?: string }
  text?: string
}

export function readStoredDraft(key: string): StoredDraft | undefined {
  let raw: string | null
  try {
    raw = localStorage.getItem(key)
  } catch {
    return undefined
  }
  if (!raw) return undefined
  if (!raw.startsWith("{")) {
    return {
      v: 3,
      draftId: "",
      content: { text: raw, files: [] },
      attachments: [],
      pending: false,
      at: 0,
    }
  }
  try {
    const parsed = JSON.parse(raw) as LegacyDocPayload & Partial<StoredDraft>
    if (parsed.v === 3 && parsed.content && typeof parsed.content === "object") {
      const content = parsed.content as { text?: unknown; files?: unknown; doc?: unknown }
      return {
        v: 3,
        draftId: typeof parsed.draftId === "string" ? parsed.draftId : "",
        sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : undefined,
        projectId: typeof parsed.projectId === "string" ? parsed.projectId : undefined,
        groupId: typeof parsed.groupId === "string" ? parsed.groupId : undefined,
        directory: typeof parsed.directory === "string" ? parsed.directory : undefined,
        revision: typeof parsed.revision === "number" ? parsed.revision : undefined,
        content: {
          text: typeof content.text === "string" ? content.text : "",
          files: Array.isArray(content.files) ? content.files : [],
          doc: content.doc,
        },
        attachments: Array.isArray(parsed.attachments) ? (parsed.attachments as StoredDraftAttachment[]) : [],
        pending: parsed.pending === true,
        editVersion: typeof parsed.editVersion === "number" ? parsed.editVersion : undefined,
        at: typeof parsed.at === "number" ? parsed.at : 0,
      }
    }
    const doc = parsed.doc ?? parsed.content?.doc
    const text = typeof parsed.text === "string" ? parsed.text : parsed.content?.text ?? ""
    if (!doc && !text) return undefined
    return {
      v: 3,
      draftId: "",
      content: { text, files: [], doc },
      attachments: [],
      pending: false,
      at: 0,
    }
  } catch {
    return undefined
  }
}

export function writeStoredDraft(
  key: string,
  draft: {
    draftId: string
    sessionId?: string
    projectId?: string
    groupId?: string
    directory?: string
    revision?: number
    content: unknown
    attachments: unknown[]
    pending: boolean
    editVersion?: number
    at: number
  },
) {
  const payload: StoredDraft = {
    v: 3,
    draftId: draft.draftId,
    sessionId: draft.sessionId,
    projectId: draft.projectId,
    groupId: draft.groupId,
    directory: draft.directory,
    revision: draft.revision,
    content: draft.content as StoredDraft["content"],
    attachments: draft.attachments as StoredDraftAttachment[],
    pending: draft.pending,
    editVersion: draft.editVersion,
    at: draft.at,
  }
  try {
    localStorage.setItem(key, JSON.stringify(payload))
  } catch {
    // localStorage can be unavailable/full; server draft remains the fallback.
  }
}

export function removeStoredDraft(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

const LAST_DRAFT_PREFIX = "octo:draft:last:"

export function lastDraftStorageKey(scope: string, directory: string | undefined) {
  return `${LAST_DRAFT_PREFIX}${scope}:${directory ?? ""}`
}

export function readLastDraftId(scope: string, directory: string | undefined): string | undefined {
  try {
    return localStorage.getItem(lastDraftStorageKey(scope, directory)) ?? undefined
  } catch {
    return undefined
  }
}

export function writeLastDraftId(scope: string, directory: string | undefined, draftId: string) {
  try {
    localStorage.setItem(lastDraftStorageKey(scope, directory), draftId)
  } catch {
    // ignore
  }
}

/**
 * Read the old per-project/global `__draft__` payload once. Returns the doc
 * (or plain text) plus the key that held it so the caller can remove it after
 * the data has been copied into the new draft identity.
 */
export function readLegacyDraft(
  prefix: string,
  projectDir: string | undefined,
  options?: { allowGlobal?: boolean },
): { key: string; doc?: unknown; text?: string } | undefined {
  const candidates: string[] = []
  if (projectDir) candidates.push(`${prefix}__draft__:${projectDir}`)
  if (options?.allowGlobal) candidates.push(`${prefix}__draft__`)
  for (const key of candidates) {
    let raw: string | null = null
    try {
      raw = localStorage.getItem(key)
    } catch {
      continue
    }
    if (!raw) continue
    if (!raw.startsWith("{")) return { key, text: raw }
    try {
      const parsed = JSON.parse(raw) as LegacyDocPayload
      const doc = parsed.doc ?? parsed.content?.doc
      if (doc) return { key, doc }
      const text = typeof parsed.text === "string" ? parsed.text : parsed.content?.text
      if (text) return { key, text }
    } catch {
      // Try the next candidate.
    }
  }
  return undefined
}
