import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import type {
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
  const navigateCalls: string[] = []
  const navigate = (to: string) => {
    navigateCalls.push(to)
  }
  let loadSummaryCalls = 0
  let loadGroupCalls = 0
  const store = {
    bootstrap: () => bootstrap,
    ready: () => true,
    error: () => undefined,
    enabled: (scope: string) => scope === "make",
    projectByPath: () => undefined,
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
    projects: { last: () => "", touch: () => {} },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({
    openDirectoryPickerDialog: async () => null,
  } as never)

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

    container.querySelector<HTMLButtonElement>('[data-sidebar-project="p1"] [aria-label="在该项目新建会话"]')!.click()
    expect(navigateCalls.at(-1)).toBe("/make?projectId=p1")

    const groupButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("Group One"),
    )
    groupButton!.click()
    await Bun.sleep(0)
    expect(loadGroupCalls).toBe(1)
    expect(container.textContent).toContain("gs1")
    container.querySelector<HTMLButtonElement>('[aria-label="在分组新建会话"]')!.click()
    expect(navigateCalls.at(-1)).toBe("/make?projectId=p1&groupId=g1")

    const sessionButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "s1",
    )
    sessionButton!.click()
    expect(navigateCalls.at(-1)).toBe("/make/s1")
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
