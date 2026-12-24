import { beforeEach, expect, test } from "bun:test"
import {
  completeDraftSend,
  draftQueueStats,
  enqueueDraftSave,
  flushAllDrafts,
  flushDraft,
  getDraftQueueState,
  resetDraftQueue,
  setDraftQueueState,
  type DraftSnapshot,
  type DraftSaver,
} from "./draft-queue"
import { readStoredDraft } from "./draft-storage"

beforeEach(() => {
  resetDraftQueue()
  localStorage.clear()
})

function snapshot(key: string, draftId: string, text: string, extra?: Partial<DraftSnapshot>): DraftSnapshot {
  return {
    key,
    scope: "make",
    draftId,
    sessionId: extra?.sessionId,
    projectId: "p1",
    groupId: "g1",
    directory: "/tmp/a",
    content: { text, files: [], doc: { type: "doc", content: [] } },
    previewText: text,
    nonEmpty: true,
    attachments: [],
    generation: 1,
    at: Date.now(),
    ...extra,
  }
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test("T32/T38: different drafts stay isolated while saves are in flight", async () => {
  const saved: Array<{ draftId: string; text: string; revision: number }> = []
  const revisions = new Map<string, number>()
  const saver: DraftSaver = {
    save: async (input) => {
      await Bun.sleep(5)
      const revision = (revisions.get(input.draftId) ?? 0) + 1
      revisions.set(input.draftId, revision)
      saved.push({ draftId: input.draftId, text: (input.content as { text: string }).text, revision })
      return { id: input.draftId, revision }
    },
  }
  enqueueDraftSave(snapshot("octo:make:prompt:draft:a", "a", "content A"), saver, 0)
  enqueueDraftSave(snapshot("octo:make:prompt:draft:b", "b", "content B"), saver, 0)
  await Promise.all([flushDraft("octo:make:prompt:draft:a"), flushDraft("octo:make:prompt:draft:b")])
  expect(saved.filter((item) => item.draftId === "a").map((item) => item.text)).toEqual(["content A"])
  expect(saved.filter((item) => item.draftId === "b").map((item) => item.text)).toEqual(["content B"])
  expect((readStoredDraft("octo:make:prompt:draft:a")?.content as { text: string }).text).toBe("content A")
  expect((readStoredDraft("octo:make:prompt:draft:b")?.content as { text: string }).text).toBe("content B")
})

test("T32/T36: saves for the same draft are serialized and the newest content wins", async () => {
  const order: string[] = []
  const first = deferred()
  let call = 0
  const saver: DraftSaver = {
    save: async (input) => {
      call += 1
      const text = (input.content as { text: string }).text
      order.push(`start:${text}`)
      if (call === 1) await first.promise
      order.push(`done:${text}`)
      return { id: input.draftId, revision: call }
    },
  }
  const key = "octo:make:prompt:draft:a"
  enqueueDraftSave(snapshot(key, "a", "old"), saver, 0)
  const running = flushDraft(key)
  await Bun.sleep(0)
  enqueueDraftSave(snapshot(key, "a", "new"), saver, 0)
  first.resolve()
  await running
  await flushDraft(key)
  expect(order).toEqual(["start:old", "done:old", "start:new", "done:new"])
  expect(getDraftQueueState(key)?.revision).toBe(2)
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("new")
})

test("T33: flushing immediately on switch/unmount persists the last input", async () => {
  const saved: string[] = []
  const saver: DraftSaver = {
    save: async (input) => {
      saved.push((input.content as { text: string }).text)
      return { id: input.draftId, revision: 1 }
    },
  }
  const key = "octo:make:prompt:session-1"
  enqueueDraftSave(snapshot(key, "draft-session-1", "last input", { sessionId: "session-1" }), saver, 400)
  // Simulate a session switch / unmount 100ms after input: flush must not wait for the debounce.
  await Bun.sleep(100)
  await flushDraft(key)
  expect(saved).toEqual(["last input"])
  expect(readStoredDraft(key)?.pending).toBe(false)
})

test("T31/T34/T38: three drafts keep independent ids, project/group and attachments", async () => {
  const saved: Array<{ draftId: string; groupId?: string; attachments: unknown[] }> = []
  const saver: DraftSaver = {
    save: async (input) => {
      saved.push({
        draftId: input.draftId,
        groupId: input.groupId,
        attachments: input.attachments,
      })
      return { id: input.draftId, revision: 1 }
    },
  }
  const keys = ["octo:make:prompt:draft:a", "octo:make:prompt:draft:b", "octo:make:prompt:draft:c"]
  for (const [index, key] of keys.entries()) {
    enqueueDraftSave(
      snapshot(key, `d${index}`, `text ${index}`, {
        groupId: "g1",
        attachments: [{ id: `att-${index}`, filename: `file-${index}.txt`, path: `/tmp/file-${index}.txt`, status: "done" }],
      }),
      saver,
      0,
    )
  }
  await Promise.all(keys.map((key) => flushDraft(key)))
  expect(saved.map((item) => item.draftId).sort()).toEqual(["d0", "d1", "d2"])
  expect(saved.every((item) => item.groupId === "g1")).toBe(true)
  expect(saved.map((item) => item.attachments.length)).toEqual([1, 1, 1])
  for (const [index, key] of keys.entries()) {
    const local = readStoredDraft(key)
    expect(local?.draftId).toBe(`d${index}`)
    expect(local?.groupId).toBe("g1")
    expect(local?.attachments[0]?.filename).toBe(`file-${index}.txt`)
  }
})

test("T36: revision conflict keeps local content and stops automatic overwrite", async () => {
  const key = "octo:make:prompt:session-1"
  setDraftQueueState(key, { revision: 1, persisted: true, conflict: false })
  let conflictCalls = 0
  let saveCalls = 0
  const saver: DraftSaver = {
    save: async () => {
      saveCalls += 1
      throw { data: { code: "DRAFT_REVISION_CONFLICT", message: "Draft revision changed" } }
    },
    onConflict: () => {
      conflictCalls += 1
    },
  }
  enqueueDraftSave(snapshot(key, "draft-session-1", "newer local text", { sessionId: "session-1" }), saver, 0)
  await flushDraft(key)
  expect(saveCalls).toBe(1)
  expect(conflictCalls).toBe(1)
  expect(getDraftQueueState(key)?.conflict).toBe(true)
  const local = readStoredDraft(key)
  expect((local?.content as { text: string }).text).toBe("newer local text")
  expect(local?.pending).toBe(true)
  // A later enqueue must not retry the conflicting write automatically.
  enqueueDraftSave(snapshot(key, "draft-session-1", "even newer", { sessionId: "session-1" }), saver, 0)
  await flushDraft(key)
  expect(saveCalls).toBe(1)
})

test("T36: a delayed response cannot overwrite a newer local snapshot", async () => {
  const key = "octo:make:prompt:draft:a"
  const firstGate = deferred()
  const secondGate = deferred()
  let call = 0
  const saved: string[] = []
  const saver: DraftSaver = {
    save: async (input) => {
      call += 1
      const text = (input.content as { text: string }).text
      if (call === 1) await firstGate.promise
      else await secondGate.promise
      saved.push(text)
      return { id: input.draftId, revision: call }
    },
  }
  enqueueDraftSave(snapshot(key, "a", "first"), saver, 0)
  const running = flushDraft(key)
  await Bun.sleep(0)
  enqueueDraftSave(snapshot(key, "a", "second"), saver, 0)
  firstGate.resolve()
  await running
  // The delayed first response must not clear the newer pending snapshot.
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("second")
  expect(saved).toEqual(["first"])
  secondGate.resolve()
  await flushDraft(key)
  expect(saved).toEqual(["first", "second"])
  expect(getDraftQueueState(key)?.revision).toBe(2)
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("second")
  expect(readStoredDraft(key)?.pending).toBe(false)
})

test("T34: local snapshot survives a client restart with id/project/group/text/attachments", async () => {
  const key = "octo:make:prompt:draft:restart"
  const saver: DraftSaver = {
    save: async (input) => ({ id: input.draftId, revision: 3 }),
  }
  enqueueDraftSave(
    snapshot(key, "restart-draft", "persisted text", {
      projectId: "p-restart",
      groupId: "g-restart",
      attachments: [{ id: "att-1", filename: "photo.png", path: "/tmp/photo.png", status: "done" }],
    }),
    saver,
    0,
  )
  await flushDraft(key)
  // Simulate a new client process: in-memory queue is gone, localStorage remains.
  resetDraftQueue()
  const restored = readStoredDraft(key)
  expect(restored).toMatchObject({
    draftId: "restart-draft",
    projectId: "p-restart",
    groupId: "g-restart",
    pending: false,
  })
  expect((restored?.content as { text: string }).text).toBe("persisted text")
  expect(restored?.attachments[0]).toMatchObject({ filename: "photo.png", path: "/tmp/photo.png" })
  expect(restored?.revision).toBe(3)
})

test("T44: 1000 saved drafts release full entries and keep revision state bounded", async () => {
  const saver: DraftSaver = {
    save: async (input) => ({ id: input.draftId, revision: 1 }),
  }
  for (let index = 0; index < 1000; index += 1) {
    const key = `octo:make:prompt:draft:bulk-${index}`
    enqueueDraftSave(snapshot(key, `bulk-${index}`, `text ${index}`), saver, 0)
    await flushDraft(key)
  }
  const stats = draftQueueStats()
  expect(stats.entries).toBe(0)
  expect(stats.states).toBeGreaterThan(0)
  expect(stats.states).toBeLessThanOrEqual(256)
})

test("T45: an evicted draft rehydrates its revision from the local snapshot", async () => {
  const saver: DraftSaver = {
    save: async (input) => ({ id: input.draftId, revision: 1 }),
  }
  for (let index = 0; index < 300; index += 1) {
    const key = `octo:make:prompt:draft:evict-${index}`
    enqueueDraftSave(snapshot(key, `evict-${index}`, `text ${index}`), saver, 0)
    await flushDraft(key)
  }
  const key = "octo:make:prompt:draft:evict-0"
  expect(getDraftQueueState(key)).toBeUndefined()
  const stored = readStoredDraft(key)
  expect(stored?.revision).toBe(1)

  const seenRevisions: Array<number | undefined> = []
  const nextSaver: DraftSaver = {
    save: async (input, state) => {
      seenRevisions.push(state.revision)
      if (state.revision !== 1) throw { data: { code: "DRAFT_REVISION_CONFLICT" } }
      return { id: input.draftId, revision: 2 }
    },
  }
  enqueueDraftSave(snapshot(key, "evict-0", "new text", { revision: stored?.revision }), nextSaver, 0)
  await flushDraft(key)
  expect(seenRevisions).toEqual([1])
  expect(getDraftQueueState(key)?.revision).toBe(2)
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("new text")
})

test("T47: attachment sync failure keeps the body revision and retries only attachments", async () => {
  const key = "octo:make:prompt:draft:sync"
  setDraftQueueState(key, { revision: 1, persisted: true, conflict: false })
  let bodySaves = 0
  let syncCalls = 0
  let failSync = true
  const saver: DraftSaver = {
    save: async (input, state) => {
      bodySaves += 1
      expect(state.revision).toBe(1)
      return { id: input.draftId, revision: 2 }
    },
    syncAttachments: async () => {
      syncCalls += 1
      if (failSync) throw new Error("attachment sync failed")
    },
  }
  enqueueDraftSave(
    snapshot(key, "sync-draft", "body text", {
      revision: 1,
      persisted: true,
      attachments: [{ id: "att-1", filename: "photo.png", path: "/tmp/photo.png", status: "done" }],
    }),
    saver,
    0,
  )
  await flushDraft(key)
  expect(bodySaves).toBe(1)
  expect(syncCalls).toBe(1)
  expect(getDraftQueueState(key)?.revision).toBe(2)
  expect(readStoredDraft(key)?.pending).toBe(true)

  failSync = false
  await flushDraft(key)
  expect(bodySaves).toBe(1)
  expect(syncCalls).toBe(2)
  expect(readStoredDraft(key)?.pending).toBe(false)
  expect(getDraftQueueState(key)?.revision).toBe(2)
})

test("T48: edits during a failing attachment sync save the latest snapshot", async () => {
  const key = "octo:make:prompt:draft:sync-edit"
  const gate = deferred()
  let bodySaves = 0
  let syncCalls = 0
  const savedTexts: string[] = []
  const saver: DraftSaver = {
    save: async (input) => {
      bodySaves += 1
      savedTexts.push((input.content as { text: string }).text)
      return { id: input.draftId, revision: bodySaves }
    },
    syncAttachments: async () => {
      syncCalls += 1
      if (syncCalls === 1) {
        await gate.promise
        throw new Error("attachment sync failed")
      }
    },
  }
  enqueueDraftSave(snapshot(key, "sync-edit", "old"), saver, 0)
  const running = flushDraft(key)
  await Bun.sleep(0)
  enqueueDraftSave(snapshot(key, "sync-edit", "new"), saver, 0)
  gate.resolve()
  await running
  await flushDraft(key)
  expect(savedTexts).toEqual(["old", "new"])
  expect(syncCalls).toBe(2)
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("new")
  expect(readStoredDraft(key)?.pending).toBe(false)
  expect(getDraftQueueState(key)?.revision).toBe(2)
})

function attachment(index = 1) {
  return { id: `att-${index}`, filename: `file-${index}.png`, path: `/tmp/file-${index}.png`, status: "done" }
}

function mentionSnapshot(
  key: string,
  draftId: string,
  text: string,
  mentionPath: string,
  editVersion: number,
): DraftSnapshot {
  const base = snapshot(key, draftId, text, { editVersion })
  return {
    ...base,
    content: {
      text,
      files: [],
      doc: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "mention", attrs: { type: "file", filename: "design.pb", path: mentionPath } },
            ],
          },
        ],
      },
    },
  }
}

