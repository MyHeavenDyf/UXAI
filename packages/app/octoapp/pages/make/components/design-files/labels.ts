import type { dict as enDict } from "@/i18n/en"

/**
 * Labels that used to live in `artifact-file-api.ts` as hardcoded Chinese.
 * Keeping the i18n mapping here avoids editing the shared API module while the
 * design-files surface is being made locale-aware.
 */
export type DesignFilesTranslate = (
  key: keyof typeof enDict,
  params?: Record<string, string | number | boolean>,
) => string

export function timeAgoLabel(ms: number, t: DesignFilesTranslate): string {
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
