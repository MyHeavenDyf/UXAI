import { beforeEach, expect, test } from "bun:test"
import { isLocalOnlyDraft, resolveDraftRestore, restoreDraftParts } from "./draft-restore"
import {
  enqueueDraftSave,
  flushDraft,
  getDraftQueueState,
  hasActiveDraftWork,
  markDraftConflict,
  resetDraftQueue,
  setDraftQueueState,
  type DraftSnapshot,
  type DraftSaver,
} from "./draft-queue"
import { readStoredDraft, writeStoredDraft } from "./draft-storage"

beforeEach(() => {
  resetDraftQueue()
  localStorage.clear()
})

const image = { id: "img-1", filename: "photo.png", mime: "image/png", path: "/tmp/photo.png" }
const file = { id: "file-1", filename: "report.pdf", mime: "application/pdf", path: "/tmp/report.pdf" }

function textDoc(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
  }
}

function mentionDoc(path: string) {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "mention", attrs: { type: "file", filename: "design.pb", path } },
        ],
      },
    ],
  }
}

function snapshot(key: string, draftId: string, text: string, extra?: Partial<DraftSnapshot>): DraftSnapshot {
  return {
    key,
    scope: key.includes(":insight:") ? "insight" : "make",
    draftId,
    projectId: "p1",
    groupId: "g1",
    directory: "/tmp/a",
    content: { text, files: [], doc: textDoc(text) },
    previewText: text,
    nonEmpty: text.trim().length > 0,
    attachments: [],
    generation: 1,
    editVersion: 1,
    at: Date.now(),
    ...extra,
  }
}

function writeLocal(
  key: string,
  draftId: string,
  text: string,
  revision: number,
  pending: boolean,
  extra?: { doc?: unknown; attachments?: unknown[]; editVersion?: number },
) {
  writeStoredDraft(key, {
    draftId,
    revision,
    content: { text, files: [], doc: extra?.doc ?? textDoc(text) },
    attachments: extra?.attachments ?? [],
    pending,
    editVersion: extra?.editVersion ?? 1,
    at: Date.now(),
  })
}

function restoreFromServer(
  key: string,
  server: { revision: number; text: string; doc?: unknown; attachments?: unknown[] },
) {
  const stored = readStoredDraft(key)
  const state = getDraftQueueState(key)
  const localHasContent =
    !!stored &&
    (!!stored.content.doc || stored.content.text.trim().length > 0 || stored.attachments.length > 0)
  const serverEmpty = !server.text.trim() && !server.doc && (server.attachments?.length ?? 0) === 0
  return resolveDraftRestore({
    serverRevision: server.revision,
    queueRevision: state?.revision,
    localRevision: stored?.revision,
    localPending: stored?.pending === true,
    localHasContent,
    serverEmpty,
    queueConflict: state?.conflict === true,
    queueBusy: hasActiveDraftWork(key),
    hasLocal: !!stored,
    local: stored
      ? {
          doc: stored.content.doc,
          text: stored.content.text,
          attachments: stored.attachments as unknown[],
        }
      : undefined,
    serverDoc: server.doc,
    serverText: server.text,
    serverAttachments: server.attachments ?? [],
    fromText: (text) => textDoc(text),
  })
}

test("T46: a server draft with only attachments restores them without text or doc", () => {
  const restored = restoreDraftParts({
    useLocal: false,
    serverText: "",
    serverAttachments: [image, file],
    fromText: () => undefined,
  })
  expect(restored.text).toBe("")
  expect(restored.doc).toBeUndefined()
  expect(restored.attachments).toEqual([image, file])
})

test("T46: local pending content still wins over the server copy", () => {
  const restored = restoreDraftParts({
    useLocal: true,
    local: { doc: { type: "doc" }, text: "local text", attachments: [image] },
    serverDoc: { type: "doc" },
    serverText: "server text",
    serverAttachments: [file],
    fromText: () => undefined,
  })
  expect(restored.text).toBe("local text")
  expect(restored.attachments).toEqual([image])
})

test("T46: a text-only server draft still derives the doc and restores attachments", () => {
  const restored = restoreDraftParts({
    useLocal: false,
    serverText: "hello",
    serverAttachments: [image],
    fromText: (value) => ({ type: "doc", value }),
  })
  expect(restored.text).toBe("hello")
  expect(restored.doc).toEqual({ type: "doc", value: "hello" })
  expect(restored.attachments).toEqual([image])
})