function firstMentionPath(content: unknown) {
  const doc = (content as { doc?: { content?: Array<{ content?: Array<{ attrs?: { path?: string } }> }> } }).doc
  return doc?.content?.[0]?.content?.[0]?.attrs?.path
}

test("T52: permanent attachment failure stops after initial + 2 retries", async () => {
  const key = "octo:make:prompt:draft:t52"
  const syncTimes: number[] = []
  let bodySaves = 0
  const saver: DraftSaver = {
    save: async (input) => {
      bodySaves += 1
      return { id: input.draftId, revision: 7 }
    },
    syncAttachments: async () => {
      syncTimes.push(Date.now())
      throw new Error("attachment sync failed")
    },
  }
  const started = Date.now()
  enqueueDraftSave(
    snapshot(key, "t52", "body", { editVersion: 1, attachments: [attachment()] }),
    saver,
    0,
  )
  await Bun.sleep(3200)
  expect(bodySaves).toBe(1)
  expect(syncTimes).toHaveLength(3)
  const offsets = syncTimes.map((time) => time - started)
  expect(offsets[1] - offsets[0]).toBeGreaterThanOrEqual(700)
  expect(offsets[2] - offsets[1]).toBeGreaterThanOrEqual(1500)
  expect(getDraftQueueState(key)?.revision).toBe(7)
  expect(readStoredDraft(key)?.pending).toBe(true)
  expect(draftQueueStats().entries).toBe(0)

  // Additional flushes and lifecycle events must not start another round.
  flushAllDrafts()
  window.dispatchEvent(new Event("pagehide"))
  document.dispatchEvent(new Event("visibilitychange"))
  await Bun.sleep(200)
  expect(syncTimes).toHaveLength(3)
  expect(bodySaves).toBe(1)
  expect(draftQueueStats().entries).toBe(0)

  // Reopening the same failed content after a remount must not reset the retry
  // budget even when the target's transient edit version starts over.
  enqueueDraftSave(
    snapshot(key, "t52", "body", { editVersion: 99, attachments: [attachment()] }),
    saver,
    0,
  )
  await Bun.sleep(100)
  expect(syncTimes).toHaveLength(3)
  expect(bodySaves).toBe(1)
  expect(draftQueueStats().entries).toBe(0)
})

