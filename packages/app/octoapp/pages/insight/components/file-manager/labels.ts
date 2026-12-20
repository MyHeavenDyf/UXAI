import type { dict as enDict } from "@/i18n/en"
import type { InsightFileKind } from "../../utils/insight-file-api"
import type { ModifiedSection } from "../../utils/insight-file-store"

/**
 * File-manager labels that used to live in `insight-file-api.ts` as hardcoded
 * Chinese. Keeping the i18n mapping here avoids editing the shared API module
 * (and its own consumers) while the file manager is being made locale-aware.
 */
export type FileManagerTranslate = (
  key: keyof typeof enDict,
  params?: Record<string, string | number | boolean>,
) => string

const KIND_KEYS: Record<InsightFileKind, keyof typeof enDict> = {
  folder: "fileManager.kind.folder",
  html: "fileManager.kind.html",
  markdown: "fileManager.kind.markdown",
  json: "fileManager.kind.json",
  image: "fileManager.kind.image",
  pdf: "fileManager.kind.pdf",
  word: "fileManager.kind.word",
  ppt: "fileManager.kind.ppt",
  excel: "fileManager.kind.excel",
  code: "fileManager.kind.code",
  text: "fileManager.kind.text",
  video: "fileManager.kind.video",
  other: "fileManager.kind.other",
}

export function fileKindLabel(kind: InsightFileKind, t: FileManagerTranslate): string {
  return t(KIND_KEYS[kind] ?? "fileManager.kind.other")
}

const SECTION_KEYS: Record<ModifiedSection, keyof typeof enDict> = {
  today: "fileManager.section.today",
  yesterday: "fileManager.section.yesterday",
  previous7Days: "fileManager.section.previous7Days",
  previous30Days: "fileManager.section.previous30Days",
  older: "fileManager.section.older",
}

export function modifiedSectionLabel(section: ModifiedSection, t: FileManagerTranslate): string {
  return t(SECTION_KEYS[section])
}

export function timeAgoLabel(ms: number, t: FileManagerTranslate): string {
  const diff = Date.now() - ms
  const seconds = Math.floor(diff / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (days > 0) return t("common.time.daysAgo.short", { count: days })
  if (hours > 0) return t("common.time.hoursAgo.short", { count: hours })
  if (minutes > 0) return t("common.time.minutesAgo.short", { count: minutes })
  return t("common.time.justNow")
}
