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
// 刷新:schedule.* 事件(任务生命周期 + run.finished 回填 session_id)。
// run 行的 session_id 在执行结束时才写入,执行中的会话查不到映射 —— 侧栏分类用
// worker 固定的 "Scheduled: " 标题前缀兜底(新会话立刻落对分区),bySession 仍只认
// history,闹钟入口在 run 结束后出现。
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