test("T53: repeated flush/visibility/pagehide do not reset exhausted attachment retries", async () => {
  const key = "octo:make:prompt:draft:t53"
  let bodySaves = 0
  let syncCalls = 0
  const saver: DraftSaver = {
    save: async (input) => {
      bodySaves += 1
      return { id: input.draftId, revision: 1 }
    },
    syncAttachments: async () => {
      syncCalls += 1
      throw new Error("attachment sync failed")
    },
  }
  enqueueDraftSave(
    snapshot(key, "t53", "body", { editVersion: 1, attachments: [attachment()] }),
    saver,
    0,
  )
  const hiddenDescriptor = Object.getOwnPropertyDescriptor(document, "hidden")
  try {
    Object.defineProperty(document, "hidden", { value: true, configurable: true })
    for (let index = 0; index < 10; index += 1) {
      flushAllDrafts()
      window.dispatchEvent(new Event("pagehide"))
      document.dispatchEvent(new Event("visibilitychange"))
      await Bun.sleep(40)
    }
  } finally {
    if (hiddenDescriptor) Object.defineProperty(document, "hidden", hiddenDescriptor)
    else delete (document as { hidden?: boolean }).hidden
  }
  await Bun.sleep(3000)
  expect(bodySaves).toBe(1)
  expect(syncCalls).toBe(3)
  expect(draftQueueStats().entries).toBe(0)
})

test("T54: attachment succeeds on the third attempt and the body is saved once", async () => {
  const key = "octo:make:prompt:draft:t54"
  let bodySaves = 0
  let syncCalls = 0
  const saver: DraftSaver = {
    save: async (input) => {
      bodySaves += 1
      return { id: input.draftId, revision: 2 }
    },
    syncAttachments: async () => {
      syncCalls += 1
      if (syncCalls < 3) throw new Error("attachment sync failed")
    },
  }
  enqueueDraftSave(
    snapshot(key, "t54", "body", { editVersion: 1, attachments: [attachment()] }),
    saver,
    0,
  )
  await Bun.sleep(2700)
  expect(bodySaves).toBe(1)
  expect(syncCalls).toBe(3)
  expect(getDraftQueueState(key)?.revision).toBe(2)
  expect(readStoredDraft(key)?.pending).toBe(false)
  expect(draftQueueStats().entries).toBe(0)
})

test("T55: new content B survives when message A send completes during B debounce", async () => {
  const key = "octo:make:prompt:draft:t55"
  const savedTexts: string[] = []
  let revision = 0
  const saver: DraftSaver = {
    save: async (input) => {
      revision += 1
      savedTexts.push((input.content as { text: string }).text)
      return { id: input.draftId, revision }
    },
  }
  const sentSnapshot = snapshot(key, "t55", "A", { editVersion: 1 })
  enqueueDraftSave(sentSnapshot, saver, 0)
  await flushDraft(key)
  enqueueDraftSave(snapshot(key, "t55", "B", { editVersion: 2 }), saver, 400)
  // A's send succeeds while B is still in the 400ms debounce window.
  expect(completeDraftSend({ key, sentSnapshot, saver })).toBe(false)
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("B")
  expect(readStoredDraft(key)?.pending).toBe(true)
  await Bun.sleep(500)
  expect(savedTexts).toEqual(["A", "B"])
  expect(readStoredDraft(key)?.pending).toBe(false)
  expect(draftQueueStats().entries).toBe(0)
})

