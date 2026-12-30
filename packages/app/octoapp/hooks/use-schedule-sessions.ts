import { createEffect, createMemo, createRoot, createSignal, onCleanup } from "solid-js"
import { useGlobalSDK } from "@/context/global-sdk"
import type { ScheduleTask } from "@opencode-ai/sdk/v2/client"

type ScheduleSessionStore = {
  key: string
  refs: number
  tasks: () => Map<string, ScheduleTask>
  sessionTaskId: () => Map<string, string>
  dispose: () => void
}

const stores = new Map<string, ScheduleSessionStore>()
const EMPTY_TASKS = new Map<string, ScheduleTask>()
const EMPTY_SESSION_TASK_ID = new Map<string, string>()
const EMPTY_BY_SESSION = new Map<string, ScheduleTask>()

// 侧栏与会话头会同时挂载同目录的 hook。共享一个按连接+目录索引的 store，
// 避免同一轮刷新各发一次 schedule.list / schedule.history。
function acquireStore(globalSDK: ReturnType<typeof useGlobalSDK>, dir: string): ScheduleSessionStore {
  const key = `${globalSDK.logIdentity}\n${dir}`
  const existing = stores.get(key)
  if (existing) return existing

  const store = createRoot((dispose) => {
    const [tasks, setTasks] = createSignal<Map<string, ScheduleTask>>(EMPTY_TASKS)
    const [sessionTaskId, setSessionTaskId] = createSignal<Map<string, string>>(EMPTY_SESSION_TASK_ID)
    const client = globalSDK.createClient({ directory: dir })
    let cancelled = false
    let requestSeq = 0
    let refreshTimer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      const seq = ++requestSeq
      void Promise.all([client.schedule.list().catch(() => undefined), client.schedule.history().catch(() => undefined)]).then(
        ([tasksResult, historyResult]) => {
          // 晚返回的旧请求不能覆盖新数据；失败时保留最近一次有效快照。
          if (cancelled || seq !== requestSeq) return
          const nextTasks = tasksResult?.data?.tasks
          if (nextTasks) setTasks(new Map(nextTasks.map((task) => [task.id, task])))
          const nextHistory = historyResult?.data
          if (Array.isArray(nextHistory)) {
            setSessionTaskId(
              new Map(
                (nextHistory as Array<{ session_id?: string | null; task_id?: string | null }>).flatMap(
                  (run) => (run.session_id && run.task_id ? ([[run.session_id, run.task_id]] as const) : []),
                ),
              ),
            )
          }
        },
      )
    }
    const scheduleRefresh = () => {
      if (refreshTimer !== undefined) return
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined
        refresh()
      }, 50)
    }
    refresh()
    const off = globalSDK.event.on(dir, (event: { type?: string }) => {
      if (typeof event.type === "string" && event.type.startsWith("schedule.")) scheduleRefresh()
    })
    onCleanup(() => {
      cancelled = true
      if (refreshTimer !== undefined) clearTimeout(refreshTimer)
      off()
    })
    return { key, refs: 0, tasks, sessionTaskId, dispose }
  })
  stores.set(key, store)
  return store
}

// 定时任务执行会话索引:侧栏「定时任务」分区与会话头闹钟入口共用。
// 一次 schedule.history + schedule.list 拉取,派生两个查询:
//   bySession(sessionID)  → 该执行会话的(仍存活的)任务 —— 会话头部闹钟入口用
//   isScheduledSession(s) → 会话是否来自定时执行 —— 侧栏「定时任务」分区用
// 数据源:
//   - history 的 run.session_id → run.task_id:执行会话 ↔ 任务映射。run 行在任务
//     删除后仍保留(审计),所以映射一直在;bySession 只回仍存活的任务,任务删了
//     闹钟入口自然消失。
//   - tasks 的 task_id → 任务对象(含 status/next_run_at/schedule,编辑弹窗直接用)。
// 刷新:schedule.* 事件(任务生命周期 + run.session 会话创建即回填 + run.finished)。
// run 行的 session_id 在会话创建成功时写入并随 schedule.run.session 广播,执行中
// 的会话立刻查得到映射 —— 闹钟入口从执行一开始就出现(任务 paused 也照常显示,
// bySession 不看 status);侧栏 "Scheduled: " 标题前缀仅作新会话落分区的兜底。
export function useScheduleSessions(getDirectory: () => string | undefined) {
  const globalSDK = useGlobalSDK()
  const [store, setStore] = createSignal<ScheduleSessionStore>()

  createEffect(() => {
    const dir = getDirectory()
    if (!dir) {
      setStore(undefined)
      return
    }
    const shared = acquireStore(globalSDK, dir)
    shared.refs += 1
    setStore(shared)
    onCleanup(() => {
      shared.refs -= 1
      if (shared.refs > 0) return
      stores.delete(shared.key)
      shared.dispose()
    })
  })

  const bySession = createMemo(() => {
    const shared = store()
    if (!shared) return EMPTY_BY_SESSION
    const tasks = shared.tasks()
    const out = new Map<string, ScheduleTask>()
    for (const [sessionID, taskID] of shared.sessionTaskId()) {
      const task = tasks.get(taskID)
      if (task) out.set(sessionID, task)
    }
    return out
  })

  const isScheduledSession = (session: { id: string; title?: string }) =>
    bySession().has(session.id) || (session.title ?? "").startsWith("Scheduled:")

  return { bySession, isScheduledSession }
}
