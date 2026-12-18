import { createEffect, createMemo, createRoot, createSignal, onCleanup, type Accessor } from "solid-js"
import { useGlobalSDK } from "@/context/global-sdk"
import type { ScheduleTask } from "@opencode-ai/sdk/v2/client"

// 定时任务执行会话索引:侧栏「定时任务」分区与会话头闹钟入口共用。
// 一次 schedule.history + schedule.list 拉取(按 directory 全局单例,4 个消费方
// 共享同一份索引与同一个事件订阅),派生两个查询:
//   bySession(sessionID)  → 该执行会话的(仍存活的)任务 —— 会话头部闹钟入口用
//   isScheduledSession(s) → 会话是否来自定时执行 —— 侧栏「定时任务」分区用
// 数据源:
//   - history 的 run.session_id → run.task_id:执行会话 ↔ 任务映射。run 行在任务
//     删除后仍保留(审计),所以映射一直在;bySession 只回仍存活的任务,任务删了
//     闹钟入口自然消失。
//   - tasks 的 task_id → 任务对象(含 status/next_run_at/schedule,编辑弹窗直接用)。
// 刷新:schedule.* 事件(任务生命周期 + run.finished 回填 session_id),去抖合并 +
// 单飞(刷新进行中只记脏,结束后补一次),失败进错误态而不是静默清空。
// run 行的 session_id 在执行结束时才写入,执行中的会话查不到映射 —— 侧栏分类用
// worker 固定的 "Scheduled: " 标题前缀兜底(新会话立刻落对分区),bySession 仍只认
// history,闹钟入口在 run 结束后出现。

/** 连续 schedule.* 事件(run.started / run.finished / updated 常成对到达)合并为一次刷新。 */
const REFRESH_DEBOUNCE_MS = 200

type ScheduleIndex = {
  tasks: Accessor<Map<string, ScheduleTask>>
  sessionTaskId: Accessor<Map<string, string>>
  error: Accessor<Error | undefined>
  loading: Accessor<boolean>
  refresh: () => void
}

type DirectoryEntry = ScheduleIndex & {
  dir: string
  sdk: unknown
  refcount: number
  disposed: boolean
  dispose: () => void
}

/** 每个 directory 一份索引;消费方全部卸载后释放(事件订阅、定时器一并清掉)。 */
const entries = new Map<string, DirectoryEntry>()

function toError(cause: unknown): Error {
  if (cause instanceof Error) return cause
  if (typeof cause === "string") return new Error(cause)
  return new Error(JSON.stringify(cause))
}

function createEntry(globalSDK: ReturnType<typeof useGlobalSDK>, dir: string): DirectoryEntry {
  let disposeRoot: () => void = () => {}
  const index = createRoot((dispose) => {
    disposeRoot = dispose
    const client = globalSDK.createClient({ directory: dir })
    const [tasks, setTasks] = createSignal(new Map<string, ScheduleTask>())
    const [sessionTaskId, setSessionTaskId] = createSignal(new Map<string, string>())
    const [error, setError] = createSignal<Error | undefined>(undefined)
    const [loading, setLoading] = createSignal(false)
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let inflight: Promise<void> | undefined
    let dirty = false

    const load = () => {
      // 单飞:刷新进行中再来事件只记脏,结束后补一次,避免并发全量重拉叠加。
      if (inflight) {
        dirty = true
        return inflight
      }
      setLoading(true)
      const run = (async () => {
        try {
          const [tasksResult, historyResult] = await Promise.all([client.schedule.list(), client.schedule.history()])
          if (disposed) return
          // SDK 不抛错时失败以 result.error 返回;两种形态都要进错误态。
          const failure = tasksResult?.error ?? historyResult?.error
          if (failure || !tasksResult?.data || !historyResult?.data)
            throw toError(failure ?? "schedule 索引拉取失败")
          setTasks(new Map((tasksResult.data.tasks ?? []).map((task) => [task.id, task])))
          setSessionTaskId(
            new Map(
              ((historyResult.data ?? []) as Array<{ session_id?: string | null; task_id?: string | null }>).flatMap(
                (run) => (run.session_id && run.task_id ? ([[run.session_id, run.task_id]] as const) : []),
              ),
            ),
          )
          setError(undefined)
        } catch (cause) {
          // 保留上一份索引(不清空),只把失败暴露出去。
          if (!disposed) setError(toError(cause))
        } finally {
          if (!disposed) setLoading(false)
          inflight = undefined
          if (dirty && !disposed) {
            dirty = false
            void load()
          }
        }
      })()
      inflight = run
      return run
    }

    const schedule = () => {
      if (timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        void load()
      }, REFRESH_DEBOUNCE_MS)
    }

    const off = globalSDK.event.on(dir, (event: { type?: string }) => {
      if (typeof event.type === "string" && event.type.startsWith("schedule.")) schedule()
    })
    onCleanup(() => {
      disposed = true
      if (timer !== undefined) clearTimeout(timer)
      off()
    })
    void load()
    return { tasks, sessionTaskId, error, loading, refresh: () => void load() }
  })
  const entry: DirectoryEntry = {
    ...index,
    dir,
    sdk: globalSDK,
    refcount: 0,
    disposed: false,
    dispose: () => {
      if (entry.disposed) return
      entry.disposed = true
      disposeRoot()
    },
  }
  return entry
}

function acquire(globalSDK: ReturnType<typeof useGlobalSDK>, dir: string): DirectoryEntry {
  const existing = entries.get(dir)
  // sdk 实例换了(测试 / 热更新)就重建,不让旧 client 的响应继续写新索引。
  if (existing && existing.sdk === globalSDK) {
    existing.refcount += 1
    return existing
  }
  existing?.dispose()
  entries.delete(dir)
  const entry = createEntry(globalSDK, dir)
  entry.refcount = 1
  entries.set(dir, entry)
  return entry
}

function release(entry: DirectoryEntry) {
  entry.refcount -= 1
  if (entry.refcount > 0) return
  if (entries.get(entry.dir) === entry) entries.delete(entry.dir)
  entry.dispose()
}

export function useScheduleSessions(getDirectory: () => string | undefined) {
  const globalSDK = useGlobalSDK()
  const [entry, setEntry] = createSignal<DirectoryEntry | undefined>(undefined)

  createEffect(() => {
    const dir = getDirectory()
    if (!dir) {
      setEntry(undefined)
      return
    }
    const next = acquire(globalSDK, dir)
    setEntry(next)
    onCleanup(() => release(next))
  })

  const bySession = createMemo(() => {
    const current = entry()
    const out = new Map<string, ScheduleTask>()
    if (!current) return out
    const tasks = current.tasks()
    for (const [sessionID, taskID] of current.sessionTaskId()) {
      const task = tasks.get(taskID)
      if (task) out.set(sessionID, task)
    }
    return out
  })

  const isScheduledSession = (session: { id: string; title?: string }) =>
    bySession().has(session.id) || isScheduledTitle(session.title)

  return {
    bySession,
    isScheduledSession,
    error: createMemo(() => entry()?.error()),
    loading: createMemo(() => entry()?.loading() ?? false),
    refresh: () => entry()?.refresh(),
  }
}

// 兜底(未决):worker 只在 run 结束时把 session_id 写回 schedule_run,执行中的会话在
// history 里查不到映射。真正去掉前缀需后端在会话创建后立刻回填 session_id 并发事件
// (packages/opencode/src/schedule/worker.ts),不在本条可改范围 —— 见 M10-D-6 报告。
function isScheduledTitle(title: string | undefined) {
  return (title ?? "").startsWith("Scheduled:")
}
