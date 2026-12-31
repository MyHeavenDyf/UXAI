import { beforeEach, expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal, onMount } from "solid-js"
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

function openProjectFullMenu(container: HTMLElement, projectId?: string) {
  const selector = projectId ? `[data-sidebar-project="${projectId}"] > div` : "[data-sidebar-project] > div"
  container.querySelector<HTMLElement>(selector)?.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }),
  )
}

function openGroupFullMenu(container: HTMLElement, groupId: string) {
  container.querySelector<HTMLElement>(`[data-group-id="${groupId}"] button`)?.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }),
  )
}

function openSessionFullMenu(container: HTMLElement, sessionId: string) {
  container.querySelector<HTMLElement>(`[data-session-id="${sessionId}"]`)?.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }),
  )
}

function menuButtons() {
  return Array.from(
    document.body.querySelectorAll<HTMLButtonElement>('[data-component="dropdown-menu-content"] button'),
  )
}

function closeFloatingMenus() {
  document.body.querySelector<HTMLElement>('[data-component="dropdown-menu-content"][data-v2-menu]')?.parentElement?.click()
}

function clickFolderAction(container: HTMLElement, label: string) {
  const find = () => Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent?.trim() === label,
  )
  let button = find()
  if (!button) {
    openProjectFullMenu(container)
    button = find()
  }
  button?.click()
}

const { MakeSidebarV2 } = await import("./sidebar-v2")
const router = await import("@solidjs/router")
const sidebarContext = await import("@/context/global-sidebar")
const layoutContext = await import("@/context/layout")
const dialogContext = await import("@opencode-ai/ui/context/dialog")
const sdkContext = await import("@/context/global-sdk")
const languageContext = await import("@/context/language")
const { PermissionDialog } = await import("@/components/permission-dialog")
const { DialogArchivedSessions } = await import("./dialog-archived-sessions")
const serverContext = await import("@/context/server")
const platformContext = await import("@/context/platform")
const globalSyncContext = await import("@/context/global-sync")
const conversationIntent = await import("@/utils/conversation-intent")

beforeEach(() => {
  conversationIntent.resetConversationIntents()
  localStorage.clear()
})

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

const groupTwo: SidebarGroup = {
  ...group,
  id: "g2",
  name: "Group Two",
  position: 1,
}

const summary: GlobalSidebarProjectsSummaryResponse = {
  project: project("p1", "/tmp/a"),
  groups: { items: [group, groupTwo], nextCursor: undefined, total: 2 },
  groupCount: 2,
  draftCount: 0,
  pinned: { items: [], nextCursor: undefined, total: 0 },
  scheduled: {
    items: [{ ...session("s_sched"), scheduled: true, section: "scheduled" }],
    nextCursor: undefined,
    total: 1,
  },
  recent: { items: [session("s1"), session("s2")], nextCursor: undefined, total: 2 },
  activity: { running: 0, pending: 0 },
}

const groupSessions: GlobalSidebarGroupsSessionsResponse = {
  group,
  items: [session("gs1"), session("gs2")],
  nextCursor: undefined,
  total: 2,
}

