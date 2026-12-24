import type { createGlobalSidebarStore } from "./global-sidebar-store"

const PROMPT_PREFIXES = {
  make: "octo:make:prompt:",
  insight: "octo:insight:prompt:",
} as const

type LegacyScope = keyof typeof PROMPT_PREFIXES
type LegacySidebarStore = Pick<ReturnType<typeof createGlobalSidebarStore>, "importDraft" | "locateSession">

function nodeText(node: unknown): string {
  if (!node || typeof node !== "object") return ""
  const value = node as {
    type?: unknown
    text?: unknown
    attrs?: { name?: unknown }
    content?: unknown
  }
  if (value.type === "text" && typeof value.text === "string") return value.text
  if (value.type === "mention") return `@${typeof value.attrs?.name === "string" ? value.attrs.name : ""}`
  if (value.type === "hard_break") return "\n"
  if (!Array.isArray(value.content)) return ""
  const children = value.content.map(nodeText)
  if (value.type === "doc") return children.join("\n")
  return children.join("")
}

function legacyContent(raw: string) {
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as { doc?: unknown } | unknown
      const doc =
        parsed && typeof parsed === "object" && "doc" in parsed ? (parsed as { doc?: unknown }).doc : parsed
      const text = nodeText(doc)
      return { text, doc }
    } catch {
      return { text: raw, doc: undefined }
    }
  }
  if (raw.startsWith("[")) {
    try {
      const doc = JSON.parse(raw) as unknown
      return { text: nodeText(doc), doc }
    } catch {
      return { text: raw, doc: undefined }
    }
  }
  return { text: raw, doc: undefined }
}

export async function importLegacyDrafts(sidebar: LegacySidebarStore, scope: LegacyScope) {
  const prefix = PROMPT_PREFIXES[scope]
  if (typeof localStorage === "undefined") return { imported: 0, skipped: 0, failed: 0 }
  const keys: string[] = []
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (key?.startsWith(prefix)) keys.push(key)
  }
  let imported = 0
  let skipped = 0
  let failed = 0
  for (const key of keys) {
    const raw = localStorage.getItem(key)
    if (!raw) {
      skipped += 1
      continue
    }
    const { text, doc } = legacyContent(raw)
    if (!text.trim()) {
      skipped += 1
      continue
    }
    const suffix = key.slice(prefix.length)
    const sessionId = suffix === "__draft__" ? undefined : suffix
    const located = sessionId ? await sidebar.locateSession(sessionId, scope) : undefined
    try {
      await sidebar.importDraft({
        legacyKey: key,
        scope,
        projectId: located?.project.id,
        groupId: located?.group?.id,
        sessionId: located ? sessionId : undefined,
        content: {
          text,
          files: [],
          ...(doc ? { legacyDoc: doc } : {}),
        },
        previewText: text.slice(0, 200),
      })
      imported += 1
    } catch {
      failed += 1
    }
  }
  return { imported, skipped, failed }
}

export async function importLegacyMakeDrafts(sidebar: LegacySidebarStore) {
  return importLegacyDrafts(sidebar, "make")
}
