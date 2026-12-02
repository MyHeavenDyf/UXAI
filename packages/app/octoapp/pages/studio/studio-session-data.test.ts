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
    expect(data.dataStore.part.a[0]).toMatchObject({ text: "" })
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

function assistant(completed = false) {
  return {
    id: "assistant",
    sessionID: "A",
    role: "assistant" as const,
    parentID: "user",
    time: { created: 1, ...(completed ? { completed: 3 } : {}) },
    finish: completed ? "error" : "tool-calls",
  }
}

function tool(progress: number, taskId = "task", failed = false): Part {
  return {
    id: "tool",
    sessionID: "A",
    messageID: "assistant",
    type: "tool",
    tool: "image_generate",
    callID: "call",
    state: failed
      ? {
          status: "error",
          input: {},
          error: "failed",
          time: { start: 1, end: 3 },
          metadata: { studio: { progress, taskId } },
        }
      : { status: "running", input: {}, time: { start: 1 }, metadata: { studio: { progress, taskId } } },
  }
}

function textPart(text = "", completed = false) {
  return {
    id: "text",
    sessionID: "A",
    messageID: "assistant",
    type: "text" as const,
    text,
    time: { start: 1, ...(completed ? { end: 3 } : {}) },
  } satisfies Part
}

function updatePart(page: ReturnType<typeof setup>, part: Part) {
  page.event.emit("directory", {
    id: crypto.randomUUID(),
    type: "message.part.updated",
    properties: { sessionID: "A", time: 4, part: structuredClone(part) },
  })
}

function delta(page: ReturnType<typeof setup>, value = "哈", field = "text", partID = "text") {
  page.event.emit("directory", {
    id: crypto.randomUUID(),
    type: "message.part.delta",
    properties: {
      sessionID: "A",
      messageID: "assistant",
      partID,
      field,
      delta: value,
    },
  })
}

function respond(page: ReturnType<typeof setup>, index: number, parts: Part[], completed = false) {
  page.reads[index].result.resolve({ data: [{ info: assistant(completed), parts: structuredClone(parts) }] })
}

function validate(page: ReturnType<typeof setup>, index = 0) {
  page.reads[index].result.resolve({ data: { id: "A", agent: "octo_studio" } })
}

test.each(["before-response", "after-response"])(
  "an old snapshot cannot overwrite newer progress (%s)",
  async (order) => {
    const page = setup()
    try {
      const loading = page.data.loadSessionMessages("A", { reason: "sync" })
      if (order === "before-response") updatePart(page, tool(80))
      respond(page, 1, [tool(10)])
      await Bun.sleep(0)
      if (order === "after-response") updatePart(page, tool(80))
      validate(page)
      await Bun.sleep(0)
      expect(page.reads.map((read) => read.kind)).toEqual(["get", "messages", "messages"])
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ state: { metadata: { studio: { progress: 80 } } } })
      expect(page.data.snapshotReady()).toBe(false)
      respond(page, 2, [tool(90)])
      await loading
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ state: { metadata: { studio: { progress: 90 } } } })
      expect(page.data.snapshotReady()).toBe(true)
    } finally {
      page.dispose()
    }
  },
)

test.each(["new-task", "task"])(
  "confirmation atomically restores Message and Part on restart/resume (%s)",
  async (taskId) => {
    const page = setup()
    try {
      const loading = page.data.loadSessionMessages("A", { reason: "sync" })
      page.event.emit("directory", { id: "info", type: "message.updated", properties: { info: assistant() } } as Event)
      updatePart(page, tool(0, taskId))
      respond(page, 1, [tool(0, "task", true)], true)
      validate(page)
      await Bun.sleep(0)
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ state: { status: "running" } })
      expect(page.data.dataStore.message.A[0].time).toEqual({ created: 1 })
      respond(page, 2, [tool(0, taskId)])
      await loading
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({
        state: { status: "running", metadata: { studio: { taskId } } },
      })
      expect(page.data.dataStore.message.A[0].time).toEqual({ created: 1 })
    } finally {
      page.dispose()
    }
  },
)