test("read-only V2 sidebar expands projects and groups without opening a directory-scoped client; explicit V1 actions may", async () => {
  const [summaryData, setSummaryData] = createSignal<GlobalSidebarProjectsSummaryResponse>()
  const [groupData, setGroupData] = createSignal<GlobalSidebarGroupsSessionsResponse>()
  const [bootstrapData, setBootstrapData] = createSignal(bootstrap)
  const [activityData, setActivityData] = createSignal<{
    items: GlobalSidebarActivityResponse["items"]
    projects: { projectId: string; running: number; pending: number }[]
  }>({ items: [], projects: [] })
  const [expandedProjects, setExpandedProjects] = createSignal<Set<string>>(new Set())
  const [expandedGroups, setExpandedGroups] = createSignal<Set<string>>(new Set())
  const [pathProbe, setPathProbe] = createSignal<{ available: boolean; reason?: string }>({ available: true })
  const [lastDirectory, setLastDirectory] = createSignal("")
  let pickerResult: string | null = null
  const navigateCalls: string[] = []
  const newConversationCalls: Array<[string, boolean]> = []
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
  const removeCalls: string[] = []
  const restoreCalls: string[] = []
  const relocateCalls: Array<{ id: string; path: string }> = []
  const removedLoads: number[] = []
  const sessionUpdateCalls: unknown[] = []
  const sessionReorderCalls: unknown[] = []
  const createGroupCalls: unknown[] = []
  const reorderGroupCalls: unknown[] = []
  const reorderGroupSessionCalls: unknown[] = []
  const dialogShows: unknown[] = []
  const store = {
    bootstrap: () => bootstrapData(),
    ready: () => true,
    error: () => undefined,
    enabled: (scope: string) => scope === "make",
    projectByPath: (path: string) => (path === "/tmp/a" ? project("p1", "/tmp/a") : undefined),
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
    updateSession: async (sessionId: string, input: unknown) => {
      sessionUpdateCalls.push({ sessionId, input })
      return { ...session(sessionId), ...(input as object) }
    },
    reorderSessions: async (input: { sessionIds: string[] }) => {
      sessionReorderCalls.push(input)
      return { sessionIds: input.sessionIds }
    },
    archivedSessions: async () => ({ items: [{ ...session("s_arch"), archived: true }], nextCursor: undefined, total: 1 }),
    createGroup: async (projectId: string, scope: string, name: string) => {
      createGroupCalls.push({ projectId, scope, name })
      return { ...group, id: "g-new", name }
    },
    reorderGroups: async (projectId: string, scope: string, ids: string[]) => {
      reorderGroupCalls.push({ projectId, scope, ids })
      return { ids }
    },
    reorderGroupSessions: async (projectId: string, scope: string, groupId: string, sessionIds: string[]) => {
      reorderGroupSessionCalls.push({ projectId, scope, groupId, sessionIds })
      return { sessionIds }
    },
    reorderProjects: async () => ({}),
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
    removeProject: async (id: string) => {
      removeCalls.push(id)
      return project(id, "/tmp/removed")
    },
    restoreProject: async (id: string) => {
      restoreCalls.push(id)
      return { ...project(id, "/tmp/removed"), hiddenAt: undefined }
    },
    removedProjects: async () => {
      removedLoads.push(1)
      return [{ ...project("p2", "/tmp/removed"), hiddenAt: 123 }]
    },
    probeProject: async () => pathProbe(),
    relocateProject: async (id: string, path: string) => {
      relocateCalls.push({ id, path })
      return project(id, path)
    },
    refreshBootstrap: async () => {},
    retryMigration: async () => ({ state: "done" }),
    importLegacyProjectOrder: async () => ({ source: "server.projects.v3", skipped: true, imported: 0, created: 0, missing: [] }),
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(
    store as unknown as ReturnType<typeof sidebarContext.useGlobalSidebar>,
  )
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: {
      setNewConversation: (scope: string, value: boolean) => newConversationCalls.push([scope, value]),
      setMake: () => {},
      setCowork: () => {},
    },
    projects: { open: () => {} },
    onboarding: { show: () => false },
  } as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue(navigate as never)
  const locationSpy = spyOn(router, "useLocation").mockReturnValue({ pathname: "/make/s1" } as never)
  const dialogSpy = spyOn(dialogContext, "useDialog").mockReturnValue({
    active: undefined,
    show: (fn: unknown) => {
      dialogShows.push(fn)
    },
    close: () => {},
  } as never)
  let allowSdkClient = false
  const sdkCreateCalls: unknown[] = []
  const forkCalls: unknown[] = []
  const sessionRenameCalls: unknown[] = []
  const sdkClient = {
    session: {
      fork: async (input: unknown) => {
        forkCalls.push(input)
        return { data: { id: "copy1" } }
      },
      update: async (input: unknown) => {
        sessionRenameCalls.push(input)
        return { data: { id: "s1", title: "Renamed" } }
      },
      delete: async () => ({ data: true }),
    },
  }
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
    createClient: (input: unknown) => {
      sdkCreateCalls.push(input)
      if (!allowSdkClient) throw new Error("read-only sidebar must not create a directory-scoped client")
      return sdkClient
    },
    event: { on: () => () => {} },
  } as never)
  const serverSpy = spyOn(serverContext, "useServer").mockReturnValue({
    projects: { last: () => lastDirectory(), list: () => [], touch: () => {
      touchCalls += 1
    }, lastSelection: () => undefined },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({
    openDirectoryPickerDialog: async () => pickerResult,
  } as never)
  const languageSpy = spyOn(languageContext, "useLanguage").mockReturnValue({ t: (key: string) => key } as never)
  const globalSyncSpy = spyOn(globalSyncContext, "useGlobalSync").mockReturnValue({
    data: { path: { home: "/tmp", config: "" } },
    child: () => [{ session_status: {} }, () => {}],
  } as never)
  const paramsSpy = spyOn(router, "useParams").mockReturnValue({} as never)
  const promptSpy = spyOn(window, "prompt")
  const confirmSpy = spyOn(window, "confirm").mockReturnValue(true)

  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(MakeSidebarV2, {}), container)
  try {
    await Bun.sleep(0)
    expect(container.textContent).toContain("p1")
    expect(container.querySelector('[data-sidebar-project="p1"]')?.textContent).not.toContain("最近")
    const addGroupButton = container.querySelector<HTMLButtonElement>(
      '[data-sidebar-project="p1"] [aria-label="添加分组"]',
    )
    expect(addGroupButton?.getAttribute("class")).toContain("opacity-0")
    expect(addGroupButton?.getAttribute("class")).toContain("group-hover:opacity-100")
    expect(addGroupButton?.getAttribute("class")).toContain("h-[24px]")
    expect(addGroupButton?.getAttribute("class")).toContain("w-[24px]")
    expect(addGroupButton?.getAttribute("class")).toContain("rounded-[6px]")
    expect(addGroupButton?.getAttribute("class")).toContain("hover:bg-[rgba(0,0,0,0.05)]")
    const projectMenuButton = container.querySelector<HTMLButtonElement>(
      '[data-sidebar-project="p1"] [aria-label="项目操作"]',
    )
    expect(projectMenuButton?.getAttribute("class")).toContain("group-hover:opacity-100")
    expect(projectMenuButton?.getAttribute("class")).toContain("h-[24px]")
    expect(projectMenuButton?.getAttribute("class")).toContain("w-[24px]")
    expect(projectMenuButton?.getAttribute("class")).toContain("rounded-[6px]")
    expect(projectMenuButton?.getAttribute("class")).toContain("hover:bg-[rgba(0,0,0,0.05)]")
    const projectMenuIcon = projectMenuButton?.querySelector("svg")
    expect(projectMenuIcon?.getAttribute("width")).toBe("16")
    expect(projectMenuIcon?.getAttribute("height")).toBe("16")
    expect(projectMenuIcon?.querySelectorAll("circle")).toHaveLength(3)
    const addGroupIcon = container.querySelector<HTMLImageElement>(
      '[data-sidebar-project="p1"] [aria-label="添加分组"] img',
    )
    expect(addGroupIcon?.getAttribute("src")).toContain("ic_public_plus_line.svg")
    expect(addGroupIcon?.style.width).toBe("16px")
    expect(addGroupIcon?.style.height).toBe("16px")
    const projectHeaderImages = Array.from(
      container.querySelectorAll<HTMLImageElement>('[data-sidebar-project="p1"] > div > button:first-child img'),
    )
    expect(projectHeaderImages).toHaveLength(3)
    expect(projectHeaderImages[1]?.getAttribute("src")).toContain("text_and_arrow_up_and_down.svg")
    expect(projectHeaderImages[2]?.getAttribute("src")).toContain("chevron_down.svg")
    for (const icon of projectHeaderImages.slice(1)) {
      expect(icon.style.width).toBe("16px")
      expect(icon.style.height).toBe("16px")
    }
    pickerResult = null
    const navigateCountBeforeCancel = navigateCalls.length
    const addProjectButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "新建本地文件夹",
    )
    addProjectButton!.click()
    expect(addProjectButton!.querySelector("img")?.getAttribute("src")).toContain("folder_badge_plus.svg")
    expect(addProjectButton!.getAttribute("class")).toContain("hover:bg-[rgba(0,0,0,0.05)]")
    expect(addProjectButton!.getAttribute("class")).toContain("transition-colors")
    const scheduleShortcutButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "定时任务",
    )
    expect(scheduleShortcutButton?.getAttribute("class")).toContain("hover:bg-[rgba(0,0,0,0.05)]")
    expect(scheduleShortcutButton?.getAttribute("class")).toContain("transition-colors")
    const newConversationButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "新建对话",
    )
    expect(newConversationButton?.querySelector("img")?.getAttribute("src")).toContain("ic_public_brush.svg")
    await Bun.sleep(0)
    expect(navigateCalls.length).toBe(navigateCountBeforeCancel)
    const globalDraft = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("global draft"),
    )
    conversationIntent.resetConversationIntents()
    globalDraft!.click()
    expect(navigateCalls.at(-1)).toBe("/make?draft=d1")
    expect(conversationIntent.currentConversationIntent("make")).toMatchObject({ mode: "draft", draftId: "d1" })
    expect(touchCalls).toBe(1)
    touchCalls = 0
    container.querySelector<HTMLButtonElement>('[data-sidebar-project="p1"] [aria-label="项目操作"]')!.click()
    await Bun.sleep(0)
    const projectMenuButtonOnOpen = container.querySelector<HTMLButtonElement>(
      '[data-sidebar-project="p1"] [aria-label="项目操作"]',
    )
    expect(projectMenuButtonOnOpen?.getAttribute("class")).toContain("bg-[rgba(10,89,247,0.08)]")
    expect(projectMenuButtonOnOpen?.getAttribute("class")).toContain("opacity-100")
    expect(
      Array.from(projectMenuButtonOnOpen?.querySelectorAll("circle") ?? []).every(
        (circle) => circle.getAttribute("fill") === "rgb(10,89,247)",
      ),
    ).toBe(true)
    expect(document.body.textContent).toContain("归档到代码仓")
    expect(document.body.textContent).toContain("查看文件夹地址")
    closeFloatingMenus()
    await Bun.sleep(0)
    container.querySelector<HTMLButtonElement>('[data-sidebar-project="p1"] button')!.click()
    await Bun.sleep(0)
    expect(loadSummaryCalls).toBe(1)
    expect(container.textContent).toContain("Group One")
    expect(container.querySelector('[data-group-id="g1"] [aria-label="分组操作"]')?.getAttribute("class")).toContain("group-hover:opacity-100")
    expect(container.querySelector('[data-group-id="g1"] > div')?.getAttribute("class")).toContain("-ml-3")
    expect(container.querySelector('[data-group-id="g1"] > div > button')?.getAttribute("class")).toContain("pl-6")
    expect(container.textContent).toContain("定时任务")
    expect(container.textContent).toContain("s_sched")
    const scheduledIcon = container.querySelector<HTMLImageElement>('[data-session-id="s_sched"] img')
    expect(scheduledIcon?.getAttribute("src")).toContain("alarm_session.svg")
    expect(scheduledIcon?.style.width).toBe("16px")
    expect(scheduledIcon?.style.height).toBe("16px")
    expect(scheduledIcon?.parentElement?.getAttribute("class")).toContain("h-[24px]")
    expect(scheduledIcon?.parentElement?.getAttribute("class")).toContain("w-[24px]")
    expect(scheduledIcon?.parentElement?.getAttribute("class")).toContain("hover:bg-[rgba(0,0,0,0.05)]")
    expect(scheduledIcon?.parentElement?.getAttribute("class")).toContain("-mr-[24px]")
    expect(scheduledIcon?.parentElement?.getAttribute("class")).toContain("group-hover:mr-[4px]")
    expect(scheduledIcon?.parentElement?.getAttribute("class")).toContain("group-focus-within:mr-[4px]")
    expect(container.querySelector('[data-session-id="s1"] img')).toBeNull()
    expect(container.textContent).toContain("s1")
    expect(container.querySelector('[data-session-id="s1"]')?.getAttribute("class")).toContain("bg-[rgba(10,89,247,0.08)]")
    expect(container.querySelector('[data-session-id="s1"] [aria-label="会话操作"]')?.getAttribute("class")).toContain("group-hover:opacity-100")
    expect(touchCalls).toBe(0)

    container.querySelector<HTMLButtonElement>('[data-session-id="s1"] [aria-label="会话操作"]')!.click()
    const menuLabels = menuButtons().map((button) =>
      button.textContent?.trim(),
    )
    expect(menuLabels).toContain("重命名")
    expect(menuLabels).toContain("置顶")
    expect(menuLabels).toContain("分享")
    expect(menuLabels).toContain("删除")
    expect(menuLabels).toContain("移动到分组")
    expect(menuLabels).not.toContain("复制")
    expect(menuLabels).not.toContain("归档")
    const pinSession = menuButtons().find(
      (button) => button.textContent?.trim() === "置顶",
    )
    pinSession!.click()
    await Bun.sleep(0)
    expect(sessionUpdateCalls[0]).toMatchObject({
      sessionId: "s1",
      input: { scope: "make", projectId: "p1", pinned: true },
    })

    openSessionFullMenu(container, "s2")
    await Bun.sleep(0)
    const moveSessionUp = menuButtons().find(
      (button) => button.textContent?.trim() === "上移",
    )
    moveSessionUp!.click()
    await Bun.sleep(0)
    expect(sessionReorderCalls[0]).toMatchObject({
      scope: "make",
      projectId: "p1",
      section: "recent",
      sessionIds: ["s2", "s1"],
    })

    openSessionFullMenu(container, "s2")
    await Bun.sleep(0)
    const archiveSession = menuButtons().find(
      (button) => button.textContent?.trim() === "归档",
    )
    archiveSession!.click()
    await Bun.sleep(0)
    expect(sessionUpdateCalls.at(-1)).toMatchObject({
      sessionId: "s2",
      input: { scope: "make", projectId: "p1", archived: true },
    })

    openGroupFullMenu(container, "g2")
    await Bun.sleep(0)
    const moveGroupUp = menuButtons().find(
      (button) => button.textContent?.trim() === "上移分组",
    )
    moveGroupUp!.click()
    await Bun.sleep(0)
    expect(reorderGroupCalls[0]).toMatchObject({
      projectId: "p1",
      scope: "make",
      ids: ["g2", "g1"],
    })

    const memoryButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "记忆",
    )
    memoryButton!.click()
    expect(dialogShows).toHaveLength(1)

    const showsBeforeAddGroup = dialogShows.length
    const navBeforeAddGroup = navigateCalls.length
    const touchBeforeAddGroup = touchCalls
    container.querySelector<HTMLButtonElement>('[data-sidebar-project="p1"] [aria-label="添加分组"]')!.click()
    expect(dialogShows.length).toBe(showsBeforeAddGroup + 1)
    expect(navigateCalls.length).toBe(navBeforeAddGroup)
    expect(touchCalls).toBe(touchBeforeAddGroup)

    const groupButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("Group One"),
    )
    groupButton!.click()
    await Bun.sleep(0)
    expect(loadGroupCalls).toBeGreaterThanOrEqual(1)
    expect(container.textContent).toContain("gs1")
    expect(container.querySelector('[data-group-id="g1"] [data-session-id="gs1"]')?.parentElement?.getAttribute("class")).toContain("-ml-3")
    expect(container.querySelector('[data-group-id="g1"] [data-session-id="gs1"]')?.parentElement?.getAttribute("class")).toContain("pl-7")
    const groupedSession = container.querySelector<HTMLElement>('[data-group-id="g1"] [data-session-id="gs1"]')
    expect(groupedSession?.getAttribute("class")).toContain("-ml-7")
    expect(groupedSession?.getAttribute("class")).toContain("hover:bg-[rgba(0,0,0,0.05)]")
    expect(groupedSession?.querySelector("button")?.getAttribute("class")).toContain("pl-10")
    const groupedMoreButton = groupedSession?.querySelector<HTMLButtonElement>('[aria-label="会话操作"]')
    expect(groupedMoreButton?.getAttribute("class")).toContain("h-[24px]")
    expect(groupedMoreButton?.getAttribute("class")).toContain("w-[24px]")
    expect(groupedMoreButton?.getAttribute("class")).toContain("hover:bg-[rgba(0,0,0,0.05)]")
    expect(groupedMoreButton?.parentElement?.getAttribute("class")).toContain("mr-[8px]")
    expect(groupedMoreButton?.querySelectorAll("circle")).toHaveLength(3)
    openSessionFullMenu(container, "gs2")
    await Bun.sleep(0)
    const moveGroupSessionUp = menuButtons().find(
      (button) => button.textContent?.trim() === "上移",
    )
    moveGroupSessionUp!.click()
    await Bun.sleep(0)
    expect(reorderGroupSessionCalls[0]).toMatchObject({
      projectId: "p1",
      scope: "make",
      groupId: "g1",
      sessionIds: ["gs2", "gs1"],
    })

    clickFolderAction(container, "全部收起")
    await Bun.sleep(0)
    expect(container.querySelector('[data-session-id="s1"]')).toBeNull()
    container.querySelector<HTMLButtonElement>('[data-sidebar-project="p1"] button')!.click()
    await Bun.sleep(0)
    expect(container.textContent).toContain("gs1")
    expect(touchCalls).toBe(0)

    container.querySelector<HTMLButtonElement>('[data-session-id="s1"] [aria-label="会话操作"]')!.click()
    const moveToGroupTrigger = menuButtons().find((button) =>
      button.textContent?.includes("移动到分组"),
    )
    moveToGroupTrigger!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }))
    await Bun.sleep(0)
    const contextMenu = document.querySelector<HTMLElement>("[data-context-menu]")
    const moveToGroup = Array.from(contextMenu!.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("Group One"),
    )
    moveToGroup!.click()
    expect(moveCalls[0]).toMatchObject({ projectId: "p1", scope: "make", sessionId: "s1", groupId: "g1" })
    await Bun.sleep(0)

    allowSdkClient = true
    const createsBeforeCopy = sdkCreateCalls.length
    openSessionFullMenu(container, "s1")
    await Bun.sleep(0)
    const copySession = menuButtons().find(
      (button) => button.textContent?.trim() === "复制",
    )
    copySession!.click()
    await Bun.sleep(0)
    expect(sdkCreateCalls.length).toBe(createsBeforeCopy + 1)
    expect(forkCalls[0]).toMatchObject({ sessionID: "s1", title: "复制·s1", directory: "/tmp/a" })
    expect(navigateCalls.at(-1)).toBe("/make/copy1")

    container.querySelector<HTMLButtonElement>('[data-session-id="s1"] [aria-label="会话操作"]')!.click()
    await Bun.sleep(0)
    const sessionRenameAction = menuButtons().find(
      (button) => button.textContent?.trim() === "重命名",
    )
    sessionRenameAction!.click()
    await Bun.sleep(0)
    const renameInput = container.querySelector<HTMLInputElement>('input[aria-label="重命名会话"]')
    expect(renameInput).not.toBeNull()
    renameInput!.value = "Renamed"
    renameInput!.dispatchEvent(new Event("input", { bubbles: true }))
    renameInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    await Bun.sleep(0)
    expect(sessionRenameCalls[0]).toMatchObject({ sessionID: "s1", title: "Renamed" })
    expect(container.querySelector('input[aria-label="重命名会话"]')).toBeNull()
    allowSdkClient = false
    touchCalls = 0

    const pendingGroups = await import("@/context/pending-group")
    container.querySelector<HTMLButtonElement>('[data-group-id="g1"] [aria-label="分组操作"]')!.click()
    const groupNewAction = menuButtons().find(
      (button) => button.textContent?.trim() === "新建对话",
    )
    expect(groupNewAction).toBeTruthy()
    groupNewAction!.click()
    expect(navigateCalls.at(-1)).toMatch(/^\/make\?draft=[^&]+&groupId=g1$/)
    expect(touchCalls).toBe(1)
    expect(conversationIntent.currentConversationIntent("make")).toMatchObject({
      mode: "new",
      projectId: "p1",
      directory: "/tmp/a",
      groupId: "g1",
    })
    expect(pendingGroups.consumePendingGroup("make", "/tmp/a", [{ id: "g1" } as never])).toBe("g1")
    container.querySelector<HTMLButtonElement>('[data-group-id="g1"] [aria-label="分组操作"]')!.click()
    expect(menuButtons().some((button) => button.textContent?.trim() === "移动到分组")).toBe(false)
    const removeConversationGroup = menuButtons().find(
      (button) => button.textContent?.trim() === "移除对话分组",
    )
    expect(removeConversationGroup).toBeTruthy()
    removeConversationGroup!.click()
    await Bun.sleep(0)
    expect(dissolveCalls[0]).toMatchObject({ projectId: "p1", groupId: "g1", scope: "make" })
    container.querySelector<HTMLButtonElement>('[data-group-id="g1"] [aria-label="分组操作"]')!.click()
    const renameAction = menuButtons().find(
      (button) => button.textContent?.trim() === "重命名",
    )
    const showsBeforeRename = dialogShows.length
    renameAction!.click()
    await Bun.sleep(0)
    expect(dialogShows.length).toBe(showsBeforeRename + 1)
    openGroupFullMenu(container, "g1")
    await Bun.sleep(0)
    const dissolveAction = menuButtons().find(
      (button) => button.textContent?.trim() === "移除分组",
    )
    dissolveAction!.click()
    await Bun.sleep(0)
    expect(dissolveCalls[1]).toMatchObject({ projectId: "p1", groupId: "g1", scope: "make" })

    expect(touchCalls).toBe(1)
    const sessionButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "s1",
    )
    sessionButton!.click()
    expect(touchCalls).toBe(2)
    expect(navigateCalls.at(-1)).toBe("/make/s1")

    clickFolderAction(container, "全部收起")
    await Bun.sleep(0)
    expect(container.querySelector('[data-session-id="s1"]')).toBeNull()
    expect(navigateCalls.at(-1)).toBe("/make/s1")

    // Session search entry is temporarily hidden.
    expect(container.querySelector('[aria-label="搜索"]')).toBeNull()
    expect(container.querySelector('input[placeholder="搜索项目、分组、会话"]')).toBeNull()
    expect(searchCalls).toHaveLength(0)

    container.querySelector<HTMLButtonElement>('[data-sidebar-project="p1"] > div > button')!.click()
    await Bun.sleep(0)
    expect(container.querySelector('[data-ungrouped-group]')?.textContent).toContain("未分组")
    expect(container.querySelector('[data-ungrouped-group] [data-session-id="s1"]')).not.toBeNull()
    expect(container.querySelector('[data-ungrouped-group] [data-icon="ungrouped"]')).toBeNull()
    expect(container.querySelector('[data-ungrouped-group] > div > button img')).toBeNull()
    expect(container.querySelector('[data-ungrouped-group] > div > button span')?.getAttribute("style")).toContain("#777777")
    expect(container.querySelector('[data-ungrouped-group] [aria-label="更多操作"]')).toBeNull()
    expect(container.querySelector('[data-ungrouped-group] > div')?.getAttribute("class")).not.toContain("hover:bg-")
    const ungroupedSession = container.querySelector<HTMLElement>('[data-ungrouped-group] [data-session-id="s1"]')
    expect(ungroupedSession?.getAttribute("class")).toContain("-ml-7")
    expect(ungroupedSession?.querySelector("button")?.getAttribute("class")).toContain("pl-10")
    const ungroupedMoreButton = ungroupedSession?.querySelector<HTMLButtonElement>('[aria-label="会话操作"]')
    expect(ungroupedMoreButton?.getAttribute("class")).toContain("h-[24px]")
    expect(ungroupedMoreButton?.getAttribute("class")).toContain("w-[24px]")
    expect(ungroupedMoreButton?.getAttribute("class")).toContain("hover:bg-[rgba(0,0,0,0.05)]")
    expect(ungroupedMoreButton?.parentElement?.getAttribute("class")).toContain("mr-[8px]")
    expect(ungroupedMoreButton?.querySelectorAll("circle")).toHaveLength(3)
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
    expect(touchCalls).toBe(3)

    setPathProbe({ available: false, reason: "目录不存在或不可访问" })
    pickerResult = null
    openProjectFullMenu(container, "p1")
    await Bun.sleep(0)
    expect(document.body.textContent).toContain("新建对话")
    expect(document.body.textContent).toContain("路径不可用")
    const projectRelocate = menuButtons().find(
      (button) => button.textContent?.trim() === "重新定位",
    )
    projectRelocate!.click()
    await Bun.sleep(0)
    expect(relocateCalls).toHaveLength(0)
    const confirmsBefore = confirmSpy.mock.calls.length
    pickerResult = "/tmp/relocated"
    projectRelocate!.click()
    await Bun.sleep(0)
    expect(confirmSpy.mock.calls.length).toBeGreaterThan(confirmsBefore)
    expect(relocateCalls.at(-1)).toEqual({ id: "p1", path: "/tmp/relocated" })

    openProjectFullMenu(container, "p1")
    await Bun.sleep(0)
    const showsBeforeCreateGroup = dialogShows.length
    const createGroupAction = menuButtons().find(
      (button) => button.textContent?.trim() === "新建分组",
    )
    createGroupAction!.click()
    await Bun.sleep(0)
    expect(dialogShows.length).toBe(showsBeforeCreateGroup + 1)
    expect(promptSpy).not.toHaveBeenCalled()

    clickFolderAction(container, "管理已移除项目")
    await Bun.sleep(0)
    expect(removedLoads.length).toBeGreaterThan(0)
    expect(container.querySelector('[data-removed-project="p2"]')?.textContent).toContain("p2")

    setPathProbe({ available: false, reason: "目录不存在或不可访问" })
    const restore = container.querySelector<HTMLButtonElement>('[data-removed-project="p2"] button')!
    restore.click()
    await Bun.sleep(0)
    expect(restoreCalls).toHaveLength(0)
    setPathProbe({ available: true })
    restore.click()
    await Bun.sleep(0)
    expect(restoreCalls).toContain("p2")

    pickerResult = "/tmp/relocated-removed"
    const removedRelocate = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-removed-project="p2"] button'),
    ).find((button) => button.textContent?.trim() === "重新定位")
    removedRelocate!.click()
    await Bun.sleep(0)
    expect(relocateCalls.at(-1)).toEqual({ id: "p2", path: "/tmp/relocated-removed" })

    openProjectFullMenu(container, "p1")
    await Bun.sleep(0)
    const archivedEntry = menuButtons().find(
      (button) => button.textContent?.trim() === "已归档会话",
    )
    const showsBeforeArchived = dialogShows.length
    archivedEntry!.click()
    expect(dialogShows.length).toBe(showsBeforeArchived + 1)
    openProjectFullMenu(container, "p1")
    await Bun.sleep(0)
    const blockedRemove = menuButtons().find(
      (button) => button.textContent?.trim() === "从侧栏移除",
    )
    blockedRemove!.click()
    await Bun.sleep(0)
    expect(removeCalls).toHaveLength(0)

    setActivityData({ items: [], projects: [] })
    setLastDirectory("/tmp/a")
    blockedRemove!.click()
    await Bun.sleep(0)
    expect(removeCalls).toContain("p1")
    expect(navigateCalls.at(-1)).toBe("/make")
    expect(touchCalls).toBe(4)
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
    globalSyncSpy.mockRestore()
    paramsSpy.mockRestore()
    promptSpy.mockRestore()
    confirmSpy.mockRestore()
    try {
      languageSpy.mockRestore()
    } catch {}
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

