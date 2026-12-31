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
// pages 提供时走分页 fetchSessionPage(服务端分页路径),否则整页 fetchSessions。
async function scheduleSidebarHarness(
  sessions: Session[],
  pages?: Session[][],
  options?: {
    scheduleHooks?: number
    url?: string
    scheduleResponse?: (path: "history" | "list") => Response | Promise<Response> | undefined
    extraRuns?: Array<{
      id: string
      task_id: string
      name: string
      status: string
      started_at: number
      session_id: string
      agent: string
    }>
  },
) {
  const url = options?.url ?? `http://schedule-${crypto.randomUUID()}.test`
  const events = createGlobalEmitter<{ [key: string]: SDKEvent }>()
  const calls: string[] = []
  const tasks = [task("sch_live")]
  const runs = [
    { id: "sru_1", task_id: "sch_live", name: "task sch_live", status: "success", started_at: 1, session_id: "ses_hist", agent: "octo_insight" },
    { id: "sru_running", task_id: "sch_live", name: "task sch_live", status: "running", started_at: 1, session_id: "ses_running", agent: "octo_insight" },
    { id: "sru_2", task_id: "sch_deleted", name: "task sch_deleted", status: "success", started_at: 1, session_id: "ses_orphan", agent: "octo_insight" },
    ...(options?.extraRuns ?? []),
  ]
  const transport = Object.assign(
    async (input: RequestInfo | URL) => {
      const request = new Request(input)
      const path = new URL(request.url).pathname
      if (path === "/schedule/history") {
        calls.push("history")
        return options?.scheduleResponse?.("history") ?? Response.json(runs)
      }
      if (path === "/schedule") {
        calls.push("list")
        return options?.scheduleResponse?.("list") ?? Response.json({ tasks })
      }
      throw new Error(`Unexpected request: ${request.method} ${request.url}`)
    },
    { preconnect: globalThis.fetch.preconnect },
  )
  const sdk = {
    url,
    connected: true,
    logIdentity: `${url}#anon`,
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
      const hooks = Array.from({ length: options?.scheduleHooks ?? 1 }, () => useScheduleSessions(() => "/test"))
      const { isScheduledSession } = hooks[0]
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
        ...(pages
          ? {
              // 服务端分页:cursor=页号,首页无 cursor;末页不再返回 nextCursor
              fetchSessionPage: async (_dir: string, cursor?: string) => {
                const page = cursor === undefined ? 0 : Number(cursor)
                return { sessions: pages[page] ?? [], nextCursor: page + 1 < pages.length ? String(page + 1) : undefined }
              },
            }
          : { fetchSessions: async () => sessions }),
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

test("多个组件共享同目录的定时任务索引时只请求一次 schedule.list/history", async () => {
  const value = await scheduleSidebarHarness([sidebarSession("ses_regular")], undefined, { scheduleHooks: 2 })
  try {
    await Bun.sleep(50)
    expect(value.calls.filter((call) => call === "list").length).toBe(1)
    expect(value.calls.filter((call) => call === "history").length).toBe(1)
  } finally {
    value.dispose()
  }
})

test("共享 Store 在最后一个消费者卸载后释放", async () => {
  const url = `http://schedule-release-${crypto.randomUUID()}.test`
  const first = await scheduleSidebarHarness([sidebarSession("ses_regular")], undefined, { url })
  expect(first.calls).toContain("list")
  expect(first.calls).toContain("history")
  first.dispose()

  const second = await scheduleSidebarHarness([sidebarSession("ses_regular")], undefined, { url })
  try {
    expect(second.calls.filter((call) => call === "list").length).toBe(1)
    expect(second.calls.filter((call) => call === "history").length).toBe(1)
  } finally {
    second.dispose()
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

test("连续 schedule.* 事件合并为一次刷新", async () => {
  const value = await scheduleSidebarHarness([sidebarSession("ses_hist")])
  try {
    const before = value.calls.length
    const types = ["schedule.updated", "schedule.updated", "schedule.created", "schedule.deleted"] as const
    for (const type of types) {
      value.events.emit("/test", {
        id: crypto.randomUUID(),
        type,
        properties: { taskID: "sch_live", info: value.tasks[0] },
      })
    }
    // M10-D-6:hook 对 schedule.* 事件做了 200ms 去抖,断言前需等过去抖窗口。
    await Bun.sleep(400)
    expect(value.calls.length - before).toBe(2)
  } finally {
    value.dispose()
  }
})

test("刷新失败时保留最近一次有效的定时任务索引", async () => {
  let fail = false
  const value = await scheduleSidebarHarness(
    [
      sidebarSession("ses_hist", { title: "普通历史会话" }),
      sidebarSession("ses_plain", { title: "普通会话" }),
    ],
    undefined,
    {
      scheduleResponse: () => {
        if (fail) return Promise.reject(new Error("schedule refresh failed"))
        return undefined
      },
    },
  )
  try {
    const rows = () =>
      [...value.container.querySelectorAll("[data-session-id]")].map((el) => el.getAttribute("data-session-id"))
    expect(rows()).toEqual(["ses_hist", "ses_plain"])
    fail = true
    value.events.emit("/test", {
      id: crypto.randomUUID(),
      type: "schedule.updated",
      properties: { taskID: "sch_live", info: value.tasks[0] },
    })
    // M10-D-6:去抖窗口 200ms,等待其结束以覆盖刷新失败的路径。
    await Bun.sleep(400)
    expect(rows()).toEqual(["ses_hist", "ses_plain"])
  } finally {
    value.dispose()
  }
})

test("旧请求晚返回时不会覆盖新的定时任务索引", async () => {
  let historyRequests = 0
  let releaseFirst: (() => void) | undefined
  const firstHistory = new Promise<Response>((resolve) => {
    releaseFirst = () =>
      resolve(
        Response.json([
          {
            id: "sru_old",
            task_id: "sch_live",
            name: "task sch_live",
            status: "success",
            started_at: 1,
            session_id: "ses_old",
            agent: "octo_insight",
          },
        ]),
      )
  })
  const value = await scheduleSidebarHarness(
    [
      sidebarSession("ses_old", { title: "旧映射会话" }),
      sidebarSession("ses_new", { title: "新映射会话" }),
    ],
    undefined,
    {
      scheduleResponse: (path) => {
        if (path === "list") return Response.json({ tasks: [task("sch_live")] })
        historyRequests += 1
        if (historyRequests === 1) return firstHistory
        return Response.json([
          {
            id: "sru_new",
            task_id: "sch_live",
            name: "task sch_live",
            status: "success",
            started_at: 1,
            session_id: "ses_new",
            agent: "octo_insight",
          },
        ])
      },
    },
  )
  try {
    value.events.emit("/test", {
      id: crypto.randomUUID(),
      type: "schedule.updated",
      properties: { taskID: "sch_live", info: value.tasks[0] },
    })
    // M10-D-6:去抖窗口 200ms,等待其结束以覆盖旧请求在飞的路径。
    await Bun.sleep(400)
    releaseFirst?.()
    await Bun.sleep(100)
    const rows = [...value.container.querySelectorAll("[data-session-id]")].map((el) =>
      el.getAttribute("data-session-id"),
    )
    expect(rows).toEqual(["ses_new", "ses_old"])
  } finally {
    value.dispose()
  }
})

// 回归:定时执行会话占满分页槽位时,load-more 必须在单次调用内连续翻页直到
// 「最近」有增量。服务端分页不区分执行会话(同 agent 同根会话),高频任务的
// 执行会话把原对话挤到后续页;若一页"有新会话(全是执行会话)"就 break,
// 「最近」永远长不回来,auto-fill 又因滚动容器已被执行会话填满可滚动而不触发
// —— 用户看到的就是"原对话从侧栏消失不渲染"(make 页实测)。
test("分页槽位被定时执行会话占满:一次 load-more 连续翻页,原对话出现在列表", async () => {
  const scheduledPage = (n: number) =>
    Array.from({ length: 30 }, (_, i) =>
      sidebarSession(`ses_exec_${n}_${i}`, { title: `Scheduled: task sch_live #${n}-${i}` }),
    )
  // 3 页:两整页执行会话 + 第 3 页才是原对话
  const pages = [
    scheduledPage(0),
    scheduledPage(1),
    [sidebarSession("ses_orig", { title: "帮我建个日报任务" })],
  ]
  const extraRuns = pages.flat().flatMap((session, index) =>
    session.id === "ses_orig"
      ? []
      : [
          {
            id: `sru_extra_${index}`,
            task_id: "sch_live",
            name: "task sch_live",
            status: "success",
            started_at: 1,
            session_id: session.id,
            agent: "octo_insight",
          },
        ],
  )
  const value = await scheduleSidebarHarness([], pages, { extraRuns })
  try {
    const rows = () => [...value.container.querySelectorAll("[data-session-id]")].map((el) => el.getAttribute("data-session-id"))
    // 首屏只有第 1 页:全是执行会话(落「定时任务」分区),原对话尚未加载
    expect(rows()).not.toContain("ses_orig")

    // 滚动触发一次 load-more(happydom 无布局,scrollHeight-clientHeight=0<100 恒触发)
    const scroller = value.container.querySelector('[data-slot="list-scroll"]') as HTMLDivElement
    scroller.dispatchEvent(new Event("scroll"))
    await Bun.sleep(150)

    // 一次调用扫完第 2 页(全是执行会话)并加载第 3 页:原对话出现
    expect(rows()).toContain("ses_orig")
  } finally {
    value.dispose()
  }
})
