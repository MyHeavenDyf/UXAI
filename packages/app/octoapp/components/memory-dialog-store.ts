// 记忆对话框的数据状态:服务端分页拉取 + 乐观删除 + 保存(新增/编辑)+ 关联对话候选列表。
// IO 由调用方注入(与 settings-memory-list 同构):请求以发起时的 directory +
// 请求序号为凭证,目录切换后到达的旧响应不得写入当前 store。
// 写操作(删除/保存)一次只允许一个在途,且不与刷新并发。
// 表格每次只取一页(按更新时间倒序),搜索在服务端完成:store 只持有当前页的条目
// 与搜索过滤后的总数,不一次性加载全部记忆。
import { createStore } from "solid-js/store"

export type MemoryScope = "project" | "personal"
export type MemoryType = "user" | "feedback" | "project" | "reference"

// 关联对话候选(编辑器"关联对话"级联选择):id、标题与 agent(用于按 insight/design 分组)
export type MemorySession = { id: string; title?: string; agent?: string }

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

// 表格每页条数:与服务端的默认页大小一致
export const MEMORY_PAGE_SIZE = 10

// 一页的请求:q 为搜索词(空串表示不过滤),offset 为本页第一条在全部结果中的序号
export type MemoryPage = { q: string; offset: number }

// 一页的数据:rows 已按更新时间倒序,total 为搜索过滤后的总数
export type MemoryPageData = { rows: MemoryRow[]; total: number }