test("confirmation accepts shortening and later terminal state without arrival/length heuristics", async () => {
  const page = setup()
  try {
    const loading = page.data.loadSessionMessages("A", { reason: "sync" })
    updatePart(page, textPart("原来很长的正文"))
    respond(page, 1, [textPart("更早")])
    validate(page)
    await Bun.sleep(0)
    respond(page, 2, [textPart("短", true)], true)
    await loading
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "短", time: { end: 3 } })
    expect(page.data.dataStore.message.A[0].time).toEqual({ created: 1, completed: 3 })
  } finally {
    page.dispose()
  }
})

test("a failed confirmation preserves cached content and allows manual retry", async () => {
  const page = setup()
  try {
    const initial = page.data.loadSessionMessages("A", { reason: "sync" })
    validate(page)
    respond(page, 1, [tool(10)])
    await initial
    const loading = page.data.loadSessionMessages("A", { reason: "mutation" }).catch((error: unknown) => error)
    updatePart(page, tool(80))
    validate(page, 2)
    respond(page, 3, [tool(10)])
    await Bun.sleep(0)
    expect(page.reads).toHaveLength(5)
    page.reads[4].result.reject(new Error("offline"))
    expect(await loading).toBeInstanceOf(Error)
    expect(page.reads).toHaveLength(5)
    expect(page.data.snapshotReady()).toBe(false)
    expect(page.data.hasLoadedSnapshot()).toBe(true)
    expect(page.data.loadState).toMatchObject({ phase: "error", errorKind: "request" })
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({
      state: { metadata: { studio: { progress: 80 } } },
    })
    const retry = page.data.retrySessionMessages()
    expect(page.data.retrySessionMessages()).toBe(retry)
    validate(page, 5)
    respond(page, 6, [tool(95)])
    await retry
    expect(page.reads).toHaveLength(7)
    expect(page.data.snapshotReady()).toBe(true)
  } finally {
    page.dispose()
  }
})

test("cancellation covers the confirmation read even when the transport ignores abort", async () => {
  const page = setup()
  try {
    const loading = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error: unknown) => error)
    updatePart(page, tool(80))
    validate(page)
    respond(page, 1, [tool(10)])
    await Bun.sleep(0)
    expect(page.reads).toHaveLength(3)
    page.setState("sessionID", "B")
    expect(isStudioSnapshotCancelled(await loading)).toBe(true)
    expect(page.reads[2].signal.aborted).toBe(true)
    const next = page.data.loadSessionMessages("B", { reason: "sync" })
    finish(page, 3, "B正文")
    await next
    respond(page, 2, [tool(10)])
    await Bun.sleep(0)
    expect(page.data.dataStore.message.B[0].id).toBe("user-B")
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({ state: { metadata: { studio: { progress: 80 } } } })
  } finally {
    page.dispose()
  }
})

test("unrelated session events do not add a confirmation request", async () => {
  const page = setup()
  try {
    const loading = page.data.loadSessionMessages("A", { reason: "sync" })
    page.event.emit("directory", {
      id: "other",
      type: "message.updated",
      properties: { info: { ...assistant(), sessionID: "B" } },
    } as Event)
    finish(page)
    await loading
    expect(page.reads).toHaveLength(2)
  } finally {
    page.dispose()
  }
})

test.each(["before-response", "after-response", "loaded"])(
  "stream deltas use a persisted baseline exactly once (%s)",
  async (order) => {
    const page = setup()
    try {
      const loading = page.data.loadSessionMessages("A", { reason: "sync" })
      if (order === "before-response") {
        delta(page)
        delta(page)
      }
      respond(page, 1, [textPart()])
      await Bun.sleep(0)
      if (order === "after-response") {
        delta(page)
        delta(page)
      }
      expect(page.data.dataStore.part.assistant).toBeUndefined()
      validate(page)
      await loading
      if (order === "loaded") {
        delta(page)
        delta(page)
      }
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "哈哈" })
      const refresh = page.data.loadSessionMessages("A", { reason: "mutation" })
      validate(page, 2)
      respond(page, 3, [textPart()])
      delta(page)
      await refresh
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "哈哈哈" })
      expect(page.reads).toHaveLength(4)
    } finally {
      page.dispose()
    }
  },
)