test("T55: a sent draft without newer content is consumed by an empty snapshot", async () => {
  const key = "octo:make:prompt:draft:t55-consume"
  const savedTexts: string[] = []
  let revision = 0
  const saver: DraftSaver = {
    save: async (input) => {
      revision += 1
      savedTexts.push((input.content as { text: string }).text)
      return { id: input.draftId, revision }
    },
  }
  const sentSnapshot = snapshot(key, "t55-consume", "sent", { editVersion: 1 })
  enqueueDraftSave(sentSnapshot, saver, 0)
  await flushDraft(key)
  expect(savedTexts).toEqual(["sent"])
  expect(readStoredDraft(key)?.pending).toBe(false)

  expect(completeDraftSend({ key, sentSnapshot, saver })).toBe(true)
  await Bun.sleep(50)
  expect(savedTexts).toEqual(["sent", ""])
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("")
  expect(readStoredDraft(key)?.pending).toBe(false)
  expect(draftQueueStats().entries).toBe(0)
})

test("T56: old send completion does not cancel a newer inflight save", async () => {
  const key = "octo:make:prompt:draft:t56"
  const gate = deferred()
  const savedTexts: string[] = []
  let saveCalls = 0
  const saver: DraftSaver = {
    save: async (input) => {
      saveCalls += 1
      if (saveCalls === 2) await gate.promise
      savedTexts.push((input.content as { text: string }).text)
      return { id: input.draftId, revision: saveCalls }
    },
  }
  const sentSnapshot = snapshot(key, "t56", "A", { editVersion: 1 })
  enqueueDraftSave(sentSnapshot, saver, 0)
  await flushDraft(key)
  enqueueDraftSave(snapshot(key, "t56", "B", { editVersion: 2 }), saver, 0)
  const running = flushDraft(key)
  await Bun.sleep(0)
  expect(saveCalls).toBe(2)
  expect(completeDraftSend({ key, sentSnapshot, saver })).toBe(false)
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("B")
  gate.resolve()
  await running
  await flushDraft(key)
  expect(savedTexts).toEqual(["A", "B"])
  expect(readStoredDraft(key)?.pending).toBe(false)
})

test("T59: network recovery, attachment failure and body edit keep the latest revision without duplicate body saves", async () => {
  const key = "octo:make:prompt:draft:t59"
  setDraftQueueState(key, { revision: 1, persisted: true, conflict: false })
  let saveCalls = 0
  let syncCalls = 0
  const savedTexts: string[] = []
  const saver: DraftSaver = {
    save: async (input) => {
      saveCalls += 1
      if (saveCalls === 1) throw new Error("network unavailable")
      savedTexts.push((input.content as { text: string }).text)
      return { id: input.draftId, revision: 2 }
    },
    syncAttachments: async () => {
      syncCalls += 1
      if (syncCalls === 1) throw new Error("attachment sync failed")
    },
  }
  enqueueDraftSave(
    snapshot(key, "t59", "v2", { editVersion: 2, revision: 1, persisted: true, attachments: [attachment()] }),
    saver,
    0,
  )
  await flushDraft(key)
  expect(saveCalls).toBe(1)
  // User edits again while the failed body is waiting for its retry timer.
  enqueueDraftSave(
    snapshot(key, "t59", "v3", { editVersion: 3, revision: 1, persisted: true, attachments: [attachment()] }),
    saver,
    0,
  )
  await flushDraft(key)
  expect(saveCalls).toBe(2)
  expect(syncCalls).toBe(1)
  expect(getDraftQueueState(key)?.revision).toBe(2)
  expect(getDraftQueueState(key)?.conflict).toBe(false)
  await Bun.sleep(900)
  expect(saveCalls).toBe(2)
  expect(savedTexts).toEqual(["v3"])
  expect(syncCalls).toBe(2)
  expect(readStoredDraft(key)?.pending).toBe(false)
  expect(getDraftQueueState(key)?.revision).toBe(2)
  expect(getDraftQueueState(key)?.conflict).toBe(false)
})

test("T62: 1000 normal saves release entries and keep state capacity bounded", async () => {
  const saver: DraftSaver = {
    save: async (input) => ({ id: input.draftId, revision: 1 }),
    syncAttachments: async () => {},
  }
  for (let index = 0; index < 1000; index += 1) {
    const key = `octo:make:prompt:draft:t62-${index}`
    enqueueDraftSave(
      snapshot(key, `t62-${index}`, `text ${index}`, {
        editVersion: 1,
        attachments: [attachment(index)],
      }),
      saver,
      0,
    )
    await flushDraft(key)
  }
  const stats = draftQueueStats()
  expect(stats.entries).toBe(0)
  expect(stats.states).toBeGreaterThan(0)
  expect(stats.states).toBeLessThanOrEqual(256)
})

test("T63: repeated permanent failures, re-edit and recovery do not leak timers or entries", async () => {
  const count = 40
  const keys = Array.from({ length: count }, (_, index) => `octo:make:prompt:draft:t63-${index}`)
  let failedSyncCalls = 0
  const failing: DraftSaver = {
    save: async (input) => ({ id: input.draftId, revision: 1 }),
    syncAttachments: async () => {
      failedSyncCalls += 1
      throw new Error("attachment sync failed")
    },
  }
  const largeText = "x".repeat(10000)
  for (const [index, key] of keys.entries()) {
    enqueueDraftSave(
      snapshot(key, `t63-${index}`, largeText, {
        editVersion: 1,
        attachments: [attachment(1), attachment(2), attachment(3)],
      }),
      failing,
      0,
    )
  }
  await Bun.sleep(3000)
  expect(failedSyncCalls).toBe(count * 3)
  expect(draftQueueStats().entries).toBe(0)

  let recovered = 0
  const succeeding: DraftSaver = {
    save: async (input) => {
      recovered += 1
      return { id: input.draftId, revision: 2 }
    },
    syncAttachments: async () => {},
  }
  for (const [index, key] of keys.entries()) {
    enqueueDraftSave(
      snapshot(key, `t63-${index}`, `recovered ${index}`, {
        editVersion: 2,
        attachments: [attachment(1)],
      }),
      succeeding,
      0,
    )
  }
  await Promise.all(keys.map((key) => flushDraft(key)))
  expect(recovered).toBe(count)
  expect(draftQueueStats().entries).toBe(0)
  const callsAfterRecovery = failedSyncCalls
  await Bun.sleep(300)
  expect(failedSyncCalls).toBe(callsAfterRecovery)
  expect(draftQueueStats().entries).toBe(0)
})

