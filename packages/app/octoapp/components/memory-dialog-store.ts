// 记忆对话框的数据状态:服务端拉取 + 乐观删除 + 保存(新增/编辑)+ 关联对话候选列表。
// IO 由调用方注入(与 settings-memory-list 同构):请求以发起时的 directory +
// 请求序号为凭证,目录切换后到达的旧响应不得写入当前 store。
// 写操作(删除/保存)一次只允许一个在途,且不与刷新并发。
import { createStore } from "solid-js/store"

export type MemoryScope = "project" | "personal"
export type MemoryType = "user" | "feedback" | "project" | "reference"

// 关联对话候选(编辑器"关联对话"下拉):只用到 id 与标题
export type MemorySession = { id: string; title?: string }

const TYPES: readonly MemoryType[] = ["user", "feedback", "project", "reference"]

export type MemoryRow = {
  topic: string
  scope: MemoryScope
  type: string
  content: string
  summary: string
  time_updated: number
  title?: string
  origin?: "user" | "ai"
  locked?: boolean
  source?: string
  source_session_id?: string
  source_session_title?: string
}

export type MemoryForm = {
  title: string
  content: string
  type: MemoryType
  scope: MemoryScope
  sessionId: string
}

export type MemoryDialogInput = {
  directory: () => string
  load: (directory: string) => Promise<MemoryRow[]>
  remove: (directory: string, row: MemoryRow) => Promise<void>
  save: (directory: string, form: MemoryForm, current: MemoryRow | undefined) => Promise<MemoryRow>
  // 关联对话候选列表:按 directory 加载
  loadSessions: (directory: string) => Promise<MemorySession[]>
  onError: (message: string) => void
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))
const newestFirst = (a: MemoryRow, b: MemoryRow) => b.time_updated - a.time_updated
// 行对象经过界面状态传递后引用会变化,同一行按作用范围 + 主题名识别
const sameRow = (a: MemoryRow, b: MemoryRow) => a.topic === b.topic && a.scope === b.scope

export const displayTitle = (row: MemoryRow) => row.title || row.summary || row.topic

export const emptyForm = (): MemoryForm => ({
  title: "",
  content: "",
  type: "project",
  scope: "personal",
  sessionId: "",
})

export const formOf = (row: MemoryRow): MemoryForm => ({
  title: displayTitle(row),
  content: row.content,
  type: TYPES.find((type) => type === row.type) ?? "project",
  scope: row.scope,
  sessionId: row.source_session_id ?? "",
})

export const matchesQuery = (row: MemoryRow, query: string) => {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [displayTitle(row), row.content, row.source_session_title ?? ""].some((text) => text.toLowerCase().includes(q))
}

export const formatTime = (time: number) => {
  const d = new Date(time)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function createMemoryDialog(input: MemoryDialogInput) {
  const [store, setStore] = createStore({
    directory: "",
    rows: [] as MemoryRow[],
    loading: false,
    busy: false,
    // 关联对话候选:缓存绑定 directory(sessionsDirectory),空列表也算加载成功(sessionsLoaded)
    sessions: [] as MemorySession[],
    sessionsDirectory: "",
    sessionsLoaded: false,
    sessionsLoading: false,
  })

  let requestSeq = 0
  let sessionSeq = 0

  const refresh = async () => {
    const directory = input.directory()
    if (!directory) return
    const request = ++requestSeq
    setStore({ directory, loading: true })
    try {
      const rows = await input.load(directory)
      if (request !== requestSeq || directory !== input.directory()) return
      setStore({ rows, loading: false })
    } catch (err) {
      if (request !== requestSeq || directory !== input.directory()) return
      setStore("loading", false)
      input.onError(message(err))
    }
  }

  const remove = async (row: MemoryRow) => {
    if (store.busy || store.loading || !store.directory) return false
    const request = requestSeq
    const directory = store.directory
    setStore("busy", true)
    setStore("rows", (rows) => rows.filter((candidate) => !sameRow(candidate, row)))
    try {
      await input.remove(directory, row)
      return request === requestSeq && directory === input.directory()
    } catch (err) {
      if (request === requestSeq && directory === input.directory()) {
        setStore("rows", (rows) => [row, ...rows].sort(newestFirst))
        input.onError(message(err))
      }
      return false
    } finally {
      setStore("busy", false)
    }
  }

  const save = async (form: MemoryForm, current?: MemoryRow) => {
    if (store.busy || store.loading || !store.directory) return false
    const request = requestSeq
    const directory = store.directory
    setStore("busy", true)
    try {
      const saved = await input.save(directory, form, current)
      if (request !== requestSeq || directory !== input.directory()) return false
      setStore("rows", (rows) =>
        [
          saved,
          ...rows.filter((candidate) => !sameRow(candidate, saved) && !(current && sameRow(candidate, current))),
        ].sort(newestFirst),
      )
      return true
    } catch (err) {
      input.onError(message(err))
      return false
    } finally {
      setStore("busy", false)
    }
  }

  const setSessionTitle = (row: MemoryRow, title: string) =>
    setStore("rows", (rows) =>
      rows.map((candidate) => (sameRow(candidate, row) ? { ...candidate, source_session_title: title } : candidate)),
    )

  // 项目切换:旧项目的会话缓存与在途请求一并失效(序号递增,迟到响应按凭证丢弃)
  const invalidateSessions = () => {
    sessionSeq++
    setStore({ sessions: [], sessionsDirectory: "", sessionsLoaded: false, sessionsLoading: false })
  }

  // 加载关联对话候选:同一目录已加载(含空列表)或加载中时不重复请求;
  // 目录与缓存不一致时先失效再加载。响应到达时校验请求序号与当前目录,
  // 两者任一不符即为迟到响应,不得写入
  const loadSessions = async () => {
    const directory = input.directory()
    if (!directory) return
    if (store.sessionsDirectory !== directory) invalidateSessions()
    if (store.sessionsLoaded || store.sessionsLoading) return
    const request = ++sessionSeq
    setStore({ sessionsDirectory: directory, sessionsLoading: true })
    try {
      const sessions = await input.loadSessions(directory)
      if (request !== sessionSeq || directory !== input.directory()) return
      setStore({ sessions, sessionsLoaded: true, sessionsLoading: false })
    } catch (err) {
      if (request !== sessionSeq || directory !== input.directory()) return
      setStore({ sessionsLoaded: false, sessionsLoading: false })
      input.onError(message(err))
    }
  }

  return { store, refresh, remove, save, setSessionTitle, loadSessions, invalidateSessions }
}