test("missing initial Part is confirmed once without losing its unpersisted delta", async () => {
  const page = setup()
  try {
    const loading = page.data.loadSessionMessages("A", { reason: "sync" })
    delta(page, "继续")
    validate(page)
    page.reads[1].result.resolve({ data: [] })
    await Bun.sleep(0)
    expect(page.reads).toHaveLength(3)
    respond(page, 2, [textPart()])
    await loading
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "继续" })
    expect(page.data.snapshotReady()).toBe(true)
  } finally {
    page.dispose()
  }
})

test.each(["terminal-snapshot", "full-event"])(
  "authoritative full text covers buffered deltas, including transformed text (%s)",
  async (scenario) => {
    const page = setup()
    try {
      const loading = page.data.loadSessionMessages("A", { reason: "sync" })
      delta(page, "原始文字")
      if (scenario === "full-event") updatePart(page, textPart("改写后的文字", true))
      validate(page)
      respond(page, 1, [
        textPart(scenario === "terminal-snapshot" ? "改写后的文字" : "", scenario === "terminal-snapshot"),
      ])
      if (scenario === "full-event") {
        await Bun.sleep(0)
        respond(page, 2, [textPart("改写后的文字", true)])
      }
      await loading
      delta(page, "迟到")
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "改写后的文字" })
    } finally {
      page.dispose()
    }
  },
)

test("full Part events replace the baseline and only following deltas are appended", async () => {
  const page = setup()
  try {
    const loading = page.data.loadSessionMessages("A", { reason: "sync" })
    delta(page, "此前的增量")
    updatePart(page, textPart())
    delta(page, "新增量")
    validate(page)
    respond(page, 1, [textPart()])
    await Bun.sleep(0)
    respond(page, 2, [textPart()])
    await loading
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "新增量" })
    updatePart(page, textPart("短", true))
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "短" })
  } finally {
    page.dispose()
  }
})

test.each(["unknown-baseline", "unknown-field", "missing-part"])(
  "ambiguous increments never create a falsely ready snapshot (%s)",
  async (scenario) => {
    const page = setup()
    try {
      const loading = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error: unknown) => error)
      delta(page, "哈", scenario === "unknown-field" ? "other" : "text")
      validate(page)
      respond(page, 1, scenario === "missing-part" ? [] : [textPart(scenario === "unknown-baseline" ? "哈" : "")])
      if (scenario === "missing-part") {
        await Bun.sleep(0)
        respond(page, 2, [])
      }
      expect(await loading).toBeInstanceOf(Error)
      expect(page.data.snapshotReady()).toBe(false)
      expect(page.data.loadState.phase).toBe("error")
      updatePart(page, textPart("最终文本", true))
      const offset = page.reads.length
      const retry = page.data.retrySessionMessages()
      validate(page, offset)
      respond(page, offset + 1, [textPart("最终文本", true)])
      await retry
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "最终文本" })
    } finally {
      page.dispose()
    }
  },
)

test.each(["replace", "failure"])(
  "same-visit request replacement and retry retain pending deltas (%s)",
  async (scenario) => {
    const page = setup()
    try {
      const first = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error: unknown) => error)
      delta(page)
      if (scenario === "failure") {
        page.reads[0].result.reject(new Error("offline"))
        await first
      }
      const next = page.data.loadSessionMessages("A", { reason: scenario === "replace" ? "mutation" : "retry" })
      if (scenario === "replace") expect(isStudioSnapshotCancelled(await first)).toBe(true)
      validate(page, 2)
      respond(page, 3, [textPart()])
      await next
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "哈" })
      if (scenario === "replace") {
        validate(page)
        respond(page, 1, [textPart("旧", true)])
        await Bun.sleep(0)
      }
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "哈" })
    } finally {
      page.dispose()
    }
  },
)