test("T64: sending a draft that is still saving consumes it after the save settles", async () => {
  const key = "octo:make:prompt:draft:t64"
  const gate = deferred()
  const savedTexts: string[] = []
  let saveCalls = 0
  const saver: DraftSaver = {
    save: async (input) => {
      saveCalls += 1
      if (saveCalls === 1) await gate.promise
      savedTexts.push((input.content as { text: string }).text)
      return { id: input.draftId, revision: saveCalls }
    },
  }
  const sentSnapshot = snapshot(key, "t64", "A", { editVersion: 1 })
  enqueueDraftSave(sentSnapshot, saver, 0)
  const running = flushDraft(key)
  await Bun.sleep(0)
  expect(saveCalls).toBe(1)
  expect(completeDraftSend({ key, sentSnapshot, saver })).toBe(true)

  gate.resolve()
  await running
  await flushDraft(key)
  expect(savedTexts).toEqual(["A", ""])
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("")
  expect(readStoredDraft(key)?.pending).toBe(false)
  expect(draftQueueStats().entries).toBe(0)
})

test("T64: send success during an in-flight attachment sync is consumed after sync settles", async () => {
  const key = "octo:make:prompt:draft:t64-attachment"
  const gate = deferred()
  const savedTexts: string[] = []
  let saveCalls = 0
  let syncCalls = 0
  const saver: DraftSaver = {
    save: async (input) => {
      saveCalls += 1
      savedTexts.push((input.content as { text: string }).text)
      return { id: input.draftId, revision: saveCalls }
    },
    syncAttachments: async () => {
      syncCalls += 1
      if (syncCalls === 1) await gate.promise
    },
  }
  const sentSnapshot = snapshot(key, "t64-attachment", "A", { editVersion: 1 })
  enqueueDraftSave(sentSnapshot, saver, 0)
  const running = flushDraft(key)
  await Bun.sleep(0)
  expect(syncCalls).toBe(1)
  expect(completeDraftSend({ key, sentSnapshot, saver })).toBe(true)

  gate.resolve()
  await running
  await flushDraft(key)
  expect(savedTexts).toEqual(["A", ""])
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("")
  expect(readStoredDraft(key)?.pending).toBe(false)
  expect(draftQueueStats().entries).toBe(0)
})

test("T64: send success during body retry backoff is consumed after the retry settles", async () => {
  const key = "octo:make:prompt:draft:t64-body-backoff"
  const savedTexts: string[] = []
  let saveCalls = 0
  const saver: DraftSaver = {
    save: async (input) => {
      saveCalls += 1
      if (saveCalls === 1) throw new Error("network unavailable")
      savedTexts.push((input.content as { text: string }).text)
      return { id: input.draftId, revision: saveCalls }
    },
  }
  const sentSnapshot = snapshot(key, "t64-body-backoff", "A", { editVersion: 1 })
  enqueueDraftSave(sentSnapshot, saver, 0)
  await Bun.sleep(50)
  expect(saveCalls).toBe(1)
  expect(completeDraftSend({ key, sentSnapshot, saver })).toBe(true)
  await Bun.sleep(900)
  await flushDraft(key)
  expect(savedTexts).toEqual(["A", ""])
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("")
  expect(readStoredDraft(key)?.pending).toBe(false)
  expect(draftQueueStats().entries).toBe(0)
})

test("T64: send success during attachment retry backoff is consumed after the retry settles", async () => {
  const key = "octo:make:prompt:draft:t64-attachment-backoff"
  const savedTexts: string[] = []
  let saveCalls = 0
  let syncCalls = 0
  const saver: DraftSaver = {
    save: async (input) => {
      saveCalls += 1
      savedTexts.push((input.content as { text: string }).text)
      return { id: input.draftId, revision: saveCalls }
    },
    syncAttachments: async () => {
      syncCalls += 1
      if (syncCalls === 1) throw new Error("attachment sync failed")
    },
  }
  const sentSnapshot = snapshot(key, "t64-attachment-backoff", "A", {
    editVersion: 1,
    attachments: [attachment()],
  })
  enqueueDraftSave(sentSnapshot, saver, 0)
  await Bun.sleep(50)
  expect(syncCalls).toBe(1)
  expect(completeDraftSend({ key, sentSnapshot, saver })).toBe(true)
  await Bun.sleep(900)
  await flushDraft(key)
  expect(savedTexts).toEqual(["A", ""])
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("")
  expect(readStoredDraft(key)?.pending).toBe(false)
  expect(draftQueueStats().entries).toBe(0)
})

test("T65: new input while a sent version waits for consumption is preserved", async () => {
  const key = "octo:make:prompt:draft:t65"
  const gate = deferred()
  const savedTexts: string[] = []
  let saveCalls = 0
  const saver: DraftSaver = {
    save: async (input) => {
      saveCalls += 1
      if (saveCalls === 1) await gate.promise
      savedTexts.push((input.content as { text: string }).text)
      return { id: input.draftId, revision: saveCalls }
    },
  }
  const sentSnapshot = snapshot(key, "t65", "A", { editVersion: 1 })
  enqueueDraftSave(sentSnapshot, saver, 0)
  const running = flushDraft(key)
  await Bun.sleep(0)
  expect(completeDraftSend({ key, sentSnapshot, saver })).toBe(true)

  enqueueDraftSave(snapshot(key, "t65", "B", { editVersion: 2 }), saver, 0)
  gate.resolve()
  await running
  await flushDraft(key)
  expect(savedTexts).toEqual(["A", "B"])
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("B")
  expect(readStoredDraft(key)?.pending).toBe(false)
  expect(draftQueueStats().entries).toBe(0)
})

