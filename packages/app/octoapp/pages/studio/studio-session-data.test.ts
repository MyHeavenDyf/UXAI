import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import type { Event, Part } from "@opencode-ai/sdk/v2/client"
import { createStudioSessionData, isStudioSnapshotCancelled } from "./studio-session-data"

function setup(sessionID: string | null = "A") {
  const reads: {
    kind: "get" | "messages"
    sessionID: string
    signal: AbortSignal
    result: ReturnType<typeof Promise.withResolvers<{ data: unknown }>>
  }[] = []
  const event = createGlobalEmitter<{ [key: string]: Event }>()
  const read = (kind: "get" | "messages") => (input: { sessionID: string }, options: { signal: AbortSignal }) => {
    const result = Promise.withResolvers<{ data: unknown }>()
    reads.push({ kind, sessionID: input.sessionID, signal: options.signal, result })
    // Deliberately ignore abort: the hook must reject stale work even on such transports.
    return result.promise
  }
  const sdk = { event, client: { session: { get: read("get"), messages: read("messages") } } } as unknown as Parameters<
    typeof createStudioSessionData
  >[0]["globalSDK"]
  return createRoot((dispose) => {
    const [state, setState] = createStore({ sessionID: sessionID ?? undefined, scope: "account-A" })
    const data = createStudioSessionData({ sessionID: () => state.sessionID, scope: () => state.scope, globalSDK: sdk })
    return { data, state, setState, reads, event, dispose }
  })
}

function finish(page: ReturnType<typeof setup>, offset = 0, text = "正文") {
  const sessionID = page.reads[offset].sessionID
  page.reads[offset].result.resolve({ data: { id: sessionID, agent: "octo_studio" } })
  page.reads[offset + 1].result.resolve({
    data: [
      {
        info: { id: `user-${sessionID}`, sessionID, role: "user", time: { created: 1 } },
        parts: [{ id: `part-${sessionID}`, sessionID, messageID: `user-${sessionID}`, type: "text", text }],
      },
    ],
  })
}

test("starts both reads immediately, reuses ordinary reads and commits only validated complete snapshots", async () => {
  const page = setup()
  try {
    expect(page.reads.map((read) => read.kind)).toEqual(["get", "messages"])
    const first = page.data.loadSessionMessages("A", { reason: "visit" })
    expect(page.data.loadSessionMessages("A", { reason: "sync" })).toBe(first)
    expect(page.reads).toHaveLength(2)
    page.reads[1].result.resolve({ data: [] })
    await Bun.sleep(0)
    expect(page.data.dataStore.message.A).toBeUndefined()
    expect(page.data.snapshotReady()).toBe(false)
    expect(page.data.hasLoadedSnapshot()).toBe(false)
    page.reads[0].result.resolve({ data: { id: "A", agent: "octo_studio" } })
    await first
    expect(page.data.dataStore.message.A).toEqual([])
    expect(page.data.snapshotReady()).toBe(true)
    expect(page.data.hasLoadedSnapshot()).toBe(true)
    expect(page.data.loadState.phase).toBe("ready")
    expect(page.data.loadState.visibleLoading).toBe(false)
  } finally {
    page.dispose()
  }
})

test.each(["recommendation", "mutation", "retry"] as const)(
  "%s reads cannot reuse a pre-operation snapshot",
  async (reason) => {
    const page = setup()
    try {
      const first = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error) => error)
      const next = page.data.loadSessionMessages("A", { reason })
      expect(isStudioSnapshotCancelled(await first)).toBe(true)
      expect(page.reads).toHaveLength(4)
      expect(page.reads[0].signal.aborted).toBe(true)
      finish(page, 2, "新正文")
      await next
      finish(page, 0, "旧正文")
      await Bun.sleep(0)
      expect(page.data.dataStore.part["user-A"][0]).toMatchObject({ text: "新正文" })
      expect(page.data.snapshotReady()).toBe(true)
    } finally {
      page.dispose()
    }
  },
)

test("A to B to A creates a new visit and late first-A results cannot overwrite it", async () => {
  const page = setup()
  try {
    page.setState("sessionID", "B")
    expect(page.reads).toHaveLength(4)
    page.setState("sessionID", "A")
    const current = page.data.loadSessionMessages("A", { reason: "sync" })
    expect(page.reads).toHaveLength(6)
    finish(page, 4, "第二次 A")
    await current
    finish(page, 0, "第一次 A")
    finish(page, 2, "B")
    await Bun.sleep(0)
    expect(page.data.dataStore.part["user-A"][0]).toMatchObject({ text: "第二次 A" })
    expect(page.data.dataStore.message.B).toBeUndefined()
  } finally {
    page.dispose()
  }
})