test.each(["visit", "scope"])("pending deltas do not cross a new %s", async (scenario) => {
  const page = setup()
  try {
    delta(page, "旧访问")
    if (scenario === "visit") {
      page.setState("sessionID", "B")
      page.setState("sessionID", "A")
    }
    if (scenario === "scope") page.setState("scope", "account-B")
    const offset = scenario === "visit" ? 4 : 2
    const loading = page.data.loadSessionMessages("A", { reason: "sync" })
    validate(page, offset)
    respond(page, offset + 1, [textPart()])
    await loading
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "" })
  } finally {
    page.dispose()
  }
})

test.each(["message", "part"])(
  "deletion clears buffered deltas and cannot be undone by snapshots (%s)",
  async (kind) => {
    const page = setup()
    try {
      const loading = page.data.loadSessionMessages("A", { reason: "sync" })
      delta(page)
      page.event.emit("directory", {
        id: "delete",
        type: kind === "part" ? "message.part.removed" : "message.removed",
        properties: { sessionID: "A", messageID: "assistant", partID: "text" },
      } as Event)
      delta(page, "迟到")
      validate(page)
      respond(page, 1, [textPart()])
      await Bun.sleep(0)
      respond(page, 2, [textPart()])
      await loading
      expect(page.data.dataStore.message.A).toHaveLength(kind === "message" ? 0 : 1)
      expect(page.data.dataStore.part.assistant ?? []).toEqual([])
    } finally {
      page.dispose()
    }
  },
)

test("buffer overflow is explicit and a full Part can recover the affected stream", async () => {
  const page = setup()
  try {
    const loading = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error: unknown) => error)
    delta(page, "哈".repeat(1_048_577))
    validate(page)
    respond(page, 1, [textPart()])
    expect(await loading).toBeInstanceOf(Error)
    expect(page.data.snapshotReady()).toBe(false)
    updatePart(page, textPart("完整文本", true))
    const retry = page.data.retrySessionMessages()
    validate(page, 2)
    respond(page, 3, [textPart("完整文本", true)])
    await retry
    expect(page.data.snapshotReady()).toBe(true)
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "完整文本" })
  } finally {
    page.dispose()
  }
})

test.each(["text", "reasoning"] as const)(
  "preview %s preserves repeated increments across confirmation and refresh",
  async (type) => {
    const page = setup()
    const preview = {
      id: "text",
      sessionID: "A",
      messageID: "assistant",
      type,
      text: "",
      time: { start: 1 },
      metadata: { studioPromptExpansionPreview: { version: 1, attempt: 2, resultPartID: "result" } },
    } satisfies Part
    try {
      const loading = page.data.loadSessionMessages("A", { reason: "sync" })
      delta(page)
      updatePart(page, preview)
      delta(page)
      delta(page)
      validate(page)
      respond(page, 1, [preview])
      await Bun.sleep(0)
      respond(page, 2, [preview])
      await loading
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "哈哈" })
      const refresh = page.data.loadSessionMessages("A", { reason: "mutation" })
      validate(page, 3)
      respond(page, 4, [preview])
      await refresh
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "哈哈" })
    } finally {
      page.dispose()
    }
  },
)

test("an observed full stream baseline can be nonempty without guessing prefix overlaps", async () => {
  const page = setup()
  try {
    const loading = page.data.loadSessionMessages("A", { reason: "sync" })
    updatePart(page, textPart("哈"))
    delta(page)
    validate(page)
    respond(page, 1, [textPart("旧")])
    await Bun.sleep(0)
    respond(page, 2, [textPart("哈")])
    await loading
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "哈哈" })
    expect(page.data.snapshotReady()).toBe(true)
  } finally {
    page.dispose()
  }
})