test("T66: same-version duplicate enqueue during attachment backoff is idempotent", async () => {
  const key = "octo:make:prompt:draft:t66"
  let bodySaves = 0
  const syncTimes: number[] = []
  const saver: DraftSaver = {
    save: async (input) => {
      bodySaves += 1
      return { id: input.draftId, revision: 1 }
    },
    syncAttachments: async () => {
      syncTimes.push(Date.now())
      throw new Error("attachment sync failed")
    },
  }
  const sentSnapshot = snapshot(key, "t66", "body", { editVersion: 1, attachments: [attachment()] })
  enqueueDraftSave(sentSnapshot, saver, 0)
  await Bun.sleep(50)
  expect(bodySaves).toBe(1)
  expect(syncTimes).toHaveLength(1)

  for (let index = 0; index < 10; index += 1) {
    enqueueDraftSave({ ...sentSnapshot, generation: index + 2 }, saver, 0)
  }
  await Bun.sleep(2700)
  expect(bodySaves).toBe(1)
  expect(syncTimes).toHaveLength(3)
  const offsets = syncTimes.map((time) => time - syncTimes[0])
  expect(offsets[1]).toBeGreaterThanOrEqual(700)
  expect(offsets[2] - offsets[1]).toBeGreaterThanOrEqual(1500)
  expect(draftQueueStats().entries).toBe(0)
})

test("T66: remounting the same settled content with a new generation is idempotent", async () => {
  const key = "octo:make:prompt:draft:t66-remount"
  let bodySaves = 0
  const saver: DraftSaver = {
    save: async (input) => {
      bodySaves += 1
      return { id: input.draftId, revision: 1 }
    },
  }
  const settled = snapshot(key, "t66-remount", "settled", { editVersion: 1 })
  enqueueDraftSave(settled, saver, 0)
  await flushDraft(key)
  expect(bodySaves).toBe(1)
  enqueueDraftSave({ ...settled, generation: 9 }, saver, 0)
  await flushDraft(key)
  expect(bodySaves).toBe(1)
  expect(draftQueueStats().entries).toBe(0)
})

test("T67: a real edit during attachment failure saves the latest content with a new retry budget", async () => {
  const key = "octo:make:prompt:draft:t67"
  let bodySaves = 0
  let syncCalls = 0
  const savedTexts: string[] = []
  const saver: DraftSaver = {
    save: async (input) => {
      bodySaves += 1
      savedTexts.push((input.content as { text: string }).text)
      return { id: input.draftId, revision: bodySaves }
    },
    syncAttachments: async () => {
      syncCalls += 1
      if (syncCalls <= 2) throw new Error("attachment sync failed")
    },
  }
  enqueueDraftSave(
    snapshot(key, "t67", "old", { editVersion: 1, attachments: [attachment(1)] }),
    saver,
    0,
  )
  await Bun.sleep(50)
  expect(bodySaves).toBe(1)
  expect(syncCalls).toBe(1)

  enqueueDraftSave(
    snapshot(key, "t67", "new", { editVersion: 2, attachments: [attachment(2)] }),
    saver,
    0,
  )
  await flushDraft(key)
  expect(bodySaves).toBe(2)
  expect(syncCalls).toBe(2)
  expect(savedTexts).toEqual(["old", "new"])

  await Bun.sleep(900)
  expect(bodySaves).toBe(2)
  expect(syncCalls).toBe(3)
  const stored = readStoredDraft(key)
  expect((stored?.content as { text: string }).text).toBe("new")
  expect(stored?.attachments[0]?.filename).toBe("file-2.png")
  expect(stored?.pending).toBe(false)
  expect(draftQueueStats().entries).toBe(0)
})

test("T69: old send success does not clear a newer rich-text reference version", async () => {
  const key = "octo:make:prompt:draft:t69"
  const savedPaths: Array<string | undefined> = []
  let saveCalls = 0
  const saver: DraftSaver = {
    save: async (input) => {
      saveCalls += 1
      savedPaths.push(firstMentionPath(input.content))
      return { id: input.draftId, revision: saveCalls }
    },
  }
  const sent = mentionSnapshot(key, "t69", "@design", "/tmp/file-a.pb", 1)
  const newer = mentionSnapshot(key, "t69", "@design", "/tmp/file-b.pb", 2)
  enqueueDraftSave(newer, saver, 400)
  expect(completeDraftSend({ key, sentSnapshot: sent, saver })).toBe(false)
  expect(firstMentionPath(readStoredDraft(key)?.content)).toBe("/tmp/file-b.pb")
  await flushDraft(key)
  expect(savedPaths).toEqual(["/tmp/file-b.pb"])
  expect(draftQueueStats().entries).toBe(0)

  // Same editVersion but a different rich-text document must also be protected.
  const keySameVersion = "octo:make:prompt:draft:t69-same-version"
  const sentSameVersion = mentionSnapshot(keySameVersion, "t69b", "@design", "/tmp/file-a.pb", 1)
  const changedSameVersion = mentionSnapshot(keySameVersion, "t69b", "@design", "/tmp/file-b.pb", 1)
  enqueueDraftSave(sentSameVersion, saver, 0)
  await flushDraft(keySameVersion)
  enqueueDraftSave(changedSameVersion, saver, 0)
  await flushDraft(keySameVersion)
  expect(completeDraftSend({ key: keySameVersion, sentSnapshot: sentSameVersion, saver })).toBe(false)
  expect(firstMentionPath(readStoredDraft(keySameVersion)?.content)).toBe("/tmp/file-b.pb")
  expect(draftQueueStats().entries).toBe(0)
})

