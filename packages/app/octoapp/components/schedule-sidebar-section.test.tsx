import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import { createOpencodeClient, type Session, type ScheduleTask } from "@opencode-ai/sdk/v2/client"
import type { Event as SDKEvent } from "@opencode-ai/sdk/v2/client"

// 运行方式(与 studio DOM 测试同模式,按需单文件跑,勿混进整目录批跑):
//   bun test --conditions=browser --preload ./happydom.ts ./octoapp/components/schedule-sidebar-section.test.tsx
// 原因:本文件像 studio-session-sections 一样注册 vite-plugin-solid 的全局 onLoad
// 转换 + 操作共享 document。bun test 单进程共享模块缓存时,注册位置会改变后续
// 文件的加载路径——整目录 `bun test ./octoapp` 本就是非规范调用(repo 的规范入口
// 是 test:unit ./src 与 test:studio:ci 指定文件),且该批跑对既有文件同样脆弱
// (把 studio-session-sections 挪到 components/ 一样触发 board 229 失败)。
// 与 test:studio:ci 文件集同批运行已验证互不干扰(317/317)。
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "schedule-sidebar-section-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({
      contents: `export default ${JSON.stringify(args.path)}`,
      loader: "js",
    }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { AgentSidebar } = await import("@/components/agent-sidebar")
const { useScheduleSessions } = await import("@/hooks/use-schedule-sessions")
const sdkContext = await import("@/context/global-sdk")
const syncContext = await import("@/context/global-sync")
const languageContext = await import("@/context/language")
const layoutContext = await import("@/context/layout")
const platformContext = await import("@/context/platform")
const serverContext = await import("@/context/server")
const notificationContext = await import("@/context/notification")
const permissionContext = await import("@/context/permission")
const projectDir = await import("@/hooks/use-project-dir")
const dialogContext = await import("@opencode-ai/ui/context/dialog")
const router = await import("@solidjs/router")
const { tracker } = await import("@/utils/tracker")

function sidebarSession(id: string, extra: Partial<Session> = {}): Session {
  return {
    id,
    slug: id,
    projectID: "project",
    directory: "/test",
    title: id,
    version: "test",
    agent: "octo_insight",
    pinned: false,
    sort_order: 0,
    time: { created: 1, updated: 1 },
    ...extra,
  }
}

function task(id: string, extra: Partial<ScheduleTask> = {}): ScheduleTask {
  return {
    id,
    directory: "/test",
    name: `task ${id}`,
    prompt: "prompt",
    schedule_kind: "daily",
    schedule: { kind: "daily", time: "09:00" },
    session_target: "isolated",
    source: "user",
    status: "enabled",
    next_run_at: 1,
    timeout_ms: 1,
    time_created: 1,
    time_updated: 1,
    ...extra,
  }
}