test("cached materialized text from a previous visit is not mistaken for a persisted stream baseline", async () => {
  const page = setup()
  try {
    const first = page.data.loadSessionMessages("A", { reason: "sync" })
    validate(page)
    respond(page, 1, [textPart()])
    await first
    delta(page, "上次访问")
    page.setState("sessionID", "B")
    page.setState("sessionID", "A")
    const loading = page.data.loadSessionMessages("A", { reason: "sync" })
    delta(page, "本次访问")
    validate(page, 4)
    respond(page, 5, [textPart()])
    await loading
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "本次访问" })
    expect(page.data.snapshotReady()).toBe(true)
  } finally {
    page.dispose()
  }
})

test("too many unknown streams remain explicitly unconfirmed until a new visit", async () => {
  const page = setup()
  try {
    const loading = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error: unknown) => error)
    Array.from({ length: 257 }, (_, index) => delta(page, "哈", "text", `part-${index}`))
    validate(page)
    page.reads[1].result.resolve({ data: [] })
    await Bun.sleep(0)
    page.reads[2].result.resolve({ data: [] })
    expect(await loading).toBeInstanceOf(Error)
    expect(page.data.snapshotReady()).toBe(false)
    page.setState("sessionID", "B")
    page.setState("sessionID", "A")
    const retry = page.data.loadSessionMessages("A", { reason: "sync" })
    validate(page, 5)
    respond(page, 6, [textPart()])
    await retry
    expect(page.data.snapshotReady()).toBe(true)
  } finally {
    page.dispose()
  }
})

test("replacing a confirmation read retains the visit's unpersisted text", async () => {
  const page = setup()
  try {
    const loading = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error: unknown) => error)
    delta(page, "继续")
    validate(page)
    page.reads[1].result.resolve({ data: [] })
    await Bun.sleep(0)
    expect(page.reads).toHaveLength(3)
    const replacement = page.data.loadSessionMessages("A", { reason: "mutation" })
    expect(isStudioSnapshotCancelled(await loading)).toBe(true)
    validate(page, 3)
    respond(page, 4, [textPart()])
    await replacement
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "继续" })
    respond(page, 2, [textPart("旧响应", true)])
    await Bun.sleep(0)
    expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "继续" })
  } finally {
    page.dispose()
  }
})

test.each([
  ["preview-text", false],
  ["preview-text", true],
  ["preview-reasoning", false],
  ["preview-reasoning", true],
  ["legacy-reasoning", false],
  ["legacy-reasoning", true],
] as const)(
  "closed %s ignores late start and delta events without invalidating a read (refresh=%s)",
  async (kind, refreshing) => {
    const page = setup()
    const start = {
      id: "text",
      sessionID: "A",
      messageID: "assistant",
      type: kind === "preview-text" ? "text" : "reasoning",
      text: "",
      time: { start: 1 },
      metadata:
        kind === "legacy-reasoning"
          ? { studioPromptExpansionReasoning: { version: 1 } }
          : { studioPromptExpansionPreview: { version: 1, attempt: 1, resultPartID: "result" } },
    } satisfies Part
    const closed = { ...start, text: "完整的预览内容", time: { start: 1, end: 3 } } satisfies Part
    try {
      const loading = page.data.loadSessionMessages("A", { reason: "sync" })
      validate(page)
      respond(page, 1, [closed])
      await loading
      const refresh = refreshing ? page.data.loadSessionMessages("A", { reason: "mutation" }) : undefined
      page.event.emit("directory", {
        id: "late-start",
        type: "message.part.updated",
        properties: {
          sessionID: "A",
          time: 1,
          part: structuredClone(start),
        },
      })
      delta(page, "迟到的文字")
      expect(page.data.dataStore.part.assistant[0]).toEqual(closed)
      if (refresh) {
        validate(page, 2)
        respond(page, 3, [closed])
        await refresh
      }
      expect(page.data.snapshotReady()).toBe(true)
      expect(page.data.loadState.phase).toBe("ready")
      expect(page.reads).toHaveLength(refreshing ? 4 : 2)
      // A real full terminal update may shorten text; this is not a length guard.
      updatePart(page, { ...closed, text: "短", time: { start: 1, end: 4 } })
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: "短", time: { end: 4 } })
    } finally {
      page.dispose()
    }
  },
)

