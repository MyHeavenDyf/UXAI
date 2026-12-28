import { describe, expect, test } from "bun:test"
import type { OpencodeClient, Path, Project, ProviderListResponse } from "@opencode-ai/sdk/v2/client"
import { QueryClient } from "@tanstack/solid-query"
import { createStore } from "solid-js/store"
import { bootstrapDirectory, insertMissingSession, isBootstrapRecent, mergeSessionStatusSnapshot } from "./bootstrap"
import type { State, VcsCache } from "./types"

describe("global sync bootstrap", () => {
  test("treats initial and active bootstrap windows as recent", () => {
    expect(isBootstrapRecent({ booting: false, bootedAt: 0, now: 10_000 })).toBe(true)
    expect(isBootstrapRecent({ booting: true, bootedAt: 1_000, now: 10_000 })).toBe(true)
    expect(isBootstrapRecent({ booting: false, bootedAt: 9_000, now: 10_000 })).toBe(true)
    expect(isBootstrapRecent({ booting: false, bootedAt: 1_000, now: 10_000 })).toBe(false)
  })

  test("does not overwrite a status changed while the snapshot request was in flight", () => {
    expect(
      mergeSessionStatusSnapshot({
        before: {},
        current: { ses_new: { type: "busy" } },
        incoming: { ses_new: { type: "idle" }, ses_existing: { type: "busy" } },
      }),
    ).toEqual({
      ses_new: { type: "busy" },
      ses_existing: { type: "busy" },
    })
  })

  test("does not overwrite an existing busy status with an older idle snapshot", () => {
    expect(
      mergeSessionStatusSnapshot({
        before: { ses_new: JSON.stringify({ type: "busy" }) },
        current: { ses_new: { type: "busy" } },
        incoming: { ses_new: { type: "idle" } },
      }),
    ).toEqual({ ses_new: { type: "busy" } })
  })

  test("trustIncoming drops a stale local busy when the server snapshot says idle (SSE 重连恢复)", () => {
    expect(
      mergeSessionStatusSnapshot({
        before: { ses_stale: JSON.stringify({ type: "busy" }) },
        current: { ses_stale: { type: "busy" } },
        incoming: {},
        trustIncoming: true,
      }),
    ).toEqual({})
  })

  test("trustIncoming drops a stale local busy against an explicit idle snapshot", () => {
    expect(
      mergeSessionStatusSnapshot({
        before: { ses_stale: JSON.stringify({ type: "busy" }) },
        current: { ses_stale: { type: "busy" } },
        incoming: { ses_stale: { type: "idle" } },
        trustIncoming: true,
      }),
    ).toEqual({ ses_stale: { type: "idle" } })
  })

  test("trustIncoming keeps locally-changed statuses and server-side busy sessions", () => {
    expect(
      mergeSessionStatusSnapshot({
        // ses_event: 请求在途期间收到事件(busy) — 本地比快照新,保留
        before: {},
        current: { ses_event: { type: "busy" } },
        incoming: { ses_event: { type: "idle" }, ses_live: { type: "busy" } },
        trustIncoming: true,
      }),
    ).toEqual({ ses_live: { type: "busy" }, ses_event: { type: "busy" } })
  })

  test("waits for directory requests before completing", async () => {
    const directory = "/tmp/octo-bootstrap-test"
    const provider = { all: [], connected: [], default: {} } as ProviderListResponse
    const path = { directory } as Path
    const project = { id: "project", worktree: directory } as Project
    const [store, setStore] = createStore<State>({
      status: "loading",
      agent: [],
      command: [],
      project: "",
      projectMeta: undefined,
      icon: undefined,
      provider_ready: true,
      provider,
      config: {},
      path,
      session: [],
      sessionTotal: 0,
      session_status: {},
      session_diff: {},
      todo: {},
      permission: {},
      question: {},
      mcp_ready: true,
      mcp: {},
      lsp_ready: true,
      lsp: [],
      vcs: undefined,
      limit: 5,
      message: {},
      part: {},
    })
    const [vcs, setVcs] = createStore({ value: undefined })
    const sdk = {
      app: { agents: async () => ({ data: [] }) },
      config: { get: async () => ({ data: {} }) },
      session: { status: async () => ({ data: {} }) },
      vcs: { get: async () => ({ data: undefined }) },
      command: { list: async () => ({ data: [] }) },
      permission: { list: async () => ({ data: [] }) },
      question: { list: async () => ({ data: [] }) },
      mcp: { status: async () => ({ data: {} }) },
      provider: { list: async () => ({ data: provider }) },
    } as unknown as OpencodeClient
    let release = () => {}
    const sessions = new Promise<void>((resolve) => {
      release = resolve
    })
    let completed = false
    const bootstrap = bootstrapDirectory({
      directory,
      sdk,
      store,
      setStore,
      vcsCache: { store: vcs, setStore: setVcs, ready: () => true } as VcsCache,
      loadSessions: () => sessions,
      fetchSessionMeta: async () => undefined,
      translate: (key) => key,
      global: { config: { permission: "allow" }, path, project: [project], provider },
      queryClient: new QueryClient(),
    }).then(() => {
      completed = true
    })

    expect(store.config.permission).toBe("allow")
    expect(store.configStatus).toBeUndefined()
    await Bun.sleep(75)
    expect(completed).toBe(false)
    expect(store.status).toBe("partial")
    expect(store.sessionStatusReady).toBe(true)

    release()
    await bootstrap
    expect(completed).toBe(true)
    expect(store.status).toBe("complete")
    expect(store.configStatus).toBe("ready")
    expect(store.config.permission).toBeUndefined()
  })

  const makeState = (path: Path): State => ({
    status: "loading",
    agent: [],
    command: [],
    project: "",
    projectMeta: undefined,
    icon: undefined,
    provider_ready: true,
    provider: { all: [], connected: [], default: {} } as ProviderListResponse,
    config: {},
    path,
    session: [],
    sessionTotal: 0,
    session_status: {},
    session_diff: {},
    todo: {},
    permission: {},
    question: {},
    mcp_ready: true,
    mcp: {},
    lsp_ready: true,
    lsp: [],
    vcs: undefined,
    limit: 5,
    message: {},
    part: {},
  })

  test("metadata inserts preserve ID order and never replace newer SSE data", () => {
    const [store, setStore] = createStore<State>(makeState({ directory: "/repo" } as Path))
    for (const id of ["c", "a", "b"]) insertMissingSession(setStore, { id, title: "new" } as State["session"][number])
    insertMissingSession(setStore, { id: "b", title: "old" } as State["session"][number])
    expect(store.session.map((item) => item.id)).toEqual(["a", "b", "c"])
    expect(store.session[1].title).toBe("new")
  })

  test.each(["success", "reject", "error", "race", "invalid", "late-config", "late-ask", "late-failure"])("recovers pending asks on list %s", async (mode) => {
    const directory = "/tmp/octo-bootstrap-perm"
    const path = { directory } as Path
    const project = { id: "project", worktree: directory } as Project
    const [store, setStore] = createStore<State>(makeState(path))
    const [vcs, setVcs] = createStore({ value: undefined })
    const entry = {
      id: "per_001",
      sessionID: "ses_perm",
      permission: "edit",
      patterns: ["foo.ts"],
      metadata: {},
      always: [],
    }
    const newer = { ...entry, id: "per_002" }
    const config = Promise.withResolvers<void>()
    const late = mode.startsWith("late-")
    if (mode !== "success" && !late) setStore("permission", entry.sessionID, [entry])
    const sdk = {
      app: { agents: async () => ({ data: [] }) },
      config: { get: async () => {
        if (!late) return { data: {} }
        await config.promise
        if (mode === "late-failure") throw new Error("config unavailable")
        return { data: { permission: mode === "late-ask" ? "ask" : "allow" } }
      } },
      session: {
        status: async () => ({ data: {} }),
        get: async () => ({ data: { id: "ses_perm" } }),
      },
      vcs: { get: async () => ({ data: undefined }) },
      command: { list: async () => ({ data: [] }) },
      permission: {
        list: async () => {
          if (mode === "race") setStore("permission", entry.sessionID, [newer])
          if (mode === "invalid") return { data: [null] }
          if (mode === "reject") throw new Error("unavailable")
          if (mode === "error") return { error: "Forbidden", response: { status: 403 } }
          return { data: [entry] }
        },
      },
      question: { list: async () => ({ data: [] }) },
      mcp: { status: async () => ({ data: {} }) },
      provider: { list: async () => ({ data: { all: [], connected: [], default: {} } }) },
    } as unknown as OpencodeClient
    const loaded: Array<{ directory: string; permissions: unknown[] }> = []
    const lookups: string[] = []

    await bootstrapDirectory({
      directory,
      sdk,
      store,
      setStore,
      vcsCache: { store: vcs, setStore: setVcs, ready: () => true } as VcsCache,
      loadSessions: () => Promise.resolve(),
      fetchSessionMeta: async (_, id) => {
        lookups.push(id)
        return undefined
      },
      translate: (key) => key,
      global: { config: {}, path, project: [project], provider: store.provider },
      queryClient: new QueryClient(),
      onPermissionsLoaded: (directory, permissions) => {
        loaded.push({ directory, permissions: permissions.slice() })
        config.resolve()
      },
    })

    expect(lookups).toEqual([])
    const expected = mode === "race" ? newer : entry
    if (late) {
      expect(loaded).toHaveLength(2)
      expect(loaded[1]).toEqual({ directory, permissions: [entry] })
      expect(store.configStatus).toBe(mode === "late-failure" ? "failed" : "ready")
      return
    }
    expect(loaded.length).toBeGreaterThan(0)
    for (const snapshot of loaded) expect(snapshot).toEqual({ directory, permissions: [expected] })
    expect(store.session).toHaveLength(0)
    expect(store.permission["ses_perm"]).toEqual([expected])
  })

  test("rechecks pending asks when a failed config later loads", async () => {
    const directory = "/tmp/octo-bootstrap-perm-recover"
    const path = { directory } as Path
    const project = { id: "project", worktree: directory } as Project
    const [store, setStore] = createStore<State>(makeState(path))
    const [vcs, setVcs] = createStore({ value: undefined })
    const entry = {
      id: "per_001",
      sessionID: "ses_perm",
      permission: "edit",
      patterns: ["foo.ts"],
      metadata: {},
      always: [],
    }
    setStore("configStatus", "failed")
    setStore("permission", entry.sessionID, [entry])
    const sdk = {
      app: { agents: async () => ({ data: [] }) },
      config: { get: async () => ({ data: { permission: "allow" } }) },
      session: { status: async () => ({ data: {} }) },
      vcs: { get: async () => ({ data: undefined }) },
      command: { list: async () => ({ data: [] }) },
      permission: { list: async () => ({ data: [entry] }) },
      question: { list: async () => ({ data: [] }) },
      mcp: { status: async () => ({ data: {} }) },
      provider: { list: async () => ({ data: { all: [], connected: [], default: {} } }) },
    } as unknown as OpencodeClient
    const loaded: Array<{ directory: string; permissions: unknown[] }> = []

    await bootstrapDirectory({
      directory,
      sdk,
      store,
      setStore,
      vcsCache: { store: vcs, setStore: setVcs, ready: () => true } as VcsCache,
      loadSessions: () => Promise.resolve(),
      fetchSessionMeta: async () => undefined,
      translate: (key) => key,
      global: { config: {}, path, project: [project], provider: store.provider },
      queryClient: new QueryClient(),
      onPermissionsLoaded: (target, permissions) => {
        loaded.push({ directory: target, permissions: permissions.slice() })
      },
    })

    expect(store.configStatus).toBe("ready")
    expect(loaded).toHaveLength(2)
    for (const snapshot of loaded) expect(snapshot).toEqual({ directory, permissions: [entry] })
    expect(store.permission["ses_perm"]).toEqual([entry])
  })
})
