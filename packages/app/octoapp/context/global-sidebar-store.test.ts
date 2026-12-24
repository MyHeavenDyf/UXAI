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
            associate: async (args: { path: string }) => {
              calls.push({ name: "associate", args })
              return { data: { status: "created", project: project("p3", args.path) } }
            },
            update: async (args: unknown) => {
              calls.push({ name: "update", args })
              return { data: project("p1", "/tmp/a") }
            },
            reorder: async (args: { zone: "pinned" | "normal"; ids: string[] }) => {
              calls.push({ name: "reorder", args })
              return { data: { zone: args.zone, ids: args.ids } }
            },
            remove: async (args: unknown) => {
              calls.push({ name: "remove", args })
              return { data: project("p1", "/tmp/a") }
            },
            restore: async (args: unknown) => {
              calls.push({ name: "restore", args })
              return { data: project("p1", "/tmp/a") }
            },
            removed: async () => {
              calls.push({ name: "removed" })
              return { data: [{ ...project("p2", "/tmp/b"), hiddenAt: 1 }] }
            },
            probe: async (args: unknown) => {
              calls.push({ name: "probe", args })
              return { data: { available: true } }
            },
            relocate: async (args: { id: string; path: string }) => {
              calls.push({ name: "relocate", args })
              return { data: project(args.id, args.path) }
            },
          },
          groups: {
            create: async (args: unknown) => {
              calls.push({ name: "group-create", args })
              return { data: { id: "g3", projectId: "p1", scope: "make", name: "New", position: 2, sessionCount: 0, draftCount: 0, timeCreated: 1, timeUpdated: 1 } }
            },
            rename: async (args: unknown) => {
              calls.push({ name: "group-rename", args })
              return { data: { id: "g1", projectId: "p1", scope: "make", name: "Renamed" } }
            },
            dissolve: async (args: unknown) => {
              calls.push({ name: "group-dissolve", args })
              return { data: { groupId: "g1", sessionIds: [], draftIds: [] } }
            },
            reorder: async (args: unknown) => {
              calls.push({ name: "group-reorder", args })
              return { data: { ids: ["g2", "g1"] } }
            },
            reorderSessions: async (args: unknown) => {
              calls.push({ name: "group-reorder-sessions", args })
              return { data: { sessionIds: ["s2", "s1"] } }
            },
            sessions: async (args: { cursor?: string }) => {
              calls.push({ name: "groupSessions", args })
              return { data: groupSessionPages[args.cursor ? 1 : 0] }
            },
          },
          drafts: {
            import: async (args: unknown) => {
              calls.push({ name: "draft-import", args })
              return { data: { id: "d1" } }
            },
            save: async (args: { id: string; scope: string }) => {
              calls.push({ name: "draft-save", args })
              return {
                data: {
                  id: args.id,
                  scope: args.scope,
                  previewText: "draft",
                  contentVersion: 1,
                  revision: 2,
                  nonEmpty: true,
                  timeCreated: 1,
                  timeUpdated: 1,
                  content: { text: "draft", files: [] },
                  attachments: [],
                },
              }
            },
            get: async (args: { id: string }) => {
              calls.push({ name: "draft-get", args })
              return { data: { id: args.id, scope: "make", previewText: "draft", revision: 1 } }
            },
            list: async (args: unknown) => {
              calls.push({ name: "draft-list", args })
              return { data: { items: [], nextCursor: undefined, total: 0 } }
            },
            delete: async (args: unknown) => {
              calls.push({ name: "draft-delete", args })
              return { data: { id: "d1" } }
            },
            consume: async (args: unknown) => {
              calls.push({ name: "draft-consume", args })
              return { data: { draft: undefined } }
            },
            attachments: {
              add: async (args: { id: string; source: string }) => {
                calls.push({ name: "draft-attachment-add", args })
                return {
                  data: {
                    id: "att1",
                    position: 0,
                    filename: "a.txt",
                    mime: "text/plain",
                    size: 1,
                    kind: "file",
                    source: args.source,
                    createdAt: 1,
                  },
                }
              },
              remove: async (args: unknown) => {
                calls.push({ name: "draft-attachment-remove", args })
                return { data: { id: "att1", position: 0, filename: "a.txt", size: 1, source: "local", createdAt: 1 } }
              },
            },
          },
          submissions: {
            get: async (args: { id: string }) => {
              calls.push({ name: "submission-get", args })
              return {
                data: {
                  id: args.id,
                  scope: "make",
                  sidebarProjectId: "p1",
                  directory: "/tmp/a",
                  state: "session_created",
                  requestHash: "hash",
                  timeCreated: 1,
                  timeUpdated: 1,
                },
              }
            },
            abandon: async (args: { id: string }) => {
              calls.push({ name: "submission-abandon", args })
              return {
                data: {
                  id: args.id,
                  scope: "make",
                  sidebarProjectId: "p1",
                  directory: "/tmp/a",
                  state: "aborted",
                  requestHash: "hash",
                  timeCreated: 1,
                  timeUpdated: 2,
                },
              }
            },
          },
          search: async (args: unknown) => {
            calls.push({ name: "search", args })
            return { data: { items: [], nextCursor: undefined } }
          },
          activity: async (args: { scope: string }) => {
            calls.push({ name: "activity", args })
            return {
              data:
                args.scope === "insight"
                  ? {
                      items: [
                        {
                          sessionId: "ses-running",
                          projectId: "p1",
                          scope: "insight",
                          title: "Running task",
                          directory: "/tmp/a",
                          state: "running",
                          kind: "status",
                          requestIDs: [],
                        },
                      ],
                      projects: [{ projectId: "p1", running: 1, pending: 0 }],
                    }
                  : {
                      items: [
                        {
                          sessionId: "ses-pending",
                          projectId: "p1",
                          scope: "make",
                          title: "Pending task",
                          directory: "/tmp/a",
                          state: "pending",
                          kind: "permission",
                          requestIDs: ["req-1"],
                        },
                      ],
                      projects: [{ projectId: "p1", running: 0, pending: 1 }],
                    },
            }
          },
          sessions: {
            group: async (args: { sessionId: string; groupId: string | null }) => {
              calls.push({ name: "session-group", args })
              return { data: { sessionId: args.sessionId, groupId: args.groupId } }
            },
            locate: async (args: unknown) => {
              calls.push({ name: "locate", args })
              return { data: { project: project("p1", "/tmp/a"), session: session("s1", "g1"), section: "group" } }
            },
            update: async (args: { sessionId: string; pinned?: boolean; sortOrder?: number; archived?: boolean }) => {
              calls.push({ name: "session-update", args })
              return {
                data: {
                  ...session(args.sessionId),
                  pinned: args.pinned ?? false,
                  sortOrder: args.sortOrder ?? 0,
                  archived: args.archived ?? false,
                },
              }
            },
            reorder: async (args: { sessionIds: string[] }) => {
              calls.push({ name: "session-reorder", args })
              return { data: { sessionIds: args.sessionIds } }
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
    expect(store.draftVersion()).toBe(1)
    store.handleEvent({ type: "sidebar.draft.changed", properties: { projectId: "p1", scope: "make" } })
    expect(store.draftVersion()).toBe(2)
    expect(harness.calls.filter((call) => call.name === "summary").length).toBeGreaterThanOrEqual(3)
    store.handleEvent({ type: "sidebar.project.changed", properties: { projectId: "p1" } })
    await Bun.sleep(1)
    expect(harness.counts().bootstrapCalls).toBeGreaterThanOrEqual(2)
    expect(harness.counts().instanceCalls).toBe(0)
  })

  test("mutates projects through the global API and refreshes the bootstrap index", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await store.refreshBootstrap()
    const associated = await store.associateProject("/tmp/new-project")
    expect(associated.status).toBe("created")
    expect(harness.calls.find((call) => call.name === "associate")?.args).toMatchObject({ path: "/tmp/new-project" })
    await store.updateProject("p1", { displayName: "Renamed", pinned: true })
    expect(harness.calls.find((call) => call.name === "update")?.args).toMatchObject({
      id: "p1",
      displayName: "Renamed",
      pinned: true,
    })
    await store.reorderProjects("pinned", ["p1"])
    expect(harness.calls.find((call) => call.name === "reorder")?.args).toMatchObject({
      zone: "pinned",
      ids: ["p1"],
    })
    await store.removeProject("p1")
    await store.restoreProject("p1")
    expect(harness.calls.filter((call) => call.name === "bootstrap").length).toBeGreaterThanOrEqual(6)
    expect(harness.counts().instanceCalls).toBe(0)
  })

  test("uses the global draft and submission APIs without a directory client", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    const saved = await store.saveDraft("d1", {
      scope: "make",
      projectId: "p1",
      content: { text: "draft", files: [] },
      previewText: "draft",
    })
    expect(saved.revision).toBe(2)
    expect((await store.getDraft("d1")).id).toBe("d1")
    expect((await store.listDrafts({ scope: "make", projectId: "p1" })).items).toEqual([])
    await store.importDraft({
      legacyKey: "octo:make:prompt:legacy",
      scope: "make",
      content: { text: "legacy", files: [] },
    })
    expect(harness.calls.some((call) => call.name === "draft-import")).toBe(true)
    const attachment = await store.addDraftAttachment("d1", { source: "local", path: "/tmp/a.txt" })
    expect(attachment.id).toBe("att1")
    await store.removeDraftAttachment("d1", "att1")
    await store.consumeDraft("d1", { revision: 1 })
    const submission = await store.getSubmission("sub1")
    expect(submission.state).toBe("session_created")
    expect((await store.abandonSubmission("sub1")).state).toBe("aborted")
    expect(harness.calls.some((call) => call.name === "draft-save")).toBe(true)
    expect(harness.calls.some((call) => call.name === "draft-attachment-add")).toBe(true)
    expect(harness.calls.some((call) => call.name === "submission-abandon")).toBe(true)
    expect(harness.counts().instanceCalls).toBe(0)
  })

  test("routes group and session mapping mutations through the shared store", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await store.refreshBootstrap()
    await store.createGroup("p1", "make", "New")
    await store.renameGroup("p1", "g1", "make", "Renamed")
    await store.dissolveGroup("p1", "g1", "make")
    await store.reorderGroups("p1", "make", ["g2", "g1"])
    await store.moveSessionToGroup("p1", "make", "s1", "g2")
    await store.reorderGroupSessions("p1", "make", "g1", ["s2", "s1"])
    expect(harness.calls.find((call) => call.name === "group-create")?.args).toMatchObject({
      projectId: "p1",
      scope: "make",
      name: "New",
    })
    expect(harness.calls.find((call) => call.name === "group-rename")?.args).toMatchObject({
      id: "g1",
      projectId: "p1",
      scope: "make",
      name: "Renamed",
    })
    expect(harness.calls.find((call) => call.name === "group-dissolve")?.args).toMatchObject({
      id: "g1",
      projectId: "p1",
      scope: "make",
    })
    expect(harness.calls.find((call) => call.name === "session-group")?.args).toMatchObject({
      sessionId: "s1",
      projectId: "p1",
      scope: "make",
      groupId: "g2",
    })
    expect(harness.calls.find((call) => call.name === "group-reorder-sessions")?.args).toMatchObject({
      id: "g1",
      projectId: "p1",
      scope: "make",
      sessionIds: ["s2", "s1"],
    })
    expect(store.draftVersion()).toBe(1)
    expect(store.summary("p1", "make")?.data).toBeDefined()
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

  test("aggregates activity across enabled scopes and refreshes on events", async () => {
    const harness = fake({
      bootstrap: {
        ...bootstrap,
        enabledScopes: ["make", "insight"],
      } as never,
    })
    const store = createGlobalSidebarStore(harness.sdk)
    await store.refreshBootstrap()
    await store.refreshActivity()
    expect(store.activity().items.map((item) => item.sessionId)).toEqual(["ses-pending", "ses-running"])
    expect(store.activity().items.find((item) => item.sessionId === "ses-running")?.title).toBe("Running task")
    expect(store.activity().projects.find((item) => item.projectId === "p1")).toEqual({
      projectId: "p1",
      running: 1,
      pending: 1,
    })
    const activityCalls = harness.calls.filter((call) => call.name === "activity").length
    expect(activityCalls).toBe(2)
    store.handleEvent({ type: "permission.asked" })
    await Bun.sleep(150)
    expect(harness.calls.filter((call) => call.name === "activity").length).toBeGreaterThan(activityCalls)
  })

  test("lists removed projects, probes paths, and relocates with bootstrap refresh", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    const removed = await store.removedProjects()
    expect(removed.map((item) => item.id)).toEqual(["p2"])
    await expect(store.probeProject("p1")).resolves.toEqual({ available: true })
    const relocated = await store.relocateProject("p1", "/tmp/c")
    expect(relocated.path).toBe("/tmp/c")
    expect(harness.calls.some((call) => call.name === "removed")).toBe(true)
    expect(harness.calls.find((call) => call.name === "probe")?.args).toEqual({ id: "p1" })
    expect(harness.calls.find((call) => call.name === "relocate")?.args).toEqual({ id: "p1", path: "/tmp/c" })
    expect(harness.counts().instanceCalls).toBe(0)
  })

  test("forwards archived title search filters to the global API", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    const result = await store.search({
      scope: "make",
      q: "Old",
      type: "session",
      includeArchived: true,
      limit: 50,
    })
    expect(result).toEqual({ items: [], nextCursor: undefined })
    expect(harness.calls.find((call) => call.name === "search")?.args).toMatchObject({
      scope: "make",
      q: "Old",
      type: "session",
      includeArchived: "true",
      limit: "50",
    })
    expect(harness.counts().instanceCalls).toBe(0)
  })
  test("evicts inactive summary and group caches while keeping expanded entries", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await store.refreshBootstrap()
    await store.refreshActivity()
    store.handleEvent({ type: "sidebar.draft.changed", properties: { projectId: "p1", scope: "make" } })
    await Bun.sleep(1)
    expect(store.activity().items).toHaveLength(1)
    expect(store.draftVersion()).toBe(1)
    harness.calls.length = 0
    const ids = Array.from({ length: 50 }, (_, index) => `lp-${index}`)
    store.setActiveProjects(ids)
    await Promise.all(ids.map((id) => store.loadSummary(id, "make")))
    expect(harness.calls.filter((call) => call.name === "summary")).toHaveLength(50)
    store.setActiveProjects([])
    expect(store.summary("lp-0", "make")).toBeUndefined()
    expect(store.summary("lp-49", "make")?.data).toBeDefined()

    const groups = Array.from({ length: 50 }, (_, index) => `lg-${index}`)
    store.setActiveGroups(groups)
    await Promise.all(groups.map((id) => store.loadGroupSessions(id, "make")))
    store.setActiveGroups([])
    expect(store.groupSessions("lg-0", "make")).toBeUndefined()
    expect(store.groupSessions("lg-49", "make")?.data).toBeDefined()
    expect(store.activity().items).toHaveLength(1)
    expect(store.draftVersion()).toBe(1)
    expect(harness.counts().instanceCalls).toBe(0)
  })

  test("ignores an invalidated summary response", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    const original = harness.sdk.client.global.sidebar.projects.summary
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let first = true
    harness.sdk.client.global.sidebar.projects.summary = (async (args: unknown) => {
      if (first) {
        first = false
        await gate
        return { data: summary }
      }
      return original(args as never)
    }) as never
    const pending = store.loadSummary("p1", "make")
    store.invalidate("p1")
    release!()
    await pending
    expect(store.summary("p1", "make")).toBeUndefined()
    await store.loadSummary("p1", "make")
    expect(store.summary("p1", "make")?.data).toBeDefined()
  })

  test("evicts inactive summaries when the item budget is exceeded", async () => {
    const sessions = Array.from({ length: 600 }, (_, index) => session(`big-${index}`))
    const big = {
      ...summary,
      recent: { items: sessions, nextCursor: "big-next", total: sessions.length },
    }
    const harness = fake({ summary: big })
    const store = createGlobalSidebarStore(harness.sdk)
    await store.loadSummary("big-1", "make")
    await store.loadSummary("big-2", "make")
    expect(store.summary("big-1", "make")).toBeUndefined()
    expect(store.summary("big-2", "make")?.data).toBeDefined()
  })

  test("merges in-flight bootstrap, search, and reconnect reconciliation", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await Promise.all([store.refreshBootstrap(), store.refreshBootstrap()])
    expect(harness.counts().bootstrapCalls).toBe(1)

    let searchCalls = 0
    let releaseSearch: (() => void) | undefined
    const searchGate = new Promise<void>((resolve) => {
      releaseSearch = resolve
    })
    harness.sdk.client.global.sidebar.search = (async () => {
      searchCalls += 1
      await searchGate
      return { data: { items: [], nextCursor: undefined } }
    }) as never
    const firstSearch = store.search({ scope: "make", q: "x", type: "session" })
    const secondSearch = store.search({ scope: "make", q: "x", type: "session" })
    releaseSearch!()
    await Promise.all([firstSearch, secondSearch])
    expect(searchCalls).toBe(1)

    store.setActiveProjects(["p1"])
    await store.loadSummary("p1", "make")
    await store.loadSummary("p2", "make")
    harness.calls.length = 0
    store.handleEvent({ type: "server.connected", properties: { resumed: false } })
    await Bun.sleep(250)
    expect(harness.calls.some((call) => call.name === "bootstrap")).toBe(true)
    expect(harness.calls.some((call) => call.name === "activity")).toBe(true)
    expect(harness.calls.some((call) => call.name === "summary")).toBe(true)
    expect(store.summary("p2", "make")?.stale).toBe(true)
    await store.loadSummary("p2", "make")
    expect(store.summary("p2", "make")?.stale).toBe(false)
  })

  test("invalidates only source and target group caches on mapping changes", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    harness.sdk.client.global.sidebar.groups.sessions = (async (args: { groupId: string }) => {
      return {
        data: {
          group: { ...group("group-" + args.groupId, "Group " + args.groupId), id: args.groupId },
          items: [session("gs-" + args.groupId, args.groupId)],
          nextCursor: undefined,
          total: 1,
        },
      }
    }) as never
    await store.loadGroupSessions("g1", "make")
    await store.loadGroupSessions("g2", "make")
    await store.loadGroupSessions("g3", "make")
    expect(store.groupSessions("g3", "make")?.data).toBeDefined()

    await store.moveSessionToGroup("p1", "make", "gs-g1", "g2")
    expect(store.groupSessions("g1", "make")).toBeUndefined()
    expect(store.groupSessions("g2", "make")).toBeUndefined()
    expect(store.groupSessions("g3", "make")).toBeDefined()

    await store.loadGroupSessions("g1", "make")
    await store.loadGroupSessions("g2", "make")
    await store.loadGroupSessions("g3", "make")
    store.handleEvent({
      type: "sidebar.mapping.changed",
      properties: { projectId: "p1", scope: "make", sessionId: "gs-g1", groupId: "g2" },
    })
    await Bun.sleep(1)
    expect(store.groupSessions("g1", "make")).toBeUndefined()
    expect(store.groupSessions("g2", "make")).toBeUndefined()
    expect(store.groupSessions("g3", "make")).toBeDefined()
    expect(store.summary("p1", "make")?.data).toBeDefined()
  })

  test("merges concurrent activity requests", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await store.refreshBootstrap()
    const original = harness.sdk.client.global.sidebar.activity
    let calls = 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    harness.sdk.client.global.sidebar.activity = (async (args: { scope: string }) => {
      calls += 1
      await gate
      return original(args)
    }) as never
    const first = store.refreshActivity()
    const second = store.refreshActivity()
    release!()
    await Promise.all([first, second])
    expect(calls).toBe(1)
    expect(store.activity().items).toHaveLength(1)
  })

  test("limits background summary requests to two", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    let active = 0
    let maximum = 0
    harness.sdk.client.global.sidebar.projects.summary = (async () => {
      active += 1
      maximum = Math.max(maximum, active)
      await Bun.sleep(5)
      active -= 1
      return { data: summary }
    }) as never
    await Promise.all(Array.from({ length: 20 }, (_, index) => store.loadSummary(`limit-${index}`, "make")))
    expect(maximum).toBe(2)
    expect(active).toBe(0)
  })

  test("uses the shared two-request cap for load-more and group-session reads", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    const projects = Array.from({ length: 20 }, (_, index) => `cap-${index}`)
    await Promise.all(projects.map((id) => store.loadSummary(id, "make")))
    let active = 0
    let maximum = 0
    harness.sdk.client.global.sidebar.projects.groups = (async () => {
      active += 1
      maximum = Math.max(maximum, active)
      await Bun.sleep(5)
      active -= 1
      return { data: { items: [group("g2", "Group 2")], nextCursor: undefined, total: 2 } }
    }) as never
    await Promise.all(projects.map((id) => store.loadMoreGroups(id, "make")))
    expect(maximum).toBe(2)

    let groupActive = 0
    let groupMaximum = 0
    harness.sdk.client.global.sidebar.groups.sessions = (async () => {
      groupActive += 1
      groupMaximum = Math.max(groupMaximum, groupActive)
      await Bun.sleep(5)
      groupActive -= 1
      return { data: { group: group("g1", "Group 1"), items: [session("gs1", "g1")], nextCursor: "group-session-next", total: 2 } }
    }) as never
    await Promise.all(
      Array.from({ length: 20 }, (_, index) => store.loadGroupSessions(`cap-group-${index}`, "make")),
    )
    expect(groupMaximum).toBe(2)
  })

  test("coalesces forced summary refreshes while one is already in flight", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    let calls = 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    harness.sdk.client.global.sidebar.projects.summary = (async () => {
      calls += 1
      if (calls === 1) await gate
      return { data: summary }
    }) as never
    const first = store.loadSummary("p1", "make")
    const queuedOne = store.loadSummary("p1", "make", true)
    const queuedTwo = store.loadSummary("p1", "make", true)
    release!()
    await Promise.all([first, queuedOne, queuedTwo])
    await Bun.sleep(10)
    expect(calls).toBe(2)
  })

  test("ignores a stale session load-more after a summary refresh", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await store.loadSummary("p1", "make")
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    harness.sdk.client.global.sidebar.projects.sessions = (async () => {
      await gate
      return { data: { items: [session("s2")], nextCursor: undefined, total: 2 } }
    }) as never
    const page = store.loadMoreSessions("p1", "make", "recent")
    const refresh = store.loadSummary("p1", "make", true)
    release!()
    await Promise.all([page, refresh])
    expect(store.summary("p1", "make")?.data?.recent.items.map((item) => item.id)).toEqual(["s1"])
    expect(store.summary("p1", "make")?.loadingMore).toBe(false)
  })

  test("ignores stale load-more responses after invalidation", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await store.loadSummary("p1", "make")
    await store.loadGroupSessions("g1", "make")
    let releaseGroups: (() => void) | undefined
    const groupGate = new Promise<void>((resolve) => {
      releaseGroups = resolve
    })
    harness.sdk.client.global.sidebar.projects.groups = (async () => {
      await groupGate
      return { data: { items: [group("g2", "Group 2")], nextCursor: undefined, total: 2 } }
    }) as never
    const groupPage = store.loadMoreGroups("p1", "make")
    store.invalidate("p1")
    releaseGroups!()
    await groupPage
    expect(store.summary("p1", "make")).toBeUndefined()

    await store.loadGroupSessions("g1", "make")
    let releaseSessions: (() => void) | undefined
    const sessionGate = new Promise<void>((resolve) => {
      releaseSessions = resolve
    })
    harness.sdk.client.global.sidebar.groups.sessions = (async () => {
      await sessionGate
      return { data: { group: group("g1", "Group 1"), items: [session("gs2")], nextCursor: undefined, total: 2 } }
    }) as never
    const sessionPage = store.loadMoreGroupSessions("g1", "make")
    store.invalidate("p1")
    expect(store.groupSessions("g1", "make")).toBeUndefined()
    releaseSessions!()
    await sessionPage
    expect(store.groupSessions("g1", "make")).toBeUndefined()
  })

  test("clears group caches on project and full invalidation", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await store.loadGroupSessions("g1", "make")
    expect(store.groupSessions("g1", "make")?.data).toBeDefined()
    store.invalidate("p1")
    expect(store.groupSessions("g1", "make")).toBeUndefined()
    await store.loadGroupSessions("g1", "make")
    store.invalidate()
    expect(store.groupSessions("g1", "make")).toBeUndefined()
  })

  test("updates sessions, reorders sections, and lists archived sessions", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    const pinned = await store.updateSession("s1", {
      scope: "make",
      projectId: "p1",
      pinned: true,
      sortOrder: 2,
    })
    expect(pinned.pinned).toBe(true)
    expect(pinned.sortOrder).toBe(2)
    const reordered = await store.reorderSessions({
      scope: "make",
      projectId: "p1",
      section: "recent",
      sessionIds: ["s2", "s1"],
    })
    expect(reordered.sessionIds).toEqual(["s2", "s1"])
    const archived = await store.updateSession("s1", {
      scope: "make",
      projectId: "p1",
      archived: true,
    })
    expect(archived.archived).toBe(true)
    const list = await store.archivedSessions({ scope: "make", projectId: "p1" })
    expect(list.items.map((item) => item.id)).toEqual(["s2"])
    expect(harness.calls.find((call) => call.name === "session-update")?.args).toMatchObject({
      sessionId: "s1",
      scope: "make",
      projectId: "p1",
      pinned: true,
      sortOrder: 2,
    })
    expect(harness.calls.find((call) => call.name === "session-reorder")?.args).toEqual({
      scope: "make",
      projectId: "p1",
      section: "recent",
      sessionIds: ["s2", "s1"],
    })
    expect(
      harness.calls.filter((call) => call.name === "sessions").some((call) => {
        return (call.args as { section?: string }).section === "archived"
      }),
    ).toBe(true)
    expect(harness.counts().instanceCalls).toBe(0)
  })

  test("routes sidebar session changes to summary and group caches", async () => {
    const harness = fake({})
    const store = createGlobalSidebarStore(harness.sdk)
    await store.loadSummary("p1", "make")
    await store.loadGroupSessions("g1", "make")
    store.handleEvent({
      type: "sidebar.session.changed",
      properties: { projectId: "p1", scope: "make", sessionId: "gs1" },
    })
    await Bun.sleep(1)
    expect(store.groupSessions("g1", "make")).toBeUndefined()
    expect(store.summary("p1", "make")?.data).toBeDefined()
    expect(harness.counts().instanceCalls).toBe(0)
  })

  test("T60: coalesces in-flight locateSession requests per service instance", async () => {
    let locateCalls = 0
    let failNext = false
    const gates: Array<{
      resolve: (value: unknown) => void
      reject: (reason?: unknown) => void
    }> = []
    const sdk = {
      client: {
        global: {
          sidebar: {
            sessions: {
              locate: () => {
                locateCalls += 1
                const shouldFail = failNext
                failNext = false
                return new Promise((resolve, reject) => {
                  gates.push({ resolve, reject })
                  if (shouldFail) reject(new Error("locate failed"))
                })
              },
            },
          },
        },
      },
    }
    const storeA = createGlobalSidebarStore(sdk as never)
    const storeB = createGlobalSidebarStore(sdk as never)
    const located = { project: project("p1", "/tmp/a"), session: session("s1", "g1"), section: "group" as const }

    const p1 = storeA.locateSession("s1", "make")
    const p2 = storeA.locateSession("s1", "make")
    const p3 = storeB.locateSession("s1", "make")
    const p4 = storeA.locateSession("s1", "insight")
    expect(locateCalls).toBe(2)
    gates[0]!.resolve({ data: located })
    gates[1]!.resolve({ data: located })
    expect(await Promise.all([p1, p2, p3, p4])).toEqual([located, located, located, located])

    // In-flight records are released after settlement: a new call requests again.
    const p5 = storeA.locateSession("s1", "make")
    expect(locateCalls).toBe(3)
    gates[2]!.resolve({ data: located })
    expect(await p5).toEqual(located)

    // A failed request also releases its in-flight record.
    failNext = true
    const p6 = storeA.locateSession("s1", "make")
    expect(await p6).toBeUndefined()
    const p7 = storeA.locateSession("s1", "make")
    expect(locateCalls).toBe(5)
    gates[4]!.resolve({ data: located })
    expect(await p7).toEqual(located)
  })

})
