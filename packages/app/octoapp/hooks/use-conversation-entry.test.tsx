import { beforeEach, expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { SidebarProject } from "@opencode-ai/sdk/v2/client"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "conversation-entry-dom",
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

const { useConversationEntry } = await import("./use-conversation-entry")
const router = await import("@solidjs/router")
const sidebarContext = await import("@/context/global-sidebar")
const layoutContext = await import("@/context/layout")
const serverContext = await import("@/context/server")
const { clearConversationIntent, currentConversationIntent, resetConversationIntents } = await import("@/utils/conversation-intent")
const { consumePendingGroup } = await import("@/context/pending-group")
const { readLastDraftId } = await import("@/utils/draft-storage")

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

const projects = [project("p-a", "/tmp/a"), project("p-b", "/tmp/b"), project("p-c", "/tmp/c")]
const bootstrap = {
  enabledScopes: ["make"],
  defaultProject: project("default", "/home", "default"),
  projects,
  conflicts: { count: 0 },
  migration: { state: "done" },
  version: "1",
}

beforeEach(() => {
  resetConversationIntents()
  localStorage.clear()
})

function setup(
  scope: "make" | "insight" = "make",
  options?: { bootstrap?: typeof bootstrap | undefined; lastDirectory?: string },
) {
  const navigateCalls: string[] = []
  const touchCalls: string[] = []
  const recentCalls: string[] = []
  const newConversationCalls: Array<[string, boolean]> = []
  let lastDirectory = options?.lastDirectory ?? "/tmp/a"
  const activeBootstrap = options && "bootstrap" in options ? options.bootstrap : bootstrap
  const activeProjects = activeBootstrap
    ? [activeBootstrap.defaultProject, ...activeBootstrap.projects].filter(
        (item): item is SidebarProject => !!item,
      )
    : []

  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue({
    bootstrap: () => activeBootstrap,
    projectByPath: (path: string) => activeProjects.find((item) => item.path === path),
    markProjectRecent: (id: string) => recentCalls.push(id),
  } as never)
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: {
      setNewConversation: (scope: string, value: boolean) => newConversationCalls.push([scope, value]),
    },
  } as never)
  const serverSpy = spyOn(serverContext, "useServer").mockReturnValue({
    projects: {
      last: () => lastDirectory,
      touch: (directory: string) => touchCalls.push(directory),
    },
  } as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue(((to: string) => navigateCalls.push(to)) as never)

  function Harness() {
    const routeBase = scope === "insight" ? "/insight" : "/make"
    const entry = useConversationEntry(scope, routeBase)
    const button = (id: string, label: string, onClick: () => void) => {
      const element = document.createElement("button")
      element.id = id
      element.textContent = label
      element.addEventListener("click", onClick)
      return element
    }
    return [
      button("new-current", "current", () => entry.startNewCurrent()),
      button("new-a", "a", () => entry.startNew({ projectId: "p-a", directory: "/tmp/a" })),
      button("new-b", "b", () => entry.startNew({ projectId: "p-b", directory: "/tmp/b" })),
      button("new-c", "c", () => entry.startNew({ projectId: "p-c", directory: "/tmp/c" })),
      button("new-group", "group", () =>
        entry.startNew({ projectId: "p-a", directory: "/tmp/a", groupId: "g1" }),
      ),
      button("open-draft", "draft", () =>
        entry.openDraft({ id: "d1", projectId: "p-a", groupId: "g1" }),
      ),
      button("open-session-draft", "session draft", () =>
        entry.openDraft({ id: "d1", projectId: "p-a", groupId: "g1", sessionId: "ses-1" }),
      ),
    ]
  }

  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(Harness, {}), container)
  const click = (id: string) => container.querySelector<HTMLButtonElement>(`#${id}`)!.click()
  const restore = () => {
    dispose()
    container.remove()
    sidebarSpy.mockRestore()
    layoutSpy.mockRestore()
    serverSpy.mockRestore()
    navigateSpy.mockRestore()
  }
  return { click, restore, navigateCalls, touchCalls, recentCalls, newConversationCalls, setLast: (value: string) => { lastDirectory = value } }
}

test("T28: group new resolves the target project/group before navigating", () => {
  const h = setup()
  try {
    h.setLast("/tmp/b")
    h.click("new-group")
    const intent = currentConversationIntent("make")
    expect(intent).toMatchObject({ mode: "new", projectId: "p-a", directory: "/tmp/a", groupId: "g1" })
    expect(intent?.draftId).toBeTruthy()
    expect(h.navigateCalls.at(-1)).toBe(`/make?draft=${encodeURIComponent(intent!.draftId!)}&groupId=g1`)
    expect(h.touchCalls).toEqual(["/tmp/a"])
    expect(h.newConversationCalls.at(-1)).toEqual(["make", true])
    expect(consumePendingGroup("make", "/tmp/a", [{ id: "g1" } as never])).toBe("g1")
  } finally {
    h.restore()
  }
})

test("T29: project-root new clears a previous group pending entry", () => {
  const h = setup()
  try {
    h.click("new-group")
    expect(consumePendingGroup("make", "/tmp/a", [{ id: "g1" } as never])).toBe("g1")
    h.click("new-a")
    expect(currentConversationIntent("make")?.groupId).toBeUndefined()
    expect(consumePendingGroup("make", "/tmp/a", [{ id: "g1" } as never])).toBeNull()
  } finally {
    h.restore()
  }
})

test("T30: an explicit new entry marks newConversation even when the project has history", () => {
  const h = setup()
  try {
    h.click("new-current")
    expect(currentConversationIntent("make")).toMatchObject({ mode: "new", projectId: "p-a", directory: "/tmp/a" })
    expect(h.newConversationCalls.at(-1)).toEqual(["make", true])
  } finally {
    h.restore()
  }
})