test("T46: multiple attachments are restored without loss", () => {
  const attachments = [image, file, { ...image, id: "img-2" }]
  const restored = restoreDraftParts({
    useLocal: false,
    serverText: "",
    serverAttachments: attachments,
    fromText: () => undefined,
  })
  expect(restored.attachments.map((a) => a.id)).toEqual(["img-1", "file-1", "img-2"])
})

test("T78: a stale revision 5 response cannot overwrite revision 6 latest content", async () => {
  const key = "octo:make:prompt:draft:t78"
  setDraftQueueState(key, { revision: 5, persisted: true, conflict: false })
  writeLocal(key, "t78", "old", 5, false, { editVersion: 1 })
  let serverRevision = 5
  const serverContent = new Map<string, string>()
  const baseRevisions: Array<number | undefined> = []
  const saver: DraftSaver = {
    save: async (input, state) => {
      baseRevisions.push(state.revision)
      serverRevision += 1
      serverContent.set(input.key, (input.content as { text: string }).text)
      return { id: input.draftId, revision: serverRevision }
    },
  }
  enqueueDraftSave(
    snapshot(key, "t78", "latest", { editVersion: 2, revision: 5, persisted: true }),
    saver,
    0,
  )
  await flushDraft(key)
  expect(getDraftQueueState(key)?.revision).toBe(6)
  expect(readStoredDraft(key)?.revision).toBe(6)

  // The earlier read response (revision=5, content=old) arrives after the save.
  const restored = restoreFromServer(key, { revision: 5, text: "old" })
  expect(restored.staleServer).toBe(true)
  expect(restored.useLocal).toBe(true)
  expect(restored.text).toBe("latest")

  const editor = `${restored.text}!`
  enqueueDraftSave(
    snapshot(key, "t78", editor, { editVersion: 3, revision: 6, persisted: true }),
    saver,
    0,
  )
  await flushDraft(key)
  expect(baseRevisions).toEqual([5, 6])
  expect(serverContent.get(key)).toBe("latest!")
  expect(getDraftQueueState(key)?.revision).toBe(7)
  expect((readStoredDraft(key)?.content as { text: string }).text).toBe("latest!")
})

test("T79: confirmed empty revision 6 blocks stale revision 5 text and attachments", () => {
  const key = "octo:insight:prompt:draft:t79"
  setDraftQueueState(key, { revision: 6, persisted: true, conflict: false })
  writeLocal(key, "t79", "", 6, false, { doc: textDoc(""), editVersion: 2 })
  const restored = restoreFromServer(key, {
    revision: 5,
    text: "old",
    attachments: [image, file],
  })
  expect(restored.staleServer).toBe(true)
  expect(restored.useLocal).toBe(true)
  expect(restored.text).toBe("")
  expect(restored.attachments).toEqual([])
})

test("T80: revision 6 rich-text references and attachments win over a stale revision 5 response", () => {
  const key = "octo:make:prompt:draft:t80"
  setDraftQueueState(key, { revision: 6, persisted: true, conflict: false })
  const localAttachment = { ...file, id: "file-b", path: "/tmp/file-b.pb", filename: "file-b.pb" }
  writeLocal(key, "t80", "@design", 6, false, {
    doc: mentionDoc("/tmp/file-b.pb"),
    attachments: [localAttachment],
    editVersion: 2,
  })
  const restored = restoreFromServer(key, {
    revision: 5,
    text: "@design",
    doc: mentionDoc("/tmp/file-a.pb"),
    attachments: [{ ...file, id: "file-a", path: "/tmp/file-a.pb", filename: "file-a.pb" }],
  })
  expect(restored.staleServer).toBe(true)
  expect(restored.useLocal).toBe(true)
  expect(restored.doc).toEqual(mentionDoc("/tmp/file-b.pb"))
  expect(restored.attachments).toEqual([localAttachment])
})

