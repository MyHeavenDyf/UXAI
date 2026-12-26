import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { useGlobalSDK } from "@/context/global-sdk"
import type { ScheduleTask } from "@opencode-ai/sdk/v2/client"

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
  const [tasks, setTasks] = createSignal<Map<string, ScheduleTask>>(new Map())
  const [sessionTaskId, setSessionTaskId] = createSignal<Map<string, string>>(new Map())

  createEffect(() => {
    const dir = getDirectory()
    if (!dir) return
    const client = globalSDK.createClient({ directory: dir })
    let cancelled = false
    const refresh = () => {
      void Promise.all([client.schedule.list().catch(() => undefined), client.schedule.history().catch(() => undefined)]).then(
        ([tasksResult, historyResult]) => {
          if (cancelled || getDirectory() !== dir) return
          setTasks(new Map((tasksResult?.data?.tasks ?? []).map((task) => [task.id, task])))
          setSessionTaskId(
            new Map(
              ((historyResult?.data ?? []) as Array<{ session_id?: string | null; task_id?: string | null }>).flatMap(
                (run) => (run.session_id && run.task_id ? ([[run.session_id, run.task_id]] as const) : []),
              ),
            ),
          )
        },
      )
    }
    refresh()
    const off = globalSDK.event.on(dir, (event: { type?: string }) => {
      if (typeof event.type === "string" && event.type.startsWith("schedule.")) refresh()
    })
    onCleanup(() => {
      cancelled = true
      off()
    })
  })

  const bySession = createMemo(() => {
    const out = new Map<string, ScheduleTask>()
    for (const [sessionID, taskID] of sessionTaskId()) {
      const task = tasks().get(taskID)
      if (task) out.set(sessionID, task)
    }
    return out
  })

  const isScheduledSession = (session: { id: string; title?: string }) =>
    bySession().has(session.id) || (session.title ?? "").startsWith("Scheduled:")

  return { bySession, isScheduledSession }
}
