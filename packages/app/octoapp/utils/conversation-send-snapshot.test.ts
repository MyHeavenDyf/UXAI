import { expect, test } from "bun:test"
import {
  composerStillMatches,
  createComposerSendGuard,
  sameAttachmentSet,
  sameDraftIdentity,
} from "./conversation-send-snapshot"

type Attachment = { id: string; filename: string; path: string }
type Draft = { draftId: string; generation: number; directory: string; groupId?: string }
type Composer = { text: string; attachments: Attachment[] }

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function harness() {
  let current: Draft = { draftId: "A", generation: 1, directory: "/tmp/a", groupId: "g-a" }
  let composer: Composer = { text: "A text", attachments: [{ id: "att-a", filename: "a.png", path: "/tmp/a.png" }] }
  let navigated: string[] = []
  let persisted: Array<{ draftId: string; text: string }> = []
  const draft = { ...current }
  const text = composer.text
  const attachments = [...composer.attachments]
  const guard = createComposerSendGuard({
    snapshot: draft,
    snapshotText: text,
    snapshotAttachments: attachments,
    readDraft: () => current,
    readComposer: () => composer,
  })
  return {
    guard,
    draft,
    text,
    attachments,
    get current() {
      return current
    },
    get composer() {
      return composer
    },
    setCurrent(next: Draft) {
      current = next
    },
    setComposer(next: Composer) {
      composer = next
    },
    navigate(id: string) {
      if (guard.stillSameDraft()) navigated.push(id)
    },
    clearComposer() {
      if (!guard.canTakeOver()) return
      composer = { text: "", attachments: [] }
      guard.markCleared()
    },
    persistOnFailure() {
      if (guard.stillSameDraft()) {
        if (!guard.wasCleared()) return
        if (composer.text.trim()) return
        composer = { text, attachments }
        return
      }
      persisted.push({ draftId: draft.draftId, text })
    },
    get navigated() {
      return navigated
    },
    get persisted() {
      return persisted
    },
  }
}

test("T40: switching to draft B while the target resolves keeps B's composer", async () => {
  const h = harness()
  const gate = deferred()
  const send = (async () => {
    await gate.promise
    h.clearComposer()
    return { text: h.text, attachments: h.attachments, draftId: h.draft.draftId }
  })()
  // The user switches to draft B before the directory check finishes.
  h.setCurrent({ draftId: "B", generation: 2, directory: "/tmp/b", groupId: "g-b" })
  h.setComposer({ text: "B text", attachments: [{ id: "att-b", filename: "b.png", path: "/tmp/b.png" }] })
  gate.resolve()
  const sent = await send
  expect(sent).toEqual({ text: "A text", attachments: [{ id: "att-a", filename: "a.png", path: "/tmp/a.png" }], draftId: "A" })
  expect(h.guard.canTakeOver()).toBe(false)
  expect(h.guard.ownsAttachments()).toBe(false)
  expect(h.composer).toEqual({ text: "B text", attachments: [{ id: "att-b", filename: "b.png", path: "/tmp/b.png" }] })
  expect(h.current.draftId).toBe("B")
})

test("T41: switching project while session.create is pending does not navigate", async () => {
  const h = harness()
  const gate = deferred()
  const send = (async () => {
    await gate.promise
    const sessionId = "ses-a"
    h.navigate(sessionId)
    return sessionId
  })()
  h.setCurrent({ draftId: "B", generation: 2, directory: "/tmp/b" })
  gate.resolve()
  expect(await send).toBe("ses-a")
  expect(h.navigated).toEqual([])
  expect(h.draft).toMatchObject({ draftId: "A", directory: "/tmp/a", groupId: "g-a" })
})

test("T42: input typed after submit is not cleared by the send completion", async () => {
  const h = harness()
  h.clearComposer()
  h.setComposer({ text: "new typing", attachments: [] })
  // A late callback tries to clear again; the guard refuses because the user typed.
  h.clearComposer()
  expect(h.composer.text).toBe("new typing")
  expect(h.guard.canTakeOver()).toBe(false)
  expect(h.guard.ownsAttachments()).toBe(false)
})

test("T43: a failure after switching drafts restores A, not B", () => {
  const h = harness()
  h.clearComposer()
  h.setCurrent({ draftId: "B", generation: 2, directory: "/tmp/b" })
  h.setComposer({ text: "B text", attachments: [{ id: "att-b", filename: "b.png", path: "/tmp/b.png" }] })
  h.persistOnFailure()
  expect(h.persisted).toEqual([{ draftId: "A", text: "A text" }])
  expect(h.composer).toEqual({ text: "B text", attachments: [{ id: "att-b", filename: "b.png", path: "/tmp/b.png" }] })
})

test("snapshot helpers compare identity, attachments and composer content", () => {
  expect(sameDraftIdentity({ draftId: "A", generation: 1 }, { draftId: "A", generation: 1 })).toBe(true)
  expect(sameDraftIdentity({ draftId: "A", generation: 1 }, { draftId: "A", generation: 2 })).toBe(false)
  expect(sameDraftIdentity(undefined, { draftId: "A" })).toBe(false)
  const a = [{ id: "1", filename: "a.png", path: "/a" }]
  expect(sameAttachmentSet(a, [...a])).toBe(true)
  expect(sameAttachmentSet(a, [])).toBe(false)
  expect(
    composerStillMatches({ text: "x", attachments: a, snapshotText: "x", snapshotAttachments: a }),
  ).toBe(true)
  expect(
    composerStillMatches({ text: "y", attachments: a, snapshotText: "x", snapshotAttachments: a }),
  ).toBe(false)
})