test.each([1, 2] as const)("closed preview does not block a new Part for stream/repair attempt %s", async (attempt) => {
  const page = setup()
  const closed = {
    id: "text",
    sessionID: "A",
    messageID: "assistant",
    type: "text",
    text: "上一片段",
    time: { start: 1, end: 3 },
    metadata: { studioPromptExpansionPreview: { version: 1, attempt: 1, resultPartID: "result" } },
  } satisfies Part
  const next = {
    ...closed,
    id: "text-next",
    text: "",
    time: { start: 4 },
    metadata: { studioPromptExpansionPreview: { version: 1, attempt, resultPartID: "result" } },
  } satisfies Part
  try {
    const loading = page.data.loadSessionMessages("A", { reason: "sync" })
    validate(page)
    respond(page, 1, [closed])
    await loading
    updatePart(page, next)
    delta(page, "新片段的文字", "text", next.id)
    expect(page.data.dataStore.part.assistant).toEqual([closed, { ...next, text: "新片段的文字" }])
    expect(page.data.snapshotReady()).toBe(true)
    expect(page.reads).toHaveLength(2)
    const refresh = page.data.loadSessionMessages("A", { reason: "mutation" })
    validate(page, 2)
    respond(page, 3, [closed, next])
    await refresh
    expect(page.data.dataStore.part.assistant).toEqual([closed, { ...next, text: "新片段的文字" }])
  } finally {
    page.dispose()
  }
})

async function exhaustConfirmations(page: ReturnType<typeof setup>, settle?: () => void) {
  const loading = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error: unknown) => error)
  updatePart(page, tool(10))
  validate(page)
  respond(page, 1, [tool(0)])
  await Bun.sleep(0)
  updatePart(page, tool(20))
  respond(page, 2, [tool(10)])
  await Bun.sleep(120)
  updatePart(page, tool(30))
  respond(page, 3, [tool(20)])
  await Bun.sleep(220)
  updatePart(page, tool(40))
  settle?.()
  respond(page, 4, [tool(30)])
  expect(await loading).toBeInstanceOf(Error)
  expect(page.reads).toHaveLength(5)
  expect(page.data.loadState).toMatchObject({ phase: "error", errorKind: "sync" })
}

test.each(["full", "delta"])(
  "confirmation recovers automatically without treating %s events as request failures",
  async (kind) => {
    const page = setup()
    try {
      const loading = page.data.loadSessionMessages("A", { reason: "sync" })
      updatePart(page, textPart())
      validate(page)
      respond(page, 1, [textPart()])
      await Bun.sleep(0)
      if (kind === "full") updatePart(page, textPart())
      if (kind === "delta") delta(page, "文字")
      respond(page, 2, [textPart()])
      if (kind === "full") {
        await Bun.sleep(0)
        expect(page.data.loadState.phase).toBe("loading")
        expect(page.data.loadState.errorKind).toBeUndefined()
        expect(page.data.snapshotReady()).toBe(false)
        expect(page.data.loadSessionMessages("A", { reason: "sync" })).toBe(loading)
        await Bun.sleep(120)
        respond(page, 3, [textPart("最终文字", true)])
      }
      await loading
      expect(page.data.snapshotReady()).toBe(true)
      expect(page.data.dataStore.part.assistant[0]).toMatchObject({ text: kind === "full" ? "最终文字" : "文字" })
      expect(page.reads).toHaveLength(kind === "full" ? 4 : 3)
    } finally {
      page.dispose()
    }
  },
)