test("archived sessions dialog searches, restores, and opens archived sessions", async () => {
  const sidebarContext = await import("@/context/global-sidebar")
  const dialog = dialogContext.useDialog
  const archived = [
    { ...session("arch-1"), title: "Archived One", archived: true, section: "archived" as const },
    { ...session("arch-2"), title: "Archived Two", archived: true, section: "archived" as const },
  ]
  const updateCalls: unknown[] = []
  const navigateCalls: string[] = []
  const archivedCalls: unknown[] = []
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue({
    archivedSessions: async (input: unknown) => {
      archivedCalls.push(input)
      return { items: archived, nextCursor: undefined, total: 2 }
    },
    updateSession: async (sessionId: string, input: unknown) => {
      updateCalls.push({ sessionId, input })
      return { ...session(sessionId), archived: false }
    },
  } as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue(((to: string) => navigateCalls.push(to)) as never)
  const confirmSpy = spyOn(window, "confirm").mockReturnValue(true)
  const container = document.createElement("div")
  document.body.append(container)
  const Host = () => {
    const dialogApi = dialog()
    onMount(() =>
      dialogApi.show(() =>
        createComponent(DialogArchivedSessions, { projectId: "p1", projectName: "Project One" }),
      ),
    )
    return null
  }
  const dispose = render(
    () => createComponent(dialogContext.DialogProvider, { children: (() => createComponent(Host, {})) as never }),
    container,
  )
  try {
    await Bun.sleep(30)
    expect(document.body.textContent).toContain("Archived One")
    expect(document.body.textContent).toContain("Archived Two")
    const search = document.body.querySelector<HTMLInputElement>('input[aria-label="搜索已归档会话"]')!
    search.value = "Two"
    search.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(0)
    expect(document.body.textContent).not.toContain("Archived One")
    expect(document.body.textContent).toContain("Archived Two")
    await Bun.sleep(170)
    expect(archivedCalls.some((call) => (call as { q?: string }).q === "Two")).toBe(true)
    const restore = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "恢复",
    )
    restore!.click()
    await Bun.sleep(0)
    expect(updateCalls[0]).toMatchObject({
      sessionId: "arch-2",
      input: { scope: "make", projectId: "p1", archived: false },
    })
    expect(document.body.textContent).not.toContain("Archived Two")
    search.value = ""
    search.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(0)
    const open = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "打开",
    )
    open!.click()
    await Bun.sleep(0)
    expect(navigateCalls.at(-1)).toBe("/make/arch-1")
  } finally {
    dispose()
    container.remove()
    sidebarSpy.mockRestore()
    navigateSpy.mockRestore()
    confirmSpy.mockRestore()
    document.querySelector("[data-component=dialog]")?.parentElement?.remove()
  }
})