test("account changes clear cached data and tombstones even with the same session ID", async () => {
  const page = setup()
  try {
    const first = page.data.loadSessionMessages("A", { reason: "sync" })
    finish(page)
    await first
    page.event.emit("directory", { id: "delete", type: "session.deleted", properties: { info: { id: "A" } } } as Event)
    expect(page.data.loadState.errorKind).toBe("not-found")
    expect(page.data.hasLoadedSnapshot()).toBe(false)
    page.setState("scope", "account-B")
    expect(page.data.dataStore.message.A).toBeUndefined()
    expect(page.data.hasLoadedSnapshot()).toBe(false)
    const next = page.data.loadSessionMessages("A", { reason: "sync" })
    finish(page, 2, "新账号")
    await next
    expect(page.data.snapshotReady()).toBe(true)
    expect(page.data.dataStore.part["user-A"][0]).toMatchObject({ text: "新账号" })
  } finally {
    page.dispose()
  }
})

test("failures abort sibling reads, preserve cached content and allow a single retry", async () => {
  const page = setup()
  try {
    const first = page.data.loadSessionMessages("A", { reason: "sync" })
    finish(page)
    await first
    const failed = page.data.loadSessionMessages("A", { reason: "mutation" }).catch((error) => error)
    expect(page.data.hasLoadedSnapshot()).toBe(true)
    expect(page.data.snapshotReady()).toBe(false)
    const error = new Error("offline")
    page.reads[2].result.reject(error)
    expect(await failed).toBe(error)
    expect(page.reads[3].signal.aborted).toBe(true)
    expect(page.data.dataStore.message.A).toHaveLength(1)
    expect(page.data.loadState).toMatchObject({ phase: "error", errorKind: "request" })
    expect(page.data.snapshotReady()).toBe(false)
    expect(page.data.hasLoadedSnapshot()).toBe(true)
    const retry = page.data.retrySessionMessages()
    expect(page.data.retrySessionMessages()).toBe(retry)
    expect(page.data.loadState).toMatchObject({ phase: "loading", errorKind: "request" })
    finish(page, 4)
    await retry
    expect(page.data.loadState).toMatchObject({ phase: "ready", visibleLoading: false })
  } finally {
    page.dispose()
  }
})

test.each(["invalid-session", "not-found"] as const)("%s invalidates an existing validated snapshot", async (kind) => {
  const page = setup()
  try {
    const first = page.data.loadSessionMessages("A", { reason: "sync" })
    finish(page)
    await first
    expect(page.data.hasLoadedSnapshot()).toBe(true)
    const refresh = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error) => error)
    if (kind === "not-found") page.reads[2].result.reject({ name: "NotFoundError" })
    if (kind === "invalid-session") page.reads[2].result.resolve({ data: { id: "A", agent: "octo_make" } })
    await refresh
    expect(page.data.loadState.errorKind).toBe(kind)
    expect(page.data.hasLoadedSnapshot()).toBe(false)
    expect(page.data.snapshotReady()).toBe(false)
    expect(page.data.dataStore.message.A).toBeUndefined()
  } finally {
    page.dispose()
  }
})

test("a cached session needs a newly validated snapshot on every visit", async () => {
  const page = setup()
  try {
    const first = page.data.loadSessionMessages("A", { reason: "sync" })
    finish(page)
    await first
    page.setState("sessionID", "B")
    expect(page.data.hasLoadedSnapshot()).toBe(false)
    page.setState("sessionID", "A")
    expect(page.data.dataStore.message.A).toHaveLength(1)
    expect(page.data.hasLoadedSnapshot()).toBe(false)
    const current = page.data.loadSessionMessages("A", { reason: "sync" })
    finish(page, 4)
    await current
    expect(page.data.hasLoadedSnapshot()).toBe(true)
    page.setState("sessionID", undefined)
    expect(page.data.hasLoadedSnapshot()).toBe(false)
    expect(page.data.snapshotReady()).toBe(false)
  } finally {
    page.dispose()
  }
})

test("returning to a deleted session restores its error without issuing another request", async () => {
  const page = setup()
  try {
    const first = page.data.loadSessionMessages("A", { reason: "sync" })
    finish(page)
    await first
    page.event.emit("directory", { id: "delete", type: "session.deleted", properties: { info: { id: "A" } } } as Event)
    expect(page.data.hasLoadedSnapshot()).toBe(false)
    page.setState("sessionID", "B")
    const second = page.data.loadSessionMessages("B", { reason: "sync" })
    finish(page, 2)
    await second
    page.setState("sessionID", "A")
    await page.data.retrySessionMessages()
    expect(page.data.loadState).toMatchObject({
      sessionID: "A",
      phase: "error",
      errorKind: "not-found",
      visibleLoading: false,
    })
    expect(page.data.hasLoadedSnapshot()).toBe(false)
    expect(page.data.snapshotReady()).toBe(false)
    expect(page.reads).toHaveLength(4)
  } finally {
    page.dispose()
  }
})

