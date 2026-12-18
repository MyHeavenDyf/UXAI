import { createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import { fetchInsightFiles, type InsightFileEntry } from "./insight-file-api"

export type MentionFiles = {
  sessionId?: string
  value: { generated: InsightFileEntry[]; uploaded: InsightFileEntry[] } | null
  loading: boolean
  load: () => Promise<void>
}

// 切会话或文件变动时只替换缓存。旧请求即使晚到，也只能写回旧会话的列表。
export function createMentionFiles(source: () => {
  sessionId?: string
  url: string
  directory: string
  refreshKey: number
}) {
  return createMemo(() => {
    const target = source()
    const [files, setFiles] = createStore<MentionFiles>({
      sessionId: target.sessionId,
      value: null,
      loading: false,
      async load() {
        if (!target.sessionId || files.loading || files.value) return
        setFiles("loading", true)
        await Promise.all([
          fetchInsightFiles(target.url, target.directory, target.sessionId, "outputs", { recursive: true }),
          fetchInsightFiles(target.url, target.directory, target.sessionId, "uploads", { recursive: true }),
        ]).then(
          ([generated, uploaded]) => setFiles({ value: { generated, uploaded }, loading: false }),
          (err) => {
            console.error("[octo:mention] load files failed", err)
            setFiles("loading", false)
          },
        )
      },
    })
    return files
  })
}