test("T35: V1 make and insight explicit entries mark newConversation without V2", () => {
  for (const [scope, tab] of [["make", "make"], ["insight", "cowork"]] as const) {
    const h = setup(scope)
    try {
      h.click("new-current")
      expect(h.newConversationCalls.at(-1)).toEqual([tab, true])
      expect(currentConversationIntent(scope)?.mode).toBe("new")
    } finally {
      h.restore()
    }
  }
})

test("T37: only the last of rapid A/B/C new entries remains current", () => {
  const h = setup()
  try {
    h.click("new-a")
    h.click("new-b")
    h.click("new-c")
    const intent = currentConversationIntent("make")
    expect(intent).toMatchObject({ mode: "new", projectId: "p-c", directory: "/tmp/c" })
    expect(h.navigateCalls.at(-1)).toBe(`/make?draft=${encodeURIComponent(intent!.draftId!)}`)
    expect(h.touchCalls.at(-1)).toBe("/tmp/c")
  } finally {
    h.restore()
  }
})

test("T37: a stale route cannot clear the newest explicit intent", () => {
  const h = setup()
  try {
    h.click("new-a")
    const stale = currentConversationIntent("make")!
    h.click("new-c")
    const newest = currentConversationIntent("make")!
    clearConversationIntent("make", stale.seq)
    expect(currentConversationIntent("make")).toEqual(newest)
  } finally {
    h.restore()
  }
})

test("T38: two new entries in the same project get independent draft ids", () => {
  const h = setup()
  try {
    h.click("new-a")
    const first = currentConversationIntent("make")?.draftId
    h.click("new-a")
    const second = currentConversationIntent("make")?.draftId
    expect(first).toBeTruthy()
    expect(second).toBeTruthy()
    expect(first).not.toBe(second)
    expect(h.navigateCalls.at(-2)).toContain(`draft=${encodeURIComponent(first!)}`)
    expect(h.navigateCalls.at(-1)).toContain(`draft=${encodeURIComponent(second!)}`)
    expect(readLastDraftId("make", "/tmp/a")).toBe(second)
  } finally {
    h.restore()
  }
})

test("draft entries keep exact draft identity and route through the session when owned", () => {
  const h = setup()
  try {
    h.click("open-draft")
    expect(h.navigateCalls.at(-1)).toBe("/make?draft=d1")
    expect(currentConversationIntent("make")).toMatchObject({
      mode: "draft",
      projectId: "p-a",
      directory: "/tmp/a",
      groupId: "g1",
      draftId: "d1",
    })
    h.click("open-session-draft")
    expect(h.navigateCalls.at(-1)).toBe("/make/ses-1?draft=d1")
  } finally {
    h.restore()
  }
})

test("insight new entry uses the cowork restore flag and the insight route", () => {
  const h = setup("insight")
  try {
    h.click("new-a")
    expect(currentConversationIntent("insight")).toMatchObject({
      mode: "new",
      projectId: "p-a",
      directory: "/tmp/a",
    })
    expect(h.newConversationCalls.at(-1)).toEqual(["cowork", true])
    expect(h.navigateCalls.at(-1)).toMatch(/^\/insight\?draft=/)
  } finally {
    h.restore()
  }
})

test("T49: a directory that matches no project does not fall back to the default workspace", () => {
  const h = setup("make", { lastDirectory: "/tmp/legacy" })
  try {
    h.click("new-current")
    const intent = currentConversationIntent("make")
    expect(intent).toMatchObject({ mode: "new", directory: "/tmp/legacy" })
    expect(intent?.projectId).toBeUndefined()
    expect(h.touchCalls).toEqual(["/tmp/legacy"])
    expect(h.navigateCalls.at(-1)).toContain("draft=")
  } finally {
    h.restore()
  }
})

test("T49: an unhydrated project index preserves the current directory", () => {
  const h = setup("make", { bootstrap: undefined, lastDirectory: "/tmp/legacy" })
  try {
    h.click("new-current")
    const intent = currentConversationIntent("make")
    expect(intent).toMatchObject({ mode: "new", directory: "/tmp/legacy" })
    expect(intent?.projectId).toBeUndefined()
  } finally {
    h.restore()
  }
})

test("T50: V1 compatibility keeps the legacy directory when V2 is disabled for the scope", () => {
  const h = setup("insight", { lastDirectory: "/tmp/legacy" })
  try {
    h.click("new-current")
    expect(currentConversationIntent("insight")).toMatchObject({
      mode: "new",
      directory: "/tmp/legacy",
    })
    expect(currentConversationIntent("insight")?.projectId).toBeUndefined()
  } finally {
    h.restore()
  }
})

test("T51: 50 projects x repeated new entries keep unique drafts without default fallback", () => {
  const manyProjects = Array.from({ length: 50 }, (_, index) => project(`p-${index}`, `/tmp/p-${index}`))
  const h = setup("make", {
    bootstrap: { ...bootstrap, projects: manyProjects },
    lastDirectory: "/tmp/p-0",
  })
  try {
    const draftIds = new Set<string>()
    for (let index = 0; index < 100; index += 1) {
      const directory = `/tmp/p-${index % 50}`
      h.setLast(directory)
      h.click("new-current")
      const intent = currentConversationIntent("make")
      expect(intent?.directory).toBe(directory)
      draftIds.add(intent?.draftId ?? "")
    }
    expect(draftIds.size).toBe(100)
  } finally {
    h.restore()
  }
})