test("archived sessions dialog uses the insight scope and route", async () => {
  const sidebarContext = await import("@/context/global-sidebar")
  const dialog = dialogContext.useDialog
  const archived = [
    { ...session("arch-insight"), title: "Archived Insight", archived: true, section: "archived" as const },
    { ...session("arch-insight-2"), title: "Archived Insight Two", archived: true, section: "archived" as const },
  ]
  const archivedCalls: unknown[] = []
  const updateCalls: unknown[] = []
  const navigateCalls: string[] = []
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue({
    archivedSessions: async (input: unknown) => {
      archivedCalls.push(input)
      return { items: archived, nextCursor: undefined, total: 1 }
    },
    updateSession: async (sessionId: string, input: unknown) => {
      updateCalls.push({ sessionId, input })
      return { ...session(sessionId), archived: false }
    },
  } as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue(((to: string) => navigateCalls.push(to)) as never)
  const confirmSpy = spyOn(window, "confirm").mockReturnValue(true)
  const container = document.createElement("div")
  document.body.append(container)
  const Host = () => {
    const dialogApi = dialog()
    onMount(() =>
      dialogApi.show(() =>
        createComponent(DialogArchivedSessions, {
          projectId: "p1",
          projectName: "Project One",
          scope: "insight",
          routeBase: "/insight",
        }),
      ),
    )
    return null
  }
  const dispose = render(
    () => createComponent(dialogContext.DialogProvider, { children: (() => createComponent(Host, {})) as never }),
    container,
  )
  try {
    await Bun.sleep(30)
    expect(archivedCalls[0]).toMatchObject({ scope: "insight", projectId: "p1" })
    const restore = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "恢复",
    )
    restore!.click()
    await Bun.sleep(0)
    expect(updateCalls[0]).toMatchObject({
      sessionId: "arch-insight",
      input: { scope: "insight", projectId: "p1", archived: false },
    })
    const open = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "打开",
    )
    open!.click()
    await Bun.sleep(0)
    expect(navigateCalls.at(-1)).toBe("/insight/arch-insight-2")
  } finally {
    dispose()
    container.remove()
    sidebarSpy.mockRestore()
    navigateSpy.mockRestore()
    confirmSpy.mockRestore()
    document.querySelector("[data-component=dialog]")?.parentElement?.remove()
  }
})