test("T72: 1000 drafts with duplicates, send consumption and attachment recovery stay bounded", async () => {
  const saveCounts = new Map<string, number>()
  const normalSaver: DraftSaver = {
    save: async (input) => {
      const count = (saveCounts.get(input.key) ?? 0) + 1
      saveCounts.set(input.key, count)
      return { id: input.draftId, revision: count }
    },
    syncAttachments: async () => {},
  }
  for (let index = 0; index < 1000; index += 1) {
    const key = `octo:make:prompt:draft:t72-${index}`
    const value = snapshot(key, `t72-${index}`, `text ${index}`, {
      editVersion: 1,
      attachments: index % 10 === 0 ? [attachment(index)] : [],
    })
    enqueueDraftSave(value, normalSaver, 0)
    if (index % 100 === 0) {
      for (let duplicate = 0; duplicate < 3; duplicate += 1) enqueueDraftSave(value, normalSaver, 0)
    }
    await flushDraft(key)
  }
  for (let index = 0; index < 1000; index += 100) {
    const key = `octo:make:prompt:draft:t72-${index}`
    const sent = snapshot(key, `t72-${index}`, `text ${index}`, {
      editVersion: 1,
      attachments: index % 10 === 0 ? [attachment(index)] : [],
    })
    expect(completeDraftSend({ key, sentSnapshot: sent, saver: normalSaver })).toBe(true)
    await flushDraft(key)
  }
  for (let index = 0; index < 1000; index += 1) {
    const key = `octo:make:prompt:draft:t72-${index}`
    expect(saveCounts.get(key)).toBe(index % 100 === 0 ? 2 : 1)
  }
  expect(draftQueueStats().entries).toBe(0)

  const failKeys = Array.from({ length: 5 }, (_, index) => `octo:make:prompt:draft:t72-fail-${index}`)
  let failedSyncCalls = 0
  const failing: DraftSaver = {
    save: async (input) => ({ id: input.draftId, revision: 1 }),
    syncAttachments: async () => {
      failedSyncCalls += 1
      throw new Error("attachment sync failed")
    },
  }
  for (const [index, key] of failKeys.entries()) {
    enqueueDraftSave(
      snapshot(key, `t72-fail-${index}`, `fail ${index}`, {
        editVersion: 1,
        attachments: [attachment(index)],
      }),
      failing,
      0,
    )
  }
  await Bun.sleep(3000)
  expect(failedSyncCalls).toBe(15)
  expect(draftQueueStats().entries).toBe(0)

  let recovered = 0
  const succeeding: DraftSaver = {
    save: async (input) => {
      recovered += 1
      return { id: input.draftId, revision: 2 }
    },
    syncAttachments: async () => {},
  }
  for (const [index, key] of failKeys.entries()) {
    enqueueDraftSave(
      snapshot(key, `t72-fail-${index}`, `recovered ${index}`, {
        editVersion: 2,
        attachments: [attachment(index)],
      }),
      succeeding,
      0,
    )
  }
  await Promise.all(failKeys.map((key) => flushDraft(key)))
  expect(recovered).toBe(5)
  const stats = draftQueueStats()
  expect(stats.entries).toBe(0)
  expect(stats.states).toBeLessThanOrEqual(256)
})

test("T73: reloading the same draft while it is saving keeps the confirmed revision", async () => {
  const key = "octo:make:prompt:draft:t73"
  const gate = deferred()
  const baseRevisions: Array<number | undefined> = []
  let saveCalls = 0
  let serverRevision = 5
  const saver: DraftSaver = {
    save: async (input, state) => {
      saveCalls += 1
      baseRevisions.push(state.revision)
      if (saveCalls === 1) await gate.promise
      serverRevision += 1
      return { id: input.draftId, revision: serverRevision }
    },
  }
  setDraftQueueState(key, { revision: 5, persisted: true, conflict: false })
  const first = snapshot(key, "t73", "A", { editVersion: 1, revision: 5, persisted: true })
  enqueueDraftSave(first, saver, 0)
  const running = flushDraft(key)
  await Bun.sleep(0)
  expect(saveCalls).toBe(1)

  // Reload the same draft and re-enqueue the same content while the save is in flight.
  setDraftQueueState(key, { revision: 5, persisted: true, conflict: false })
  enqueueDraftSave(first, saver, 0)
  gate.resolve()
  await running
  expect(getDraftQueueState(key)?.revision).toBe(6)
  expect(readStoredDraft(key)?.revision).toBe(6)
  expect(serverRevision).toBe(6)
  expect(draftQueueStats().entries).toBe(0)

  const next = snapshot(key, "t73", "B", { editVersion: 2, revision: 6, persisted: true })
  enqueueDraftSave(next, saver, 0)
  await flushDraft(key)
  expect(baseRevisions).toEqual([5, 6])
  expect(getDraftQueueState(key)?.revision).toBe(7)
  expect(getDraftQueueState(key)?.conflict).toBe(false)
  expect(readStoredDraft(key)?.pending).toBe(false)
})

test("T74: a late load result cannot roll back a confirmed revision or overwrite newer content", async () => {
  const key = "octo:make:prompt:draft:t74"
  let serverRevision = 5
  const saver: DraftSaver = {
    save: async (input) => {
      serverRevision += 1
      return { id: input.draftId, revision: serverRevision }
    },
  }
  setDraftQueueState(key, { revision: 5, persisted: true, conflict: false })
  const latest = snapshot(key, "t74", "latest", { editVersion: 1, revision: 5, persisted: true })
  enqueueDraftSave(latest, saver, 0)
  await flushDraft(key)
  expect(getDraftQueueState(key)?.revision).toBe(6)
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("latest")

  // The older load response (revision=5) arrives after the save response (6).
  setDraftQueueState(key, { revision: 5, persisted: true, conflict: false })
  expect(getDraftQueueState(key)?.revision).toBe(6)
  expect(readStoredDraft(key)?.revision).toBe(6)
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("latest")

  const baseRevisions: Array<number | undefined> = []
  const nextSaver: DraftSaver = {
    save: async (input, state) => {
      baseRevisions.push(state.revision)
      serverRevision += 1
      return { id: input.draftId, revision: serverRevision }
    },
  }
  enqueueDraftSave(snapshot(key, "t74", "next", { editVersion: 2, revision: 6, persisted: true }), nextSaver, 0)
  await flushDraft(key)
  expect(baseRevisions).toEqual([6])
})

test("T75: A→B→A switching while A is saving keeps A's new edit and revision", async () => {
  const keyA = "octo:make:prompt:draft:t75-a"
  const keyB = "octo:make:prompt:draft:t75-b"
  const gate = deferred()
  const baseRevisionsA: Array<number | undefined> = []
  let saveCallsA = 0
  let serverRevisionA = 5
  const saverA: DraftSaver = {
    save: async (input, state) => {
      saveCallsA += 1
      baseRevisionsA.push(state.revision)
      if (saveCallsA === 1) await gate.promise
      serverRevisionA += 1
      return { id: input.draftId, revision: serverRevisionA }
    },
  }
  const baseRevisionsB: Array<number | undefined> = []
  const saverB: DraftSaver = {
    save: async (input, state) => {
      baseRevisionsB.push(state.revision)
      return { id: input.draftId, revision: 6 }
    },
  }
  setDraftQueueState(keyA, { revision: 5, persisted: true, conflict: false })
  setDraftQueueState(keyB, { revision: 5, persisted: true, conflict: false })
  const a1 = snapshot(keyA, "t75-a", "A1", { editVersion: 1, revision: 5, persisted: true })
  enqueueDraftSave(a1, saverA, 0)
  const runningA = flushDraft(keyA)
  await Bun.sleep(0)

  enqueueDraftSave(snapshot(keyB, "t75-b", "B1", { editVersion: 1, revision: 5, persisted: true }), saverB, 0)
  await flushDraft(keyB)

  // Return to A, reload the old revision, and type new content before A1 finishes.
  setDraftQueueState(keyA, { revision: 5, persisted: true, conflict: false })
  enqueueDraftSave(snapshot(keyA, "t75-a", "A2", { editVersion: 2, revision: 5, persisted: true }), saverA, 0)
  gate.resolve()
  await runningA
  await flushDraft(keyA)

  expect(baseRevisionsA).toEqual([5, 6])
  expect(baseRevisionsB).toEqual([5])
  expect(getDraftQueueState(keyA)?.revision).toBe(7)
  expect(getDraftQueueState(keyA)?.conflict).toBe(false)
  expect((readStoredDraft(keyA)?.content as { text: string }).text).toBe("A2")
  expect(readStoredDraft(keyA)?.pending).toBe(false)
  expect(draftQueueStats().entries).toBe(0)
})