test.each([false, true])(
  "confirmation has a retry limit and recovers on completion (settled during last read=%s)",
  async (duringRead) => {
    const page = setup()
    const settle = () => {
      updatePart(page, tool(100, "task", true))
      page.event.emit("directory", {
        id: "idle",
        type: "session.status",
        properties: { sessionID: "A", status: { type: "idle" } },
      } as Event)
    }
    try {
      await exhaustConfirmations(page, duringRead ? settle : undefined)
      expect(page.data.hasLoadedSnapshot()).toBe(false)
      if (!duringRead) {
        await Bun.sleep(150)
        expect(page.reads).toHaveLength(5)
        settle()
      }
      await Bun.sleep(120)
      expect(page.reads).toHaveLength(7)
      const recovery = page.data.retrySessionMessages()
      expect(page.data.retrySessionMessages()).toBe(recovery)
      validate(page, 5)
      respond(page, 6, [tool(100, "task", true)], true)
      await recovery
      expect(page.data.snapshotReady()).toBe(true)
      expect(page.data.loadState.phase).toBe("ready")
      await Bun.sleep(150)
      expect(page.reads).toHaveLength(7)
    } finally {
      page.dispose()
    }
  },
)

test.each(["mutation", "visit", "scope", "dispose", "delete"])(
  "%s cancels confirmation backoff without launching a late read",
  async (action) => {
    const page = setup()
    try {
      const loading = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error: unknown) => error)
      updatePart(page, tool(10))
      validate(page)
      respond(page, 1, [tool(0)])
      await Bun.sleep(0)
      updatePart(page, tool(20))
      respond(page, 2, [tool(10)])
      await Bun.sleep(0)
      expect(page.reads).toHaveLength(3)
      const replacement = action === "mutation" ? page.data.loadSessionMessages("A", { reason: "mutation" }) : undefined
      if (action === "visit") page.setState("sessionID", "B")
      if (action === "scope") page.setState("scope", "account-B")
      if (action === "dispose") page.dispose()
      if (action === "delete")
        page.event.emit("directory", {
          id: "delete",
          type: "session.deleted",
          properties: { info: { id: "A" } },
        } as Event)
      expect(isStudioSnapshotCancelled(await loading)).toBe(true)
      if (action === "mutation" || action === "visit" || action === "scope") {
        const current = replacement ?? page.data.loadSessionMessages(page.state.sessionID!, { reason: "sync" })
        finish(page, 3, "新访问")
        await current
      }
      await Bun.sleep(150)
      expect(page.reads).toHaveLength(action === "dispose" || action === "delete" ? 3 : 5)
    } finally {
      page.dispose()
    }
  },
)

test.each(["visit", "scope", "dispose", "delete", "mutation"])(
  "%s clears a scheduled completion recovery",
  async (action) => {
    const page = setup()
    try {
      await exhaustConfirmations(page)
      page.event.emit("directory", {
        id: "idle",
        type: "session.status",
        properties: { sessionID: "A", status: { type: "idle" } },
      } as Event)
      const replacement = action === "mutation" ? page.data.loadSessionMessages("A", { reason: "mutation" }) : undefined
      if (action === "visit") page.setState("sessionID", "B")
      if (action === "scope") page.setState("scope", "account-B")
      if (action === "dispose") page.dispose()
      if (action === "delete")
        page.event.emit("directory", {
          id: "delete",
          type: "session.deleted",
          properties: { info: { id: "A" } },
        } as Event)
      if (action === "mutation" || action === "visit" || action === "scope") {
        const current = replacement ?? page.data.loadSessionMessages(page.state.sessionID!, { reason: "sync" })
        finish(page, 5)
        await current
      }
      await Bun.sleep(150)
      expect(page.reads).toHaveLength(action === "dispose" || action === "delete" ? 5 : 7)
    } finally {
      page.dispose()
    }
  },
)