// 覆盖 hook(AgentSidebar 真组件 + 真事件流 + mock transport):
//   1. history 映射的执行会话（含执行中 run，D-6 起 session_id 在创建时写入）→ 「定时任务」分区
//   2. 映射指向已删除任务的会话不分类(闹钟入口也不该出现)
//   3. 普通会话仍留在「最近」
async function scheduleSidebarHarness(sessions: Session[]) {
  const url = `http://schedule-${crypto.randomUUID()}.test`
  const events = createGlobalEmitter<{ [key: string]: SDKEvent }>()
  const calls: string[] = []
  const tasks = [task("sch_live")]
  const runs = [
    { id: "sru_1", task_id: "sch_live", name: "task sch_live", status: "success", started_at: 1, session_id: "ses_hist", agent: "octo_insight" },
    { id: "sru_running", task_id: "sch_live", name: "task sch_live", status: "running", started_at: 1, session_id: "ses_running", agent: "octo_insight" },
    { id: "sru_2", task_id: "sch_deleted", name: "task sch_deleted", status: "success", started_at: 1, session_id: "ses_orphan", agent: "octo_insight" },
  ]
  const transport = Object.assign(
    async (input: RequestInfo | URL) => {
      const request = new Request(input)
      const path = new URL(request.url).pathname
      if (path === "/schedule/history") {
        calls.push("history")
        return Response.json(runs)
      }
      if (path === "/schedule") {
        calls.push("list")
        return Response.json({ tasks })
      }
      throw new Error(`Unexpected request: ${request.method} ${request.url}`)
    },
    { preconnect: globalThis.fetch.preconnect },
  )
  const sdk = {
    url,
    client: createOpencodeClient({ baseUrl: url, fetch: transport, throwOnError: true }),
    event: { ...events, start: async () => {} },
    createClient: (options: Parameters<ReturnType<typeof sdkContext.useGlobalSDK>["createClient"]>[0]) =>
      createOpencodeClient({ baseUrl: url, fetch: transport, throwOnError: true, ...options }),
  }
  const spies = [
    spyOn(sdkContext, "useGlobalSDK").mockReturnValue(sdk),
    spyOn(syncContext, "useGlobalSync").mockReturnValue({ child: () => [createStoreCompat(), () => {}] } as unknown as ReturnType<
      typeof syncContext.useGlobalSync
    >),
    spyOn(languageContext, "useLanguage").mockReturnValue({ t: (key: string) => key === "sidebar.schedule" ? "定时任务" : key } as unknown as ReturnType<
      typeof languageContext.useLanguage
    >),
    spyOn(layoutContext, "useLayout").mockReturnValue({} as ReturnType<typeof layoutContext.useLayout>),
    spyOn(platformContext, "usePlatform").mockReturnValue({ platform: "web" } as ReturnType<
      typeof platformContext.usePlatform
    >),
    spyOn(serverContext, "useServer").mockReturnValue({ isLocal: () => false } as ReturnType<
      typeof serverContext.useServer
    >),
    // SessionContextMenu → usePortableSessionActions → useProjectDir → useParams:
    // 无 Router 上下文会抛错,与 studio harness 同样 mock 掉
    spyOn(projectDir, "useProjectDir").mockReturnValue(() => ""),
    // 最近列表行的 SessionStatusIndicator 读权限上下文,mock 掉 autoResponds
    spyOn(permissionContext, "usePermission").mockReturnValue({
      autoResponds: () => false,
    } as unknown as ReturnType<typeof permissionContext.usePermission>),
    spyOn(notificationContext, "useNotification").mockReturnValue({
      session: { markViewed: () => {}, unseenCount: () => 0, unseenHasError: () => false },
    } as unknown as ReturnType<typeof notificationContext.useNotification>),
    spyOn(dialogContext, "useDialog").mockReturnValue({ active: undefined, show: () => {}, close: () => {} }),
    spyOn(router, "useNavigate").mockReturnValue(() => {}),
    spyOn(router, "useLocation").mockReturnValue({ pathname: "/test" } as ReturnType<typeof router.useLocation>),
    spyOn(tracker, "interaction").mockImplementation(() => {}),
  ]
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () => {
      // 真实 hook:目录固定 /test(等价于 insight/make 侧栏传入的 projectDir)
      const { isScheduledSession } = useScheduleSessions(() => "/test")
      return createComponent(AgentSidebar, {
        directory: "/test",
        agentFilter: "octo_insight",
        sectionTitle: "最近",
        activeSessionId: () => undefined,
        buildSessionRoute: (session: Session) => `/insight/${session.id}`,
        buildNewRoute: () => "/insight",
        buildDeleteFallback: () => "/insight",
        showProjectInfo: false,
        showBottomNav: false,
        inlineBeforeSection: true,
        isScheduledSession,
        fetchSessions: async () => sessions,
      })
    },
    container,
  )
  await Bun.sleep(50)
  return {
    container,
    calls,
    events,
    tasks,
    dispose: () => {
      unmount()
      container.remove()
      spies.forEach((spy) => spy.mockRestore())
    },
  }
}

// useGlobalSync child store 形状:SessionStatusIndicator 读 session(树形查找用)
// 与 permission(request 映射,空对象即可)。
function createStoreCompat() {
  return { session: [], permission: {}, session_status: {} }
}

test("定时执行会话落「定时任务」分区,普通会话留在「最近」", async () => {
  const value = await scheduleSidebarHarness([
    sidebarSession("ses_regular"),
    // history 映射到存活任务 → 分类
    sidebarSession("ses_hist", { title: "Scheduled: task sch_live" }),
    // 执行中：D-6 起 worker 在会话创建时写入 run.session_id，history 已有映射
    sidebarSession("ses_running", { title: "Scheduled: task sch_live" }),
    // history 映射到已删除任务(sch_deleted 不在 tasks 里)→ 不分类,留在「最近」
    sidebarSession("ses_orphan", { title: "Scheduled: task sch_deleted" }),
    // 普通标题却被 history 覆盖?不存在——这里反向验证:无前缀且映射失效 → 最近
    sidebarSession("ses_plain"),
  ])
  try {
    expect(value.container.textContent).toContain("定时任务")
    const rows = [...value.container.querySelectorAll("[data-session-id]")].map((el) =>
      el.getAttribute("data-session-id"),
    )
    // 分区顺序：「定时任务」(hist/running)在顶部；「最近」(regular/orphan/plain)在后。
    // D-6 去掉标题前缀兜底：任务已删除的 orphan 不再被归入定时任务分区。
    expect(rows).toEqual(["ses_hist", "ses_running", "ses_regular", "ses_orphan", "ses_plain"])
    // hook 的两类数据源都被拉取
    expect(value.calls).toContain("history")
    expect(value.calls).toContain("list")
  } finally {
    value.dispose()
  }
})

test("schedule.* 事件触发索引刷新(任务删除后闹钟映射消失)", async () => {
  const value = await scheduleSidebarHarness([sidebarSession("ses_hist", { title: "Scheduled: task sch_live" })])
  try {
    const before = value.calls.length
    value.events.emit("/test", {
      id: crypto.randomUUID(),
      type: "schedule.updated",
      properties: { taskID: "sch_live", info: value.tasks[0] },
    })
    // M10-D-6:hook 对 schedule.* 事件做了 200ms 去抖,断言前需等过去抖窗口。
    await Bun.sleep(400)
    expect(value.calls.length).toBeGreaterThan(before)
  } finally {
    value.dispose()
  }
})