test("T39: renders 50 projects with 100 sessions each and expands/collapses without extra full queries", async () => {
  const projects = Array.from({ length: 50 }, (_, index) => project(`p${index}`, `/tmp/p${index}`))
  const [bootstrapData, setBootstrapData] = createSignal<GlobalSidebarBootstrapResponse>({
    ...bootstrap,
    projects,
  })
  const [summaries, setSummaries] = createSignal<Record<string, GlobalSidebarProjectsSummaryResponse>>({})
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set())
  const bigSummary: GlobalSidebarProjectsSummaryResponse = {
    ...summary,
    recent: {
      items: Array.from({ length: 100 }, (_, index) => ({
        ...session(`big-${index}`),
        projectId: "p1",
      })),
      nextCursor: undefined,
      total: 100,
    },
  }
  let loadSummaryCalls = 0
  const store = {
    bootstrap: () => bootstrapData(),
    ready: () => true,
    error: () => undefined,
    enabled: (scope: string) => scope === "make",
    projectByPath: () => undefined,
    activity: () => ({ items: [], projects: [] }),
    expandedProject: (id: string) => expanded().has(id),
    setProjectExpanded: (id: string, open: boolean) => {
      setExpanded((current) => {
        const next = new Set(current)
        if (open) next.add(id)
        else next.delete(id)
        return next
      })
    },
    collapseAllProjects: () => setExpanded(new Set<string>()),
    expandedGroup: () => false,
    setGroupExpanded: () => {},
    recentProjects: () => [],
    markProjectRecent: () => {},
    summary: (projectId: string) =>
      summaries()[projectId] ? { data: summaries()[projectId], loading: false } : undefined,
    loadSummary: async (projectId: string) => {
      loadSummaryCalls += 1
      setSummaries((current) => ({
        ...current,
        [projectId]: { ...bigSummary, project: projects.find((item) => item.id === projectId) ?? project(projectId, "/tmp") },
      }))
    },
    loadMoreGroups: async () => {},
    loadMoreSessions: async () => {},
    groupSessions: () => undefined,
    loadGroupSessions: async () => {},
    loadMoreGroupSessions: async () => {},
    locateSession: async () => undefined,
    search: async () => ({ items: [], nextCursor: undefined }),
    moveSessionToGroup: async () => {},
    renameGroup: async () => {},
    dissolveGroup: async () => {},
    updateSession: async () => session("s1"),
    reorderSessions: async () => ({ sessionIds: [] }),
    archivedSessions: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    createGroup: async () => group,
    reorderGroups: async () => ({ ids: [] }),
    reorderGroupSessions: async () => ({ sessionIds: [] }),
    reorderProjects: async () => ({}),
    listDrafts: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    draftVersion: () => 0,
    importDraft: async () => undefined,
    invalidate: () => {},
    handleEvent: () => {},
    removeProject: async (id: string) => project(id, "/tmp/removed"),
    restoreProject: async (id: string) => project(id, "/tmp/restored"),
    removedProjects: async () => [],
    probeProject: async () => ({ available: true }),
    relocateProject: async (id: string, path: string) => project(id, path),
    refreshBootstrap: async () => {},
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(
    store as unknown as ReturnType<typeof sidebarContext.useGlobalSidebar>,
  )
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: { setNewConversation: () => {} },
    onboarding: { show: () => false },
  } as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue((() => {}) as never)
  const locationSpy = spyOn(router, "useLocation").mockReturnValue({ pathname: "/make" } as never)
  const dialogSpy = spyOn(dialogContext, "useDialog").mockReturnValue({
    active: undefined,
    show: () => {},
    close: () => {},
  } as never)
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
    createClient: () => {
      throw new Error("50-project sidebar must not create a directory-scoped client")
    },
    event: { on: () => () => {} },
  } as never)
  const serverSpy = spyOn(serverContext, "useServer").mockReturnValue({
    projects: { last: () => "", list: () => [], touch: () => {}, lastSelection: () => undefined },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({} as never)
  const languageSpy = spyOn(languageContext, "useLanguage").mockReturnValue({ t: (key: string) => key } as never)
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(MakeSidebarV2, {}), container)
  try {
    await Bun.sleep(0)
    const rows = Array.from(container.querySelectorAll<HTMLButtonElement>("[data-sidebar-project]"))
    expect(rows.length).toBe(51)
    const samples: number[] = []
    for (const row of rows.slice(1)) {
      const projectButton = row.querySelector<HTMLButtonElement>("button")!
      const started = performance.now()
      projectButton.click()
      await Bun.sleep(0)
      samples.push(performance.now() - started)
      // Collapse before opening the next project so the test measures repeated
      // expand/collapse with 100 sessions without keeping 5000 rows mounted.
      projectButton.click()
      await Bun.sleep(0)
    }
    expect(loadSummaryCalls).toBe(50)
    samples.sort((a, b) => a - b)
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1]
    console.log(`[m3 ui] expand50 p95=${p95.toFixed(2)}ms`)
    expect(p95).toBeLessThan(100)
    clickFolderAction(container, "全部收起")
    await Bun.sleep(0)
    expect(container.querySelectorAll("[data-session-id]").length).toBe(0)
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
    try {
      languageSpy.mockRestore()
    } catch {}
  }
})