test("T81: a truly newer server revision restores clean local content and protects unsaved local content", async () => {
  const cleanKey = "octo:make:prompt:draft:t81-clean"
  setDraftQueueState(cleanKey, { revision: 6, persisted: true, conflict: false })
  writeLocal(cleanKey, "t81-clean", "local-old", 6, false)
  setDraftQueueState(cleanKey, { revision: 7, persisted: true, conflict: false })
  const clean = restoreFromServer(cleanKey, { revision: 7, text: "server-new" })
  expect(clean.useLocal).toBe(false)
  expect(clean.text).toBe("server-new")
  expect(clean.conflict).toBe(false)
  expect(getDraftQueueState(cleanKey)?.revision).toBe(7)

  const dirtyKey = "octo:insight:prompt:draft:t81-dirty"
  setDraftQueueState(dirtyKey, { revision: 6, persisted: true, conflict: false })
  writeLocal(dirtyKey, "t81-dirty", "local-unsaved", 6, true)
  setDraftQueueState(dirtyKey, { revision: 7, persisted: true, conflict: false })
  const dirty = restoreFromServer(dirtyKey, { revision: 7, text: "server-new" })
  expect(dirty.useLocal).toBe(true)
  expect(dirty.text).toBe("local-unsaved")
  expect(dirty.conflict).toBe(true)
  markDraftConflict(dirtyKey)

  let saveCalls = 0
  const saver: DraftSaver = {
    save: async (input) => {
      saveCalls += 1
      return { id: input.draftId, revision: 8 }
    },
  }
  enqueueDraftSave(
    snapshot(dirtyKey, "t81-dirty", "local-unsaved!", {
      editVersion: 2,
      revision: 7,
      persisted: true,
    }),
    saver,
    0,
  )
  await flushDraft(dirtyKey)
  expect(saveCalls).toBe(0)
  expect(getDraftQueueState(dirtyKey)?.conflict).toBe(true)
})

test("T82: Make and Insight A→B→A switching with out-of-order reads stays consistent", async () => {
  for (const scope of ["make", "insight"] as const) {
    const keyA = `octo:${scope}:prompt:draft:A`
    const keyB = `octo:${scope}:prompt:draft:B`
    setDraftQueueState(keyA, { revision: 5, persisted: true, conflict: false })
    setDraftQueueState(keyB, { revision: 2, persisted: true, conflict: false })
    writeLocal(keyA, "A", "A-old", 5, false, { editVersion: 1 })
    writeLocal(keyB, "B", "B-old", 2, false, { editVersion: 1 })
    const serverContent = new Map<string, string>()
    const baseRevisions = new Map<string, Array<number | undefined>>()
    const saver: DraftSaver = {
      save: async (input, state) => {
        baseRevisions.set(input.key, [...(baseRevisions.get(input.key) ?? []), state.revision])
        const base = state.revision ?? 0
        serverContent.set(input.key, (input.content as { text: string }).text)
        return { id: input.draftId, revision: base + 1 }
      },
    }
    enqueueDraftSave(
      snapshot(keyA, "A", "A-latest", { editVersion: 2, revision: 5, persisted: true }),
      saver,
      0,
    )
    await flushDraft(keyA)
    enqueueDraftSave(
      snapshot(keyB, "B", "B-latest", { editVersion: 2, revision: 2, persisted: true }),
      saver,
      0,
    )
    await flushDraft(keyB)

    const staleA1 = restoreFromServer(keyA, { revision: 5, text: "A-old" })
    expect(staleA1.useLocal).toBe(true)
    expect(staleA1.text).toBe("A-latest")
    const staleB = restoreFromServer(keyB, { revision: 2, text: "B-old" })
    expect(staleB.useLocal).toBe(true)
    expect(staleB.text).toBe("B-latest")
    const staleA2 = restoreFromServer(keyA, { revision: 5, text: "A-old" })
    expect(staleA2.useLocal).toBe(true)
    expect(staleA2.text).toBe("A-latest")

    enqueueDraftSave(
      snapshot(keyA, "A", `${staleA2.text}!`, {
        editVersion: 3,
        revision: 6,
        persisted: true,
      }),
      saver,
      0,
    )
    await flushDraft(keyA)
    expect(baseRevisions.get(keyA)).toEqual([5, 6])
    expect(serverContent.get(keyA)).toBe("A-latest!")
    expect(serverContent.get(keyB)).toBe("B-latest")
    expect(getDraftQueueState(keyA)?.revision).toBe(7)
    expect(getDraftQueueState(keyB)?.revision).toBe(3)
    expect((readStoredDraft(keyA)?.content as { text: string }).text).toBe("A-latest!")
    expect((readStoredDraft(keyB)?.content as { text: string }).text).toBe("B-latest")
    expect(readStoredDraft(keyA)?.revision).toBe(7)
    expect(readStoredDraft(keyB)?.revision).toBe(3)
  }
})

test("T83: a local-only draft skips the server read", () => {
  expect(isLocalOnlyDraft({ draftId: "draft-local", revision: undefined }, "draft-local")).toBe(true)
  expect(isLocalOnlyDraft({ draftId: "draft-local", revision: 1 }, "draft-local")).toBe(false)
  expect(isLocalOnlyDraft({ draftId: "other", revision: undefined }, "draft-local")).toBe(false)
  expect(isLocalOnlyDraft(undefined, "draft-local")).toBe(false)
})
