import { describe, expect, test } from "bun:test"
import type { useGlobalSDK } from "./global-sdk"
import { createGlobalSidebarStore } from "./global-sidebar-store"

const project = (id: string, path: string, kind: "default" | "linked" = "linked") => ({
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

const group = (id: string, name: string) => ({
  id,
  projectId: "p1",
  scope: "make" as const,
  name,
  position: 0,
  sessionCount: 1,
  draftCount: 0,
  timeCreated: 1,
  timeUpdated: 1,
})

const session = (id: string, groupId?: string) => ({
  id,
  projectId: "p1",
  groupId,
  scope: "make" as const,
  section: "recent" as const,
  title: id,
  directory: "/tmp/a",
  pinned: false,
  sortOrder: 0,
  scheduled: false,
  archived: false,
  timeCreated: 1,
  timeUpdated: 1,
})

const bootstrap = {
  enabledScopes: ["make" as const],
  defaultProject: project("default", "/home", "default"),
  projects: [project("p1", "/tmp/a"), project("p2", "/tmp/b")],
  conflicts: { count: 0 },
  migration: { state: "done" as const },
  version: "1",
}

const summary = {
  project: project("p1", "/tmp/a"),
  groups: { items: [group("g1", "Group One")], nextCursor: "group-next", total: 2 },
  groupCount: 2,
  draftCount: 0,
  pinned: { items: [], nextCursor: undefined, total: 0 },
  scheduled: { items: [], nextCursor: undefined, total: 0 },
  recent: { items: [session("s1")], nextCursor: "recent-next", total: 2 },
  activity: { running: 0, pending: 0 },
}

function fake(response: { summary?: typeof summary; bootstrap?: typeof bootstrap }) {
  const calls: Array<{ name: string; args?: unknown }> = []
  let instanceCalls = 0
  let bootstrapCalls = 0
  const groupSessionPages = [
    { items: [session("gs1", "g1")], nextCursor: "group-session-next", total: 2 },
    { items: [session("gs2", "g1")], nextCursor: undefined, total: 2 },
  ]
  const groupPage = { items: [group("g2", "Group Two")], nextCursor: undefined, total: 2 }
  const sessionPage = { items: [session("s2")], nextCursor: undefined, total: 2 }
  const sdk = {
    client: {
      global: {
        sidebar: {
          bootstrap: async () => {
            bootstrapCalls += 1
            calls.push({ name: "bootstrap" })
            return { data: response.bootstrap ?? bootstrap }
          },
          projects: {
            summary: async (args: unknown) => {
              calls.push({ name: "summary", args })
              return { data: response.summary ?? summary }
            },
            groups: async (args: unknown) => {
              calls.push({ name: "groups", args })
              return { data: groupPage }
            },
            sessions: async (args: unknown) => {
              calls.push({ name: "sessions", args })
              return { data: sessionPage }
            },
          },
          groups: {
            sessions: async (args: { cursor?: string }) => {
              calls.push({ name: "groupSessions", args })
              return { data: groupSessionPages[args.cursor ? 1 : 0] }
            },
          },
          sessions: {
            locate: async (args: unknown) => {
              calls.push({ name: "locate", args })
              return { data: { project: project("p1", "/tmp/a"), session: session("s1", "g1"), section: "group" } }
            },
          },
        },
      },
      createClient: () => {
        instanceCalls += 1
        throw new Error("store must not create a directory-scoped client")
      },
    },
    event: { listen: () => () => {} },
  } as unknown as ReturnType<typeof useGlobalSDK>
  return {
    sdk,
    calls,
    counts: () => ({ instanceCalls, bootstrapCalls }),
  }
}

describe("global sidebar store", () => {
  test("loads bootstrap once, enables scopes, and resolves projects by path", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    expect(store.ready()).toBe(false)
    await store.refreshBootstrap()
    expect(store.ready()).toBe(true)
    expect(store.enabled("make")).toBe(true)
    expect(store.enabled("insight")).toBe(false)
    expect(store.projectByPath("/tmp/a")?.id).toBe("p1")
    expect(store.projectByPath("/missing")).toBeUndefined()
    expect(harness.counts()).toEqual({ instanceCalls: 0, bootstrapCalls: 1 })
  })

  test("deduplicates summary requests and caches a successful response", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await Promise.all([store.loadSummary("p1", "make"), store.loadSummary("p1", "make")])
    expect(harness.calls.filter((call) => call.name === "summary")).toHaveLength(1)
    expect(store.summary("p1", "make")?.data?.groups.items.map((item) => item.id)).toEqual(["g1"])
    await store.loadSummary("p1", "make")
    expect(harness.calls.filter((call) => call.name === "summary")).toHaveLength(1)
  })

  test("appends group and session pages and tracks totals", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await store.loadSummary("p1", "make")
    await store.loadMoreGroups("p1", "make")
    expect(store.summary("p1", "make")?.data?.groups.items.map((item) => item.id)).toEqual(["g1", "g2"])
    expect(store.summary("p1", "make")?.data?.groups.nextCursor).toBeUndefined()
    await store.loadMoreSessions("p1", "make", "recent")
    expect(store.summary("p1", "make")?.data?.recent.items.map((item) => item.id)).toEqual(["s1", "s2"])
    expect(store.summary("p1", "make")?.data?.recent.nextCursor).toBeUndefined()
    const sessionCall = harness.calls.find((call) => call.name === "sessions")
    expect(sessionCall?.args).toMatchObject({ projectId: "p1", scope: "make", section: "recent", cursor: "recent-next" })
    expect(harness.counts().instanceCalls).toBe(0)
  })

  test("loads group sessions first page and appends the next page", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await store.loadGroupSessions("g1", "make")
    expect(store.groupSessions("g1", "make")?.data?.items.map((item) => item.id)).toEqual(["gs1"])
    await store.loadMoreGroupSessions("g1", "make")
    expect(store.groupSessions("g1", "make")?.data?.items.map((item) => item.id)).toEqual(["gs1", "gs2"])
    expect(store.groupSessions("g1", "make")?.data?.nextCursor).toBeUndefined()
    const calls = harness.calls.filter((call) => call.name === "groupSessions")
    expect(calls.map((call) => (call.args as { limit?: string }).limit)).toEqual(["5", "20"])
  })

  test("locates a session and handles invalidation and global sidebar events", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await store.refreshBootstrap()
    const located = await store.locateSession("s1", "make")
    expect(located?.session.groupId).toBe("g1")
    await store.loadSummary("p1", "make")
    expect(store.summary("p1", "make")?.data).toBeDefined()
    store.invalidate("p1")
    expect(store.summary("p1", "make")).toBeUndefined()
    await store.loadSummary("p1", "make")
    store.handleEvent({ type: "sidebar.group.changed", properties: { projectId: "p1", scope: "make" } })
    await Bun.sleep(1)
    expect(harness.calls.filter((call) => call.name === "summary").length).toBeGreaterThanOrEqual(3)
    store.handleEvent({ type: "sidebar.project.changed", properties: { projectId: "p1" } })
    await Bun.sleep(1)
    expect(harness.counts().bootstrapCalls).toBeGreaterThanOrEqual(2)
    expect(harness.counts().instanceCalls).toBe(0)
  })

  test("does not treat an empty bootstrap response as ready data", async () => {
    const harness = fake({})
    harness.sdk.client.global.sidebar.bootstrap = (async () => ({ data: undefined })) as never
    const store = createGlobalSidebarStore(harness.sdk)
    await store.refreshBootstrap()
    expect(store.ready()).toBe(true)
    expect(store.error()).toContain("empty")
    expect(store.bootstrap()).toBeUndefined()
  })
})