test("shows migration failure, retries, and exposes stats and conflicts", async () => {
  const [bootData, setBootData] = createSignal<GlobalSidebarBootstrapResponse>({
    ...bootstrap,
    migration: { state: "failed", error: "boom" },
  })
  let retryCalls = 0
  const [expandedProjects, setExpandedProjects] = createSignal<Set<string>>(new Set())
  const [expandedGroups, setExpandedGroups] = createSignal<Set<string>>(new Set())
  const store = {
    bootstrap: () => bootData(),
    ready: () => true,
    error: () => undefined,
    enabled: (scope: string) => scope === "make",
    projectByPath: () => undefined,
    activity: () => ({ items: [], projects: [] }),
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
    summary: () => undefined,
    loadSummary: async () => {},
    loadMoreGroups: async () => {},
    loadMoreSessions: async () => {},
    groupSessions: () => undefined,
    loadGroupSessions: async () => {},
    loadMoreGroupSessions: async () => {},
    locateSession: async () => ({ project: project("p1", "/tmp/a"), session: session("s1"), group, section: "group" as const }),
    search: async () => ({ items: [], nextCursor: undefined }),
    moveSessionToGroup: async () => {},
    renameGroup: async () => {},
    dissolveGroup: async () => {},
    updateSession: async () => session("s1"),
    reorderSessions: async () => ({ sessionIds: [] }),
    archivedSessions: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    createGroup: async () => group,
    reorderGroups: async () => ({ ids: [] }),
    reorderGroupSessions: async () => ({ sessionIds: [] }),
    reorderProjects: async () => ({}),
    listDrafts: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    draftVersion: () => 0,
    importDraft: async () => undefined,
    invalidate: () => {},
    handleEvent: () => {},
    removeProject: async (id: string) => project(id, "/tmp/removed"),
    restoreProject: async (id: string) => project(id, "/tmp/restored"),
    removedProjects: async () => [],
    probeProject: async () => ({ available: true }),
    relocateProject: async (id: string, path: string) => project(id, path),
    refreshBootstrap: async () => {},
    importLegacyProjectOrder: async () => ({ source: "server.projects.v3", skipped: true, imported: 0, created: 0, missing: [] }),
    retryMigration: async () => {
      retryCalls += 1
      setBootData({
        ...bootstrap,
        migration: {
          state: "done",
          projects: { skipped: false, stats: { candidates: 3, created: 3, reused: 0, conflicts: 0 } },
          links: { skipped: false, stats: { sessionsLinked: 2, childrenLinked: 0, groupsLinked: 1, conflicts: 0 } },
          conflicts: [{ kind: "group_agent_conflict", sessionID: "ses-1" }],
        },
      })
      return { state: "done" }
    },
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(
    store as unknown as ReturnType<typeof sidebarContext.useGlobalSidebar>,
  )
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: { setNewConversation: () => {} },
    onboarding: { show: () => false },
  } as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue((() => {}) as never)
  const locationSpy = spyOn(router, "useLocation").mockReturnValue({ pathname: "/make/s1" } as never)
  const dialogSpy = spyOn(dialogContext, "useDialog").mockReturnValue({
    active: undefined,
    show: () => {},
    close: () => {},
  } as never)
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
    createClient: () => {
      throw new Error("migration banner must not create a directory-scoped client")
    },
    event: { on: () => () => {} },
  } as never)
  const serverSpy = spyOn(serverContext, "useServer").mockReturnValue({
    projects: { last: () => "", list: () => [], touch: () => {}, lastSelection: () => undefined },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({} as never)
  const languageSpy = spyOn(languageContext, "useLanguage").mockReturnValue({ t: (key: string) => key } as never)
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(MakeSidebarV2, {}), container)
  try {
    await Bun.sleep(0)
    expect(expandedProjects().has("p1")).toBe(true)
    expect(expandedGroups().has("g1")).toBe(true)
    expect(container.textContent).toContain("项目索引更新失败：boom")
    const retry = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "重试",
    )
    retry!.click()
    await Bun.sleep(0)
    expect(retryCalls).toBe(1)
    expect(container.textContent).toContain("新增项目 3")
    expect(container.textContent).toContain("待核对 1")
    const details = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "查看",
    )
    details!.click()
    expect(container.textContent).toContain("group_agent_conflict")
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
    try {
      languageSpy.mockRestore()
    } catch {}
  }
})

test("imports the old project order once when the V2 sidebar becomes ready", async () => {
  const imports: Array<{ source: string; paths: string[] }> = []
  const store = {
    bootstrap: () => bootstrap,
    ready: () => true,
    error: () => undefined,
    enabled: (scope: string) => scope === "make",
    projectByPath: () => undefined,
    activity: () => ({ items: [], projects: [] }),
    expandedProject: () => false,
    setProjectExpanded: () => {},
    collapseAllProjects: () => {},
    expandedGroup: () => false,
    setGroupExpanded: () => {},
    recentProjects: () => [],
    markProjectRecent: () => {},
    summary: () => undefined,
    loadSummary: async () => {},
    loadMoreGroups: async () => {},
    loadMoreSessions: async () => {},
    groupSessions: () => undefined,
    loadGroupSessions: async () => {},
    loadMoreGroupSessions: async () => {},
    locateSession: async () => undefined,
    search: async () => ({ items: [], nextCursor: undefined }),
    moveSessionToGroup: async () => {},
    renameGroup: async () => {},
    dissolveGroup: async () => {},
    updateSession: async () => session("s1"),
    reorderSessions: async () => ({ sessionIds: [] }),
    archivedSessions: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    createGroup: async () => group,
    reorderGroups: async () => ({ ids: [] }),
    reorderGroupSessions: async () => ({ sessionIds: [] }),
    reorderProjects: async () => ({}),
    listDrafts: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    draftVersion: () => 0,
    importDraft: async () => undefined,
    invalidate: () => {},
    handleEvent: () => {},
    removeProject: async (id: string) => project(id, "/tmp/removed"),
    restoreProject: async (id: string) => project(id, "/tmp/restored"),
    removedProjects: async () => [],
    probeProject: async () => ({ available: true }),
    relocateProject: async (id: string, path: string) => project(id, path),
    refreshBootstrap: async () => {},
    retryMigration: async () => ({ state: "done" }),
    importLegacyProjectOrder: async (input: { source: string; paths: string[] }) => {
      imports.push(input)
      return { source: input.source, skipped: false, imported: 2, created: 0, missing: [] }
    },
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(
    store as unknown as ReturnType<typeof sidebarContext.useGlobalSidebar>,
  )
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: { setNewConversation: () => {} },
    onboarding: { show: () => false },
  } as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue((() => {}) as never)
  const locationSpy = spyOn(router, "useLocation").mockReturnValue({ pathname: "/make" } as never)
  const dialogSpy = spyOn(dialogContext, "useDialog").mockReturnValue({
    active: undefined,
    show: () => {},
    close: () => {},
  } as never)
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
    createClient: () => {
      throw new Error("legacy project import must not create a directory-scoped client")
    },
    event: { on: () => () => {} },
  } as never)
  const serverSpy = spyOn(serverContext, "useServer").mockReturnValue({
    projects: {
      last: () => "",
      list: () => [{ worktree: "/tmp/old-a" }, { worktree: "/tmp/old-b" }],
      touch: () => {},
      lastSelection: () => undefined,
    },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({} as never)
  const languageSpy = spyOn(languageContext, "useLanguage").mockReturnValue({ t: (key: string) => key } as never)
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(MakeSidebarV2, {}), container)
  try {
    await Bun.sleep(0)
    expect(imports).toEqual([{ source: "server.projects.v3", paths: ["/tmp/old-a", "/tmp/old-b"] }])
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
    try {
      languageSpy.mockRestore()
    } catch {}
  }
})