test.each(["invalid-session", "not-found", "request"] as const)(
  "classifies %s without marking a snapshot complete",
  async (kind) => {
    const page = setup()
    try {
      const failed = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error) => error)
      if (kind === "invalid-session") {
        page.reads[0].result.resolve({ data: { id: "A", agent: "octo_make" } })
        page.reads[1].result.resolve({ data: [] })
      }
      if (kind === "not-found") page.reads[0].result.reject({ name: "NotFoundError" })
      if (kind === "request") {
        page.reads[0].result.resolve({ data: { id: "A", agent: "octo_studio" } })
        page.reads[1].result.resolve({ data: undefined })
      }
      await failed
      expect(page.data.loadState).toMatchObject({ phase: "error", errorKind: kind })
      expect(page.data.snapshotReady()).toBe(false)
      expect(page.data.dataStore.message.A).toBeUndefined()
    } finally {
      page.dispose()
    }
  },
)

test("deleted sessions cancel pending snapshots and cannot be revived or retried", async () => {
  const page = setup()
  try {
    const first = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error) => error)
    page.event.emit("directory", { id: "delete", type: "session.deleted", properties: { info: { id: "A" } } } as Event)
    expect(isStudioSnapshotCancelled(await first)).toBe(true)
    finish(page)
    await Bun.sleep(0)
    await page.data.retrySessionMessages()
    expect(page.reads).toHaveLength(2)
    expect(page.data.dataStore.message.A).toEqual([])
    expect(page.data.snapshotReady()).toBe(false)
    expect(page.data.hasLoadedSnapshot()).toBe(false)
  } finally {
    page.dispose()
  }
})

test("slow reads expose delayed loading, while unmount cancels requests and pending timers", async () => {
  const page = setup()
  const first = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error) => error)
  try {
    expect(page.data.loadState.visibleLoading).toBe(false)
    await Bun.sleep(270)
    expect(page.data.loadState.visibleLoading).toBe(true)
    page.dispose()
    expect(isStudioSnapshotCancelled(await first)).toBe(true)
    finish(page)
    await Bun.sleep(0)
    expect(page.data.dataStore.message.A).toBeUndefined()
    expect(page.data.snapshotReady()).toBe(false)
  } finally {
    page.dispose()
  }
})

test("the blank page issues no snapshot requests and cancelling a visit never raises an error", async () => {
  const page = setup(null)
  try {
    expect(page.reads).toHaveLength(0)
    expect(page.data.loadState.phase).toBe("idle")
    page.setState("sessionID", "A")
    const first = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error) => error)
    page.setState("sessionID", undefined)
    expect(isStudioSnapshotCancelled(await first)).toBe(true)
    await Bun.sleep(270)
    expect(page.data.loadState).toMatchObject({ phase: "idle", visibleLoading: false })
  } finally {
    page.dispose()
  }
})

test("preview deltas cannot cross sessions, revive deleted parts or append after final snapshots", async () => {
  const event = createGlobalEmitter<{ [key: string]: Event }>()
  const part = {
    id: "r",
    messageID: "a",
    sessionID: "s",
    type: "text",
    text: "",
    time: { start: 1 },
    metadata: { studioPromptExpansionPreview: { version: 1, attempt: 1, resultPartID: "result" } },
  } satisfies Part
  const snapshot = Promise.withResolvers<{ data: { id: string; agent: string } }>()
  const sdk = {
    event,
    client: {
      session: {
        get: () => snapshot.promise,
        messages: async () => ({ data: [] }),
      },
    },
  } as unknown as Parameters<typeof createStudioSessionData>[0]["globalSDK"]
  let dispose = () => {}
  const data = createRoot((cleanup) => {
    dispose = cleanup
    return createStudioSessionData({ sessionID: () => "s", scope: () => "scope", globalSDK: sdk })
  })
  const update = (next: Part) =>
    event.emit("directory", {
      id: crypto.randomUUID(),
      type: "message.part.updated",
      properties: { sessionID: "s", time: Date.now(), part: next },
    })
  const delta = (text: string, sessionID = "s") =>
    event.emit("directory", {
      id: crypto.randomUUID(),
      type: "message.part.delta",
      properties: { sessionID, messageID: "a", partID: "r", field: "text", delta: text },
    })
  try {
    await Bun.sleep(0)
    update(part)
    expect(data.hasLoadedSnapshot()).toBe(false)
    delta("光线")
    expect(data.dataStore.part.a[0]).toMatchObject({ text: "光线" })
    delta("其他会话", "other")
    expect(data.dataStore.part.a[0]).toMatchObject({ text: "光线" })
    update({ ...part, text: "" })
    expect(data.dataStore.part.a[0]).toMatchObject({ text: "光线" })
    update({ ...part, text: "光线与构图", time: { start: 1, end: 2 } })
    delta("重复增量")
    expect(data.dataStore.part.a[0]).toMatchObject({ text: "光线与构图" })
    event.emit("directory", {
      id: crypto.randomUUID(),
      type: "message.part.removed",
      properties: { sessionID: "s", messageID: "a", partID: "r" },
    })
    update(part)
    delta("迟到增量")
    expect(data.dataStore.part.a).toEqual([])
  } finally {
    dispose()
    snapshot.resolve({ data: { id: "s", agent: "octo_studio" } })
  }
})