export type MemoryDialogInput = {
  directory: () => string
  /** 表格每页条数:页码与偏移量的换算都以此为准 */
  pageSize: number
  load: (directory: string, page: MemoryPage) => Promise<MemoryPageData>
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

export const formatTime = (time: number) => {
  const d = new Date(time)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// ---------------------------------------------------------------------------
// SDK 请求结果解析(仅记忆弹窗使用;不改变全局 SDK 客户端的默认错误行为)。
// hey-api 客户端(throwOnError=false)的返回形状:成功 { data, response },
// 失败 { error, response? }——网络错误时 response 为 undefined,HTTP 错误时可用 response.status
// ---------------------------------------------------------------------------

export type SdkResult<T> = { data?: T; error?: unknown; response?: Response }

// 失败原因码:记忆接口 400 的响应体为 { message, reason }(即 error.reason);
// 其他错误(如 NotFoundError)把数据放在 error.data 下——两种结构都兼容,不假定 SDK 只返回其中一种
export const errorReason = (error: unknown) => {
  if (!error || typeof error !== "object") return undefined
  const candidate = error as { reason?: unknown; data?: { reason?: unknown } }
  if (typeof candidate.reason === "string") return candidate.reason
  const nested = candidate.data
  if (nested && typeof nested === "object" && typeof nested.reason === "string") return nested.reason
  return undefined
}

// 失败消息:同样兼容 error.message 与 error.data.message 两种结构
export const errorText = (error: unknown, fallback: string) => {
  if (!error || typeof error !== "object") return fallback
  const candidate = error as { message?: unknown; data?: { message?: unknown } }
  const message =
    candidate.message ?? (candidate.data && typeof candidate.data === "object" ? candidate.data.message : undefined)
  return typeof message === "string" && message ? message : fallback
}

// 保存失败的原因码 → 本地化文案 key;未映射的原因码沿用服务端消息(服务端消息不含用户提交的原始内容)
const SAVE_REASON_KEYS: Record<string, string> = {
  "topic-conflict": "memory.dialog.topicConflict",
  "move-failed": "memory.dialog.moveFailed",
  "sensitive-content": "memory.dialog.sensitiveContent",
  "session-not-found": "memory.dialog.sessionNotFound",
  // 名称与内容都相同的记忆已存在(查重由服务端在保存时执行)
  duplicate: "memory.dialog.duplicate",
}
export const saveErrorKey = (error: unknown) => SAVE_REASON_KEYS[errorReason(error) ?? ""]

// 请求失败的可读消息:有 HTTP 响应时沿用服务端消息;网络层失败(无响应,如断网)用本地化兜底文案
const failureMessage = (result: SdkResult<unknown>, fallback: string) => (result.response ? errorText(result.error, fallback) : fallback)

// 必须拿到数组的请求:请求失败或数据不是数组一律抛出明确错误,
// 不把 undefined/错误伪装成空列表(否则会被缓存为"已加载的空结果")
export const unwrapArray = <T>(result: SdkResult<T[]>, fallback: string): T[] => {
  if (result.error) throw new Error(failureMessage(result, fallback))
  if (!Array.isArray(result.data)) throw new Error(fallback)
  return result.data
}

// 必须拿到数据的请求(非数组,如分页结果):请求失败或没有数据一律抛出明确错误,
// 不把 undefined 断言成对象、不伪装成"没有记忆"
export const unwrapData = <T>(result: SdkResult<T>, fallback: string): T => {
  if (result.error || result.data === undefined) throw new Error(failureMessage(result, fallback))
  return result.data
}

// 单个资源:404 → undefined(资源确实不存在);网络错误/其他服务端错误 → 抛出(不得误报为"已删除")
export const unwrapResource = <T>(result: SdkResult<T>, fallback: string): T | undefined => {
  if (result.response?.status === 404) return undefined
  if (result.error || result.data === undefined) throw new Error(failureMessage(result, fallback))
  return result.data
}

export function createMemoryDialog(input: MemoryDialogInput) {
  const [store, setStore] = createStore({
    directory: "",
    // 当前页的条目(服务端已按搜索词过滤并按更新时间倒序)
    rows: [] as MemoryRow[],
    // 搜索过滤后的总数:总页数与"共 N 条"都以它为准
    total: 0,
    // 当前生效的搜索词,以及当前页第一条在全部结果中的序号
    query: "",
    offset: 0,
    // 当前 rows 所属的目录:只有 loadedDirectory === 当前目录时列表才可信(空串 = 尚无该目录的数据)
    loadedDirectory: "",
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

  // 总页数:总数不足一页时仍为 1 页
  const pages = () => Math.max(1, Math.ceil(store.total / input.pageSize))

  // 偏移量收敛:删除末页最后一条或搜索结果变少后,不让页位置停在空页上
  const clampedOffset = (offset: number) => Math.min(offset, (pages() - 1) * input.pageSize)

  // 拉取一页:不传参数时按当前的搜索词与页位置重新取数(删除、保存后与服务端对齐)
  const refresh = async (page: Partial<MemoryPage> = {}) => {
    const directory = input.directory()
    // 新请求立即作废所有在途请求
    const request = ++requestSeq
    if (!directory) {
      // 目录为空(项目未就绪):立即清空上一个项目的数据,不等待
      setStore({ directory: "", loadedDirectory: "", rows: [], total: 0, offset: 0, loading: false })
      return
    }
    const next = {
      q: page.q ?? store.query,
      // 目录切换后回到第一页(搜索词保留);同一目录内沿用当前页位置,或取调用方指定的位置
      offset: store.directory !== directory ? 0 : clampedOffset(page.offset ?? store.offset),
    }
    // 开始加载即清空旧数据:目录切换后不能继续展示上一个项目的记忆,
    // 新项目加载失败时页面也不得残留旧数据;只有加载成功才把 loadedDirectory 记为当前目录
    setStore({ directory, loadedDirectory: "", rows: [], loading: true, query: next.q, offset: next.offset })
    try {
      const data = await input.load(directory, next)
      // 凭证:请求序号与当前目录同时匹配才允许写入(目录切换后到达的旧响应丢弃)
      if (request !== requestSeq || directory !== input.directory()) return
      // 页位置越界(其他会话删除或清空了记忆):服务端返回空页。收敛到最后一个有数据的页重新取数;
      // 记忆全部清空时回到第一页。收敛后的位置一定在范围内,所以最多重新取数一次
      if (data.rows.length === 0 && next.offset >= data.total && next.offset > 0) {
        const last = (Math.max(1, Math.ceil(data.total / input.pageSize)) - 1) * input.pageSize
        if (last < next.offset) return refresh({ offset: last })
      }
      setStore({ rows: data.rows, total: data.total, loadedDirectory: directory, loading: false })
    } catch (err) {
      if (request !== requestSeq || directory !== input.directory()) return
      // 失败不是"空列表":保持无数据状态,上报错误,调用方可重试
      setStore({ loadedDirectory: "", loading: false })
      input.onError(message(err))
    }
  }

  // 搜索在服务端完成:以新的搜索词从第一页重新取数
  const search = (q: string) => refresh({ q, offset: 0 })

  // 翻页:页码从 0 开始,超出范围时收敛到首末页
  const goPage = (index: number) => refresh({ offset: Math.max(0, Math.min(index, pages() - 1)) * input.pageSize })

  const remove = async (row: MemoryRow) => {
    if (store.busy || store.loading || !store.directory) return false
    const request = requestSeq
    const directory = store.directory
    setStore("busy", true)
    setStore("rows", (rows) => rows.filter((candidate) => !sameRow(candidate, row)))
    setStore("total", (total) => total - 1)
    try {
      await input.remove(directory, row)
      // 有效性要在触发重新取数之前判断:refresh 会递增请求序号
      const current = request === requestSeq && directory === input.directory()
      if (current) {
        // 与服务端对齐:把下一页补位的一条取回来;末页删空时页位置收敛到上一页
        void refresh()
      }
      return current
    } catch (err) {
      if (request === requestSeq && directory === input.directory()) {
        setStore("rows", (rows) => [row, ...rows].sort(newestFirst))
        setStore("total", (total) => total + 1)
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
      await input.save(directory, form, current)
      if (request !== requestSeq || directory !== input.directory()) return false
      // 保存后的记忆按更新时间排在最前:回到第一页重新取数(沿用当前搜索词)
      void refresh({ offset: 0 })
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

  return { store, refresh, search, goPage, pages, remove, save, setSessionTitle, loadSessions, invalidateSessions }
}