test.each(["baselines", "increments"])(
  "%s count overflow recovers only from a new fully closed snapshot",
  async (kind) => {
    const page = setup()
    const parts = Array.from({ length: 257 }, (_, index) => ({ ...textPart(), id: `part-${index}` }))
    const closed = parts.map((part) => ({ ...part, text: "完整文字", time: { start: 1, end: 3 } }))
    try {
      const initial = page.data.loadSessionMessages("A", { reason: "sync" })
      validate(page)
      respond(page, 1, [])
      await initial
      parts.forEach((part) => {
        if (kind === "baselines") updatePart(page, part)
        if (kind === "increments") delta(page, "文字", "text", part.id)
      })
      const open = page.data.retrySessionMessages().catch((error: unknown) => error)
      validate(page, 2)
      respond(page, 3, parts)
      expect(await open).toBeInstanceOf(Error)
      expect(page.data.snapshotReady()).toBe(false)
      // No SSE terminal events: the authoritative HTTP response itself must recover.
      const retry = page.data.retrySessionMessages()
      validate(page, 4)
      respond(page, 5, closed)
      await retry
      expect(page.data.snapshotReady()).toBe(true)
      expect(page.data.dataStore.part.assistant).toHaveLength(257)
      const next = { ...textPart(), id: "next" }
      updatePart(page, next)
      delta(page, "下一条", "text", next.id)
      expect(page.data.dataStore.part.assistant.find((part) => part.id === next.id)).toMatchObject({ text: "下一条" })
      expect(page.data.snapshotReady()).toBe(true)
    } finally {
      page.dispose()
    }
  },
)

test("new increments during overflow recovery require another snapshot", async () => {
  const page = setup()
  const parts = Array.from({ length: 258 }, (_, index) => ({
    ...textPart(),
    id: `part-${index}`,
    time: { start: 1, end: 3 },
  }))
  try {
    const initial = page.data.loadSessionMessages("A", { reason: "sync" }).catch((error: unknown) => error)
    parts.slice(0, 257).forEach((part) => delta(page, "文字", "text", part.id))
    validate(page)
    respond(page, 1, parts.slice(0, 256))
    await Bun.sleep(0)
    expect(page.reads).toHaveLength(3)
    delta(page, "新流", "text", "part-257")
    respond(page, 2, parts.slice(0, 257))
    await Bun.sleep(0)
    expect(page.data.snapshotReady()).toBe(false)
    await Bun.sleep(120)
    expect(page.reads).toHaveLength(4)
    respond(page, 3, parts)
    await initial
    expect(page.data.snapshotReady()).toBe(true)
    expect(page.data.dataStore.part.assistant).toHaveLength(258)
  } finally {
    page.dispose()
  }
})

test.each(["complete", "remove"])("overflowed streams recover automatically after they %s", async (action) => {
  const page = setup()
  const parts = Array.from({ length: 257 }, (_, index) => ({ ...textPart(), id: `part-${index}` }))
  const closed = parts.map((part) => ({ ...part, text: "完整文字", time: { start: 1, end: 3 } }))
  try {
    const initial = page.data.loadSessionMessages("A", { reason: "sync" })
    validate(page)
    respond(page, 1, [])
    await initial
    parts.forEach((part) => updatePart(page, part))
    expect(page.data.loadState.errorKind).toBe("sync")
    closed.forEach((part) => {
      if (action === "complete") updatePart(page, part)
      if (action === "remove")
        page.event.emit("directory", {
          id: crypto.randomUUID(),
          type: "message.part.removed",
          properties: { sessionID: "A", messageID: "assistant", partID: part.id },
        })
    })
    await Bun.sleep(120)
    expect(page.reads).toHaveLength(4)
    const recovery = page.data.retrySessionMessages()
    validate(page, 2)
    respond(page, 3, action === "complete" ? closed : [])
    await recovery
    expect(page.data.snapshotReady()).toBe(true)
    expect(page.data.loadState.phase).toBe("ready")
  } finally {
    page.dispose()
  }
})

test("300 normally closed streams do not exhaust the stream count limit", async () => {
  const page = setup()
  try {
    const initial = page.data.loadSessionMessages("A", { reason: "sync" })
    validate(page)
    respond(page, 1, [])
    await initial
    Array.from({ length: 300 }, (_, index) => ({ ...textPart(), id: `part-${index}` })).forEach((part) => {
      updatePart(page, part)
      delta(page, "文字", "text", part.id)
      updatePart(page, { ...part, text: "文字", time: { start: 1, end: 3 } })
    })
    expect(page.data.snapshotReady()).toBe(true)
    expect(page.data.loadState.phase).toBe("ready")
    expect(page.reads).toHaveLength(2)
  } finally {
    page.dispose()
  }
})
