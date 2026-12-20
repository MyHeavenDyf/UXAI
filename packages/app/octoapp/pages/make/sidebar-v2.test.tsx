import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import type {
  GlobalSidebarActivityResponse,
  GlobalSidebarBootstrapResponse,
  GlobalSidebarGroupsSessionsResponse,
  GlobalSidebarProjectsSummaryResponse,
  SidebarGroup,
  SidebarProject,
  SidebarSession,
} from "@opencode-ai/sdk/v2/client"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "make-sidebar-v2-dom",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({
      contents: `export default ${JSON.stringify(args.path)}`,
      loader: "js",
    }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid compilation failed")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { MakeSidebarV2 } = await import("./sidebar-v2")
const router = await import("@solidjs/router")
const sidebarContext = await import("@/context/global-sidebar")
const layoutContext = await import("@/context/layout")
const dialogContext = await import("@opencode-ai/ui/context/dialog")
const sdkContext = await import("@/context/global-sdk")
const languageContext = await import("@/context/language")
const { PermissionDialog } = await import("@/components/permission-dialog")
const serverContext = await import("@/context/server")
const platformContext = await import("@/context/platform")

const project = (id: string, path: string, kind: "default" | "linked" = "linked"): SidebarProject => ({
  id,
  kind,
  baseProjectId: id,
  displayName: id,
  path,
  pathKey: path,
  pinned: false,
  position: 0,
  hiddenAt: undefined,
  timeCreated: 1,
  timeUpdated: 1,
})

const group: SidebarGroup = {
  id: "g1",
  projectId: "p1",
  scope: "make",
  name: "Group One",
  position: 0,
  sessionCount: 1,
  draftCount: 0,
  timeCreated: 1,
  timeUpdated: 1,
}

const session = (id: string): SidebarSession => ({
  id,
  projectId: "p1",
  scope: "make",
  section: "recent",
  title: id,
  directory: "/tmp/a",
  pinned: false,
  sortOrder: 0,
  scheduled: false,
  archived: false,
  timeCreated: 1,
  timeUpdated: 1,
})

const bootstrap: GlobalSidebarBootstrapResponse = {
  enabledScopes: ["make"],
  defaultProject: project("default", "/home", "default"),
  projects: [project("p1", "/tmp/a")],
  conflicts: { count: 0 },
  migration: { state: "done" },
  version: "1",
}

const summary: GlobalSidebarProjectsSummaryResponse = {
  project: project("p1", "/tmp/a"),
  groups: { items: [group], nextCursor: undefined, total: 1 },
  groupCount: 1,
  draftCount: 0,
  pinned: { items: [], nextCursor: undefined, total: 0 },
  scheduled: { items: [], nextCursor: undefined, total: 0 },
  recent: { items: [session("s1")], nextCursor: undefined, total: 1 },
  activity: { running: 0, pending: 0 },
}

const groupSessions: GlobalSidebarGroupsSessionsResponse = {
  group,
  items: [session("gs1")],
  nextCursor: undefined,
  total: 1,
}

test("read-only V2 sidebar expands projects and groups without opening a directory-scoped client", async () => {
  const [summaryData, setSummaryData] = createSignal<GlobalSidebarProjectsSummaryResponse>()
  const [groupData, setGroupData] = createSignal<GlobalSidebarGroupsSessionsResponse>()
  const [bootstrapData, setBootstrapData] = createSignal(bootstrap)
  const [activityData, setActivityData] = createSignal<{
    items: GlobalSidebarActivityResponse["items"]
    projects: { projectId: string; running: number; pending: number }[]
  }>({ items: [], projects: [] })
  const [expandedProjects, setExpandedProjects] = createSignal<Set<string>>(new Set())
  const [expandedGroups, setExpandedGroups] = createSignal<Set<string>>(new Set())
  const navigateCalls: string[] = []
  const navigate = (to: string) => {
    navigateCalls.push(to)
  }
  let loadSummaryCalls = 0
  let loadGroupCalls = 0
  let touchCalls = 0
  const moveCalls: unknown[] = []
  const renameCalls: unknown[] = []
  const dissolveCalls: unknown[] = []
  const searchCalls: Array<{ type: string; includeArchived?: boolean }> = []
  const store = {
    bootstrap: () => bootstrapData(),
    ready: () => true,
    error: () => undefined,
    enabled: (scope: string) => scope === "make",
    projectByPath: () => undefined,
    activity: () => activityData(),
    expandedProject: (id: string) => expandedProjects().has(id),
    setProjectExpanded: (id: string, open: boolean) => {
      setExpandedProjects((current) => {
        const next = new Set(current)
        if (open) next.add(id)
        else next.delete(id)
        return next
      })
    },
    collapseAllProjects: () => setExpandedProjects(new Set<string>()),
    expandedGroup: (id: string) => expandedGroups().has(id),
    setGroupExpanded: (id: string, open: boolean) => {
      setExpandedGroups((current) => {
        const next = new Set(current)
        if (open) next.add(id)
        else next.delete(id)
        return next
      })
    },
    recentProjects: () => [],
    markProjectRecent: () => {},
    summary: () => (summaryData() ? { data: summaryData(), loading: false } : undefined),
    loadSummary: async () => {
      loadSummaryCalls += 1
      setSummaryData(summary)
    },
    loadMoreGroups: async () => {},
    loadMoreSessions: async () => {},
    groupSessions: () => (groupData() ? { data: groupData(), loading: false } : undefined),
    loadGroupSessions: async () => {
      loadGroupCalls += 1
      setGroupData(groupSessions)
    },
    loadMoreGroupSessions: async () => {},
    locateSession: async () => undefined,
    search: async (input: { type: string; includeArchived?: boolean }) => {
      searchCalls.push(input)
      const items =
        input.type === "project"
          ? [{ type: "project", id: "p1", title: "Project One", projectId: "p1", projectName: "Project One", path: "/tmp/a" }]
          : input.type === "group"
            ? [
                {
                  type: "group",
                  id: "g1",
                  title: "Old Group",
                  projectId: "p1",
                  projectName: "Project One",
                  groupId: "g1",
                  scope: "make",
                  path: "/tmp/a",
                },
              ]
            : [
                {
                  type: "session",
                  id: "ses_search",
                  title: "Old Search Session",
                  projectId: "p1",
                  projectName: "Project One",
                  groupId: "g1",
                  scope: "make",
                  path: "/tmp/a",
                },
              ]
      return { items, nextCursor: undefined }
    },
    moveSessionToGroup: async (projectId: string, scope: string, sessionId: string, groupId: string | null) => {
      moveCalls.push({ projectId, scope, sessionId, groupId })
    },
    renameGroup: async (projectId: string, groupId: string, scope: string, name: string) => {
      renameCalls.push({ projectId, groupId, scope, name })
    },
    dissolveGroup: async (projectId: string, groupId: string, scope: string) => {
      dissolveCalls.push({ projectId, groupId, scope })
    },
    listDrafts: async (args?: { projectId?: string }) =>
      args?.projectId
        ? { items: [], nextCursor: undefined, total: 0 }
        : {
            items: [
              {
                id: "d1",
                scope: "make",
                previewText: "global draft",
                contentVersion: 1,
                revision: 1,
                nonEmpty: true,
                timeCreated: 1,
                timeUpdated: 1,
                attachmentCount: 0,
              },
            ],
            nextCursor: undefined,
            total: 1,
          },
    draftVersion: () => 0,
    importDraft: async () => undefined,
    invalidate: () => {},
    handleEvent: () => {},
    refreshBootstrap: async () => {},
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(
    store as unknown as ReturnType<typeof sidebarContext.useGlobalSidebar>,
  )
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: { setNewConversation: () => {} },
  } as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue(navigate as never)
  const locationSpy = spyOn(router, "useLocation").mockReturnValue({ pathname: "/make" } as never)
  const dialogSpy = spyOn(dialogContext, "useDialog").mockReturnValue({
    active: undefined,
    show: () => {},
    close: () => {},
  } as never)
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
    createClient: () => {
      throw new Error("read-only sidebar must not create a directory-scoped client")
    },
    event: { on: () => () => {} },
  } as never)
  const serverSpy = spyOn(serverContext, "useServer").mockReturnValue({
    projects: { last: () => "", touch: () => {
      touchCalls += 1
    } },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({
    openDirectoryPickerDialog: async () => null,
  } as never)
  const promptSpy = spyOn(window, "prompt").mockReturnValue("Renamed")
  const confirmSpy = spyOn(window, "confirm").mockReturnValue(true)

  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(MakeSidebarV2, {}), container)
  try {
    await Bun.sleep(0)
    expect(container.textContent).toContain("p1")
    const globalDraft = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("global draft"),
    )
    globalDraft!.click()
    expect(navigateCalls.at(-1)).toBe("/make?draft=d1")
    container.querySelector<HTMLButtonElement>('[data-sidebar-project="p1"] button')!.click()
    await Bun.sleep(0)
    expect(loadSummaryCalls).toBe(1)
    expect(container.textContent).toContain("Group One")
    expect(container.textContent).toContain("s1")
    expect(touchCalls).toBe(0)

    container.querySelector<HTMLButtonElement>('[data-sidebar-project="p1"] [aria-label="在该项目新建会话"]')!.click()
    expect(navigateCalls.at(-1)).toBe("/make?projectId=p1")

    const groupButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("Group One"),
    )
    groupButton!.click()
    await Bun.sleep(0)
    expect(loadGroupCalls).toBeGreaterThanOrEqual(1)
    expect(container.textContent).toContain("gs1")

    const collapseAll = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "全部收起",
    )
    collapseAll!.click()
    await Bun.sleep(0)
    expect(container.querySelector('[data-session-id="s1"]')).toBeNull()
    container.querySelector<HTMLButtonElement>('[data-sidebar-project="p1"] button')!.click()
    await Bun.sleep(0)
    expect(container.textContent).toContain("gs1")
    expect(touchCalls).toBe(0)

    container.querySelector<HTMLButtonElement>('[data-session-id="s1"] [aria-label="会话操作"]')!.click()
    const moveToGroup = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("移到 Group One"),
    )
    moveToGroup!.click()
    expect(moveCalls[0]).toMatchObject({ projectId: "p1", scope: "make", sessionId: "s1", groupId: "g1" })
    container.querySelector<HTMLButtonElement>('[aria-label="在分组新建会话"]')!.click()
    expect(navigateCalls.at(-1)).toBe("/make?projectId=p1&groupId=g1")
    container.querySelector<HTMLButtonElement>('[data-group-id="g1"] [aria-label="分组操作"]')!.click()
    const renameAction = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "重命名分组",
    )
    renameAction!.click()
    await Bun.sleep(0)
    expect(renameCalls[0]).toMatchObject({ projectId: "p1", groupId: "g1", scope: "make", name: "Renamed" })
    container.querySelector<HTMLButtonElement>('[data-group-id="g1"] [aria-label="分组操作"]')!.click()
    const dissolveAction = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "解散分组",
    )
    dissolveAction!.click()
    await Bun.sleep(0)
    expect(dissolveCalls[0]).toMatchObject({ projectId: "p1", groupId: "g1", scope: "make" })

    expect(touchCalls).toBe(0)
    const sessionButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "s1",
    )
    sessionButton!.click()
    expect(touchCalls).toBe(1)
    expect(navigateCalls.at(-1)).toBe("/make/s1")

    const collapseAllFinal = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "全部收起",
    )
    collapseAllFinal!.click()
    await Bun.sleep(0)
    expect(container.querySelector('[data-session-id="s1"]')).toBeNull()
    expect(navigateCalls.at(-1)).toBe("/make/s1")

    const searchInput = container.querySelector<HTMLInputElement>('input[placeholder="搜索项目、分组、会话"]')!
    searchInput.value = "Old"
    searchInput.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(220)
    expect(searchCalls.filter((call) => call.includeArchived === false)).toHaveLength(3)
    expect(container.textContent).toContain("Project One")

    const searchProject = container.querySelector<HTMLButtonElement>('[data-search-project="p1"] button')!
    searchProject.click()
    await Bun.sleep(0)
    expect(container.textContent).toContain("Old Group")
    expect(container.textContent).toContain("Old Search Session")
    expect(store.expandedProject("p1")).toBe(false)

    searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    await Bun.sleep(0)
    expect(container.textContent).not.toContain("Old Search Session")
    expect(container.querySelector('[data-session-id="s1"]')).toBeNull()

    searchInput.value = "Old"
    searchInput.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(220)
    const includeArchived = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    includeArchived.checked = true
    includeArchived.dispatchEvent(new Event("change", { bubbles: true }))
    await Bun.sleep(220)
    expect(searchCalls.some((call) => call.includeArchived === true)).toBe(true)

    container.querySelector<HTMLButtonElement>('[data-search-project="p1"] button')!.click()
    await Bun.sleep(0)
    const groupLoadsBefore = loadGroupCalls
    const searchSession = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("Old Search Session"),
    )
    searchSession!.click()
    await Bun.sleep(0)
    expect(navigateCalls.at(-1)).toBe("/make/ses_search")
    expect(store.expandedProject("p1")).toBe(true)
    expect(store.expandedGroup("g1")).toBe(true)
    expect(loadGroupCalls).toBeGreaterThan(groupLoadsBefore)
    expect(touchCalls).toBe(1)

    setBootstrapData({ ...bootstrap, migration: { state: "running" } })
    searchInput.value = "Old"
    searchInput.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(220)
    expect(container.textContent).toContain("正在更新搜索结果")

    searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    await Bun.sleep(0)
    setActivityData({
      items: [
        {
          sessionId: "ses-pending",
          projectId: "p1",
          groupId: "g1",
          scope: "make",
          title: "Pending task",
          directory: "/tmp/a",
          state: "pending",
          kind: "permission",
          requestIDs: ["req-1"],
        },
        {
          sessionId: "ses-running",
          projectId: "p1",
          scope: "insight",
          title: "Running task",
          directory: "/tmp/b",
          state: "running",
          kind: "status",
          requestIDs: [],
        },
      ],
      projects: [{ projectId: "p1", running: 1, pending: 1 }],
    })
    await Bun.sleep(0)
    expect(container.textContent).toContain("后台任务")
    expect(container.textContent).toContain("权限待确认")
    expect(container.textContent).toContain("Pending task")
    expect(container.textContent).toContain("Running task")
    expect(container.querySelector('[data-sidebar-project="p1"]')?.textContent).toContain("待确认 1")
    expect(container.querySelector('[data-sidebar-project="p1"]')?.textContent).toContain("运行 1")
    expect(container.querySelector('[data-group-id="g1"]')?.textContent).toContain("待确认 1")

    container.querySelector<HTMLButtonElement>('[data-activity-session="ses-running"]')!.click()
    expect(navigateCalls.at(-1)).toBe("/insight/ses-running")
    expect(touchCalls).toBe(2)
  } finally {
    dispose()
    container.remove()
    sidebarSpy.mockRestore()
    layoutSpy.mockRestore()
    navigateSpy.mockRestore()
    locationSpy.mockRestore()
    dialogSpy.mockRestore()
    sdkSpy.mockRestore()
    serverSpy.mockRestore()
    platformSpy.mockRestore()
  }
})


test("permission dialog shows the task, project, and original directory", () => {
  const languageSpy = spyOn(languageContext, "useLanguage").mockReturnValue({
    t: (key: string) => key,
  } as never)
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(PermissionDialog, {
        request: {
          id: "per_1",
          sessionID: "ses_1",
          permission: "read",
          patterns: ["*"],
          metadata: {},
          always: [],
        } as never,
        responding: false,
        onDecide: () => {},
        context: { task: "Task A", project: "Project A", directory: "/tmp/a" },
      }),
    container,
  )
  try {
    expect(container.textContent).toContain("Task A")
    expect(container.textContent).toContain("Project A")
    expect(container.textContent).toContain("/tmp/a")
  } finally {
    dispose()
    languageSpy.mockRestore()
  }
})