test("V2 sidebar scopes project, draft, and group reads to insight", async () => {
  const draftScopes: string[] = []
  const summaryScopes: string[] = []
  const sessionUpdates: Array<{ id: string; scope: string }> = []
  const store = {
    bootstrap: () => bootstrap,
    ready: () => true,
    error: () => undefined,
    enabled: (scope: string) => scope === "insight",
    projectByPath: () => undefined,
    activity: () => ({ items: [], projects: [] }),
    expandedProject: (id: string) => id === "p1",
    setProjectExpanded: () => {},
    collapseAllProjects: () => {},
    expandedGroup: () => false,
    setGroupExpanded: () => {},
    recentProjects: () => [],
    markProjectRecent: () => {},
    summary: (projectId: string, scope?: string) => {
      if (scope) summaryScopes.push(scope)
      return projectId === "p1" ? { data: summary, loading: false } : undefined
    },
    loadSummary: async () => {},
    loadMoreGroups: async () => {},
    loadMoreSessions: async () => {},
    groupSessions: () => undefined,
    loadGroupSessions: async () => {},
    loadMoreGroupSessions: async () => {},
    locateSession: async () => undefined,
    search: async () => ({ items: [], nextCursor: undefined }),
    moveSessionToGroup: async () => {},
    renameGroup: async () => {},
    dissolveGroup: async () => {},
    updateSession: async (id: string, input: { scope?: string }) => {
      if (input.scope) sessionUpdates.push({ id, scope: input.scope })
      return session(id)
    },
    reorderSessions: async () => ({ sessionIds: [] }),
    archivedSessions: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    createGroup: async () => group,
    reorderGroups: async () => ({ ids: [] }),
    reorderGroupSessions: async () => ({ sessionIds: [] }),
    reorderProjects: async () => ({}),
    listDrafts: async (input: { scope?: string }) => {
      if (input.scope) draftScopes.push(input.scope)
      return { items: [], nextCursor: undefined, total: 0 }
    },
    draftVersion: () => 0,
    importDraft: async () => undefined,
    invalidate: () => {},
    handleEvent: () => {},
    removeProject: async (id: string) => project(id, "/tmp/removed"),
    restoreProject: async (id: string) => project(id, "/tmp/restored"),
    removedProjects: async () => [],
    probeProject: async () => ({ available: true }),
    relocateProject: async (id: string, path: string) => project(id, path),
    refreshBootstrap: async () => {},
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(
    store as unknown as ReturnType<typeof sidebarContext.useGlobalSidebar>,
  )
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: { setNewConversation: () => {} },
    onboarding: { show: () => false },
  } as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue((() => {}) as never)
  const locationSpy = spyOn(router, "useLocation").mockReturnValue({ pathname: "/insight" } as never)
  const dialogSpy = spyOn(dialogContext, "useDialog").mockReturnValue({
    active: undefined,
    show: () => {},
    close: () => {},
  } as never)
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
    createClient: () => {
      throw new Error("Insight V2 sidebar must not create a directory-scoped client")
    },
    event: { on: () => () => {} },
  } as never)
  const serverSpy = spyOn(serverContext, "useServer").mockReturnValue({
    projects: { last: () => "", list: () => [], touch: () => {}, lastSelection: () => undefined },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({} as never)
  const languageSpy = spyOn(languageContext, "useLanguage").mockReturnValue({ t: (key: string) => key } as never)
  const globalSyncSpy = spyOn(globalSyncContext, "useGlobalSync").mockReturnValue({
    data: { path: { home: "/tmp", config: "" } },
    child: () => [{ session_status: {} }, () => {}],
  } as never)
  const paramsSpy = spyOn(router, "useParams").mockReturnValue({} as never)
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () => createComponent(MakeSidebarV2, { scope: "insight" as const, routeBase: "/insight" }),
    container,
  )
  try {
    await Bun.sleep(0)
    expect(container.textContent).toContain("p1")
    expect(summaryScopes.length).toBeGreaterThan(0)
    expect(summaryScopes.every((scope) => scope === "insight")).toBe(true)
    expect(draftScopes.length).toBeGreaterThanOrEqual(2)
    expect(draftScopes.every((scope) => scope === "insight")).toBe(true)
    expect(container.textContent).toContain("记忆")
    container.querySelector<HTMLButtonElement>('[data-session-id="s1"] [aria-label="会话操作"]')!.click()
    await Bun.sleep(0)
    const pin = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "置顶",
    )
    pin!.click()
    await Bun.sleep(0)
    expect(sessionUpdates[0]).toEqual({ id: "s1", scope: "insight" })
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
    try {
      globalSyncSpy.mockRestore()
      paramsSpy.mockRestore()
      languageSpy.mockRestore()
    } catch {}
  }
})


test("V2 no-session Make and Insight use the V1 main pages", async () => {
  const source = await Bun.file(new URL("../../octo.tsx", import.meta.url)).text()
  expect(source).not.toContain("MakeV2NewPage")
  expect(source).not.toContain("InsightV2NewPage")
})

test("T61: A→B→A locate responses resolve out of order and only the latest route expands", async () => {
  const [pathname, setPathname] = createSignal("/make/A")
  const [expandedProjects, setExpandedProjects] = createSignal<Set<string>>(new Set())
  const [expandedGroups, setExpandedGroups] = createSignal<Set<string>>(new Set())
  const locateCalls: string[] = []
  const gates: Array<{ id: string; resolve: (value: unknown) => void }> = []
  const summaryCalls: string[] = []
  const groupLoadCalls: string[] = []
  const store = {
    bootstrap: () => bootstrap,
    ready: () => true,
    error: () => undefined,
    enabled: (scope: string) => scope === "make",
    projectByPath: () => undefined,
    activity: () => ({ items: [], projects: [] }),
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
    summary: () => undefined,
    loadSummary: async (projectId: string) => {
      summaryCalls.push(projectId)
    },
    loadMoreGroups: async () => {},
    loadMoreSessions: async () => {},
    groupSessions: () => undefined,
    loadGroupSessions: async (groupId: string) => {
      groupLoadCalls.push(groupId)
    },
    loadMoreGroupSessions: async () => {},
    locateSession: (id: string) => {
      locateCalls.push(id)
      return new Promise((resolve) => {
        gates.push({ id, resolve })
      })
    },
    search: async () => ({ items: [], nextCursor: undefined }),
    moveSessionToGroup: async () => {},
    renameGroup: async () => {},
    dissolveGroup: async () => {},
    updateSession: async () => session("s1"),
    reorderSessions: async () => ({ sessionIds: [] }),
    archivedSessions: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    createGroup: async () => group,
    reorderGroups: async () => ({ ids: [] }),
    reorderGroupSessions: async () => ({ sessionIds: [] }),
    reorderProjects: async () => ({}),
    listDrafts: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    draftVersion: () => 0,
    importDraft: async () => undefined,
    invalidate: () => {},
    handleEvent: () => {},
    removeProject: async (id: string) => project(id, "/tmp/removed"),
    restoreProject: async (id: string) => project(id, "/tmp/restored"),
    removedProjects: async () => [],
    probeProject: async () => ({ available: true }),
    relocateProject: async (id: string, path: string) => project(id, path),
    refreshBootstrap: async () => {},
    importLegacyProjectOrder: async () => ({ source: "server.projects.v3", skipped: true, imported: 0, created: 0, missing: [] }),
    retryMigration: async () => ({ state: "done" }),
    viewRevision: () => 0,
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(
    store as unknown as ReturnType<typeof sidebarContext.useGlobalSidebar>,
  )
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: { setNewConversation: () => {} },
    onboarding: { show: () => false },
  } as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue((() => {}) as never)
  const locationSpy = spyOn(router, "useLocation").mockReturnValue({
    get pathname() {
      return pathname()
    },
  } as never)
  const dialogSpy = spyOn(dialogContext, "useDialog").mockReturnValue({
    active: undefined,
    show: () => {},
    close: () => {},
  } as never)
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
    createClient: () => {
      throw new Error("locate must not create a directory-scoped client")
    },
    event: { on: () => () => {} },
  } as never)
  const serverSpy = spyOn(serverContext, "useServer").mockReturnValue({
    projects: { last: () => "", list: () => [], touch: () => {}, lastSelection: () => undefined },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({} as never)
  const languageSpy = spyOn(languageContext, "useLanguage").mockReturnValue({ t: (key: string) => key } as never)
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(MakeSidebarV2, {}), container)
  try {
    await Bun.sleep(0)
    expect(locateCalls).toEqual(["A"])

    setPathname("/make/B")
    await Bun.sleep(0)
    expect(locateCalls).toEqual(["A", "B"])

    setPathname("/make/A")
    await Bun.sleep(0)
    expect(locateCalls).toEqual(["A", "B", "A"])

    // Resolve B, then the old A, then the latest A. Only the last response may
    // expand its project/group or load its summary.
    gates.find((gate) => gate.id === "B")!.resolve({
      project: project("pB", "/tmp/b"),
      session: session("B"),
      group: { ...group, id: "gB", projectId: "pB" },
      section: "group",
    })
    await Bun.sleep(0)
    gates.find((gate) => gate.id === "A")!.resolve({
      project: project("pA-old", "/tmp/a-old"),
      session: session("A"),
      group: { ...group, id: "gA-old", projectId: "pA-old" },
      section: "group",
    })
    await Bun.sleep(0)
    const latestA = gates.filter((gate) => gate.id === "A").at(-1)!
    latestA.resolve({
      project: project("pA-new", "/tmp/a-new"),
      session: session("A"),
      group: { ...group, id: "gA-new", projectId: "pA-new" },
      section: "group",
    })
    await Bun.sleep(0)
    await Bun.sleep(0)

    expect(expandedProjects()).toEqual(new Set(["pA-new"]))
    expect(expandedGroups()).toEqual(new Set(["gA-new"]))
    expect(summaryCalls.every((id) => id === "pA-new")).toBe(true)
    expect(summaryCalls.length).toBeGreaterThan(0)
    expect(groupLoadCalls).toEqual(["gA-new"])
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
    try {
      languageSpy.mockRestore()
    } catch {}
  }
})