test("T76: a real other-client revision change still conflicts and is not overwritten", async () => {
  const key = "octo:make:prompt:draft:t76"
  setDraftQueueState(key, { revision: 5, persisted: true, conflict: false })
  let serverRevision = 5
  let serverContent = "server-5"
  const saver: DraftSaver = {
    save: async (input, state) => {
      if (state.revision !== serverRevision) {
        throw { data: { code: "DRAFT_REVISION_CONFLICT", message: "Draft revision changed" } }
      }
      serverRevision += 1
      serverContent = (input.content as { text: string }).text
      return { id: input.draftId, revision: serverRevision }
    },
  }
  // Another client updates the server before this client saves.
  serverRevision = 6
  serverContent = "other-client"
  enqueueDraftSave(
    snapshot(key, "t76", "local", { editVersion: 1, revision: 5, persisted: true }),
    saver,
    0,
  )
  await flushDraft(key)
  expect(getDraftQueueState(key)?.conflict).toBe(true)
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("local")
  expect(serverRevision).toBe(6)
  expect(serverContent).toBe("other-client")

  // Same/older revision and the other client's revision must not clear the
  // conflict while local pending content is still based on revision 5.
  setDraftQueueState(key, { revision: 5, persisted: true, conflict: false })
  expect(getDraftQueueState(key)?.conflict).toBe(true)
  setDraftQueueState(key, { revision: 6, persisted: true, conflict: false })
  expect(getDraftQueueState(key)?.conflict).toBe(true)
  expect(getDraftQueueState(key)?.revision).toBe(5)

  enqueueDraftSave(
    snapshot(key, "t76", "local2", { editVersion: 2, revision: 6, persisted: true }),
    saver,
    0,
  )
  await flushDraft(key)
  expect(serverRevision).toBe(6)
  expect(serverContent).toBe("other-client")
  expect(getDraftQueueState(key)?.conflict).toBe(true)
})

test("T77: reload during attachment sync and pending send consumption keeps revision and protects new content", async () => {
  // A: same version reload while sync retry is pending keeps the retry budget,
  // then the pending send consumption still clears the sent draft.
  const keyA = "octo:make:prompt:draft:t77-a"
  let serverRevisionA = 5
  let bodySavesA = 0
  let syncCallsA = 0
  const syncTimesA: number[] = []
  const saverA: DraftSaver = {
    save: async (input) => {
      bodySavesA += 1
      serverRevisionA += 1
      return { id: input.draftId, revision: serverRevisionA }
    },
    syncAttachments: async () => {
      syncCallsA += 1
      syncTimesA.push(Date.now())
      if (syncCallsA === 1) throw new Error("attachment sync failed")
    },
  }
  setDraftQueueState(keyA, { revision: 5, persisted: true, conflict: false })
  const sentA = snapshot(keyA, "t77-a", "A", {
    editVersion: 1,
    revision: 5,
    persisted: true,
    attachments: [attachment()],
  })
  enqueueDraftSave(sentA, saverA, 0)
  await Bun.sleep(50)
  expect(bodySavesA).toBe(1)
  expect(syncCallsA).toBe(1)
  expect(completeDraftSend({ key: keyA, sentSnapshot: sentA, saver: saverA })).toBe(true)

  setDraftQueueState(keyA, { revision: 5, persisted: true, conflict: false })
  enqueueDraftSave(sentA, saverA, 0)
  expect(getDraftQueueState(keyA)?.revision).toBe(6)
  await Bun.sleep(850)
  await flushDraft(keyA)
  expect(syncCallsA).toBeGreaterThanOrEqual(2)
  expect(syncTimesA[1] - syncTimesA[0]).toBeGreaterThanOrEqual(700)
  expect((readStoredDraft(keyA)?.content as { text: string }).text).toBe("")
  expect(getDraftQueueState(keyA)?.revision).toBe(serverRevisionA)
  expect(getDraftQueueState(keyA)?.conflict).toBe(false)
  expect(draftQueueStats().entries).toBe(0)

  // B: a new edit during sync retry clears the old consume intent and is not
  // cleared by the old send completion.
  const keyB = "octo:make:prompt:draft:t77-b"
  let serverRevisionB = 5
  let bodySavesB = 0
  let syncCallsB = 0
  const saverB: DraftSaver = {
    save: async (input) => {
      bodySavesB += 1
      serverRevisionB += 1
      return { id: input.draftId, revision: serverRevisionB }
    },
    syncAttachments: async (input) => {
      syncCallsB += 1
      if ((input.content as { text: string }).text === "A" && syncCallsB === 1) {
        throw new Error("attachment sync failed")
      }
    },
  }
  setDraftQueueState(keyB, { revision: 5, persisted: true, conflict: false })
  const sentB = snapshot(keyB, "t77-b", "A", {
    editVersion: 1,
    revision: 5,
    persisted: true,
    attachments: [attachment(1)],
  })
  enqueueDraftSave(sentB, saverB, 0)
  await Bun.sleep(50)
  expect(bodySavesB).toBe(1)
  expect(completeDraftSend({ key: keyB, sentSnapshot: sentB, saver: saverB })).toBe(true)
  setDraftQueueState(keyB, { revision: 5, persisted: true, conflict: false })
  enqueueDraftSave(
    snapshot(keyB, "t77-b", "B", {
      editVersion: 2,
      revision: 6,
      persisted: true,
      attachments: [attachment(2)],
    }),
    saverB,
    0,
  )
  await flushDraft(keyB)
  expect((readStoredDraft(keyB)?.content as { text: string }).text).toBe("B")
  expect(getDraftQueueState(keyB)?.revision).toBe(7)
  expect(getDraftQueueState(keyB)?.conflict).toBe(false)
  expect(bodySavesB).toBe(2)
  expect(draftQueueStats().entries).toBe(0)
})