function mountLocatingSidebar() {
  const [pathname, setPathname] = createSignal("/make/A")
  const [expandedProjects, setExpandedProjects] = createSignal<Set<string>>(new Set())
  const [expandedGroups, setExpandedGroups] = createSignal<Set<string>>(new Set())
  const locateCalls: string[] = []
  const gates: Array<{
    id: string
    resolve: (value: unknown) => void
    reject: (reason?: unknown) => void
  }> = []
  const summaryCalls: string[] = []
  const groupLoadCalls: string[] = []
  const store = {
    bootstrap: () => bootstrap,
    ready: () => true,
    error: () => undefined,
    enabled: (scope: string) => scope === "make",
    projectByPath: () => undefined,
    activity: () => ({ items: [], projects: [] }),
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
    summary: () => undefined,
    loadSummary: async (projectId: string) => {
      summaryCalls.push(projectId)
    },
    loadMoreGroups: async () => {},
    loadMoreSessions: async () => {},
    groupSessions: () => undefined,
    loadGroupSessions: async (groupId: string) => {
      groupLoadCalls.push(groupId)
    },
    loadMoreGroupSessions: async () => {},
    locateSession: (id: string) => {
      locateCalls.push(id)
      return new Promise((resolve, reject) => {
        gates.push({ id, resolve, reject })
      })
    },
    search: async () => ({ items: [], nextCursor: undefined }),
    moveSessionToGroup: async () => {},
    renameGroup: async () => {},
    dissolveGroup: async () => {},
    updateSession: async () => session("s1"),
    reorderSessions: async () => ({ sessionIds: [] }),
    archivedSessions: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    createGroup: async () => group,
    reorderGroups: async () => ({ ids: [] }),
    reorderGroupSessions: async () => ({ sessionIds: [] }),
    reorderProjects: async () => ({}),
    listDrafts: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    draftVersion: () => 0,
    importDraft: async () => undefined,
    invalidate: () => {},
    handleEvent: () => {},
    removeProject: async (id: string) => project(id, "/tmp/removed"),
    restoreProject: async (id: string) => project(id, "/tmp/restored"),
    removedProjects: async () => [],
    probeProject: async () => ({ available: true }),
    relocateProject: async (id: string, path: string) => project(id, path),
    refreshBootstrap: async () => {},
    importLegacyProjectOrder: async () => ({ source: "server.projects.v3", skipped: true, imported: 0, created: 0, missing: [] }),
    retryMigration: async () => ({ state: "done" }),
    viewRevision: () => 0,
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(
    store as unknown as ReturnType<typeof sidebarContext.useGlobalSidebar>,
  )
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: { setNewConversation: () => {} },
    onboarding: { show: () => false },
  } as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue((() => {}) as never)
  const locationSpy = spyOn(router, "useLocation").mockReturnValue({
    get pathname() {
      return pathname()
    },
  } as never)
  const dialogSpy = spyOn(dialogContext, "useDialog").mockReturnValue({
    active: undefined,
    show: () => {},
    close: () => {},
  } as never)
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
    createClient: () => {
      throw new Error("locate must not create a directory-scoped client")
    },
    event: { on: () => () => {} },
  } as never)
  const serverSpy = spyOn(serverContext, "useServer").mockReturnValue({
    projects: { last: () => "", list: () => [], touch: () => {}, lastSelection: () => undefined },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({} as never)
  const languageSpy = spyOn(languageContext, "useLanguage").mockReturnValue({ t: (key: string) => key } as never)
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(MakeSidebarV2, {}), container)
  return {
    setPathname,
    expandedProjects,
    expandedGroups,
    locateCalls,
    gates,
    summaryCalls,
    groupLoadCalls,
    cleanup() {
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
      try {
        languageSpy.mockRestore()
      } catch {}
    },
  }
}

test("T70: A→B→A→B rapid switching keeps B locatable and expands it", async () => {
  const h = mountLocatingSidebar()
  try {
    await Bun.sleep(0)
    expect(h.locateCalls).toEqual(["A"])
    h.gates[0]!.resolve({
      project: project("pA", "/tmp/a"),
      session: session("A"),
      group: { ...group, id: "gA", projectId: "pA" },
      section: "group",
    })
    await Bun.sleep(0)
    await Bun.sleep(0)
    expect(h.expandedProjects().has("pA")).toBe(true)

    h.setPathname("/make/B")
    await Bun.sleep(0)
    expect(h.locateCalls).toEqual(["A", "B"])
    const firstB = h.gates[1]!

    h.setPathname("/make/A")
    await Bun.sleep(0)
    expect(h.locateCalls).toEqual(["A", "B"])

    h.setPathname("/make/B")
    await Bun.sleep(0)
    expect(h.locateCalls).toEqual(["A", "B", "B"])
    const secondB = h.gates[2]!

    firstB.resolve({
      project: project("pB-old", "/tmp/b-old"),
      session: session("B"),
      group: { ...group, id: "gB-old", projectId: "pB-old" },
      section: "group",
    })
    await Bun.sleep(0)
    expect(h.expandedProjects().has("pB-old")).toBe(false)

    secondB.resolve({
      project: project("pB", "/tmp/b"),
      session: session("B"),
      group: { ...group, id: "gB", projectId: "pB" },
      section: "group",
    })
    await Bun.sleep(0)
    await Bun.sleep(0)
    expect(h.expandedProjects().has("pB")).toBe(true)
    expect(h.expandedGroups().has("gB")).toBe(true)
    expect(h.summaryCalls.includes("pB")).toBe(true)
    expect(h.summaryCalls.includes("pB-old")).toBe(false)
    expect(h.groupLoadCalls).toContain("gB")
    expect(h.groupLoadCalls).not.toContain("gB-old")
  } finally {
    h.cleanup()
  }
})

test("T71: a failed locate can be retried after re-entering the same session", async () => {
  const h = mountLocatingSidebar()
  try {
    await Bun.sleep(0)
    expect(h.locateCalls).toEqual(["A"])
    h.gates[0]!.reject(new Error("locate failed"))
    await Bun.sleep(0)

    h.setPathname("/make/B")
    await Bun.sleep(0)
    expect(h.locateCalls).toEqual(["A", "B"])
    const failedB = h.gates[1]!

    h.setPathname("/make/A")
    await Bun.sleep(0)
    expect(h.locateCalls).toEqual(["A", "B", "A"])
    const retryA = h.gates[2]!

    failedB.resolve(undefined)
    await Bun.sleep(0)
    retryA.resolve({
      project: project("pA", "/tmp/a"),
      session: session("A"),
      group: { ...group, id: "gA", projectId: "pA" },
      section: "group",
    })
    await Bun.sleep(0)
    await Bun.sleep(0)
    expect(h.expandedProjects().has("pA")).toBe(true)
    expect(h.expandedGroups().has("gA")).toBe(true)
    expect(h.summaryCalls.includes("pA")).toBe(true)
  } finally {
    h.cleanup()
  }
})
