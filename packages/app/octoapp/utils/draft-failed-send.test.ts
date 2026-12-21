import { beforeEach, expect, test } from "bun:test"
import { restoreFailedSend } from "./draft-failed-send"
import {
  enqueueDraftSave,
  flushDraft,
  resetDraftQueue,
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
    scope: "insight",
    draftId,
    projectId: "p1",
    groupId: "g1",
    directory: "/tmp/a",
    content: { text, files: [], doc: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] } },
    previewText: text,
    nonEmpty: true,
    attachments: [],
    generation: 1,
    editVersion: 1,
    at: Date.now(),
    ...extra,
  }
}

function attachment(index = 1) {
  return { id: `att-${index}`, filename: `file-${index}.pdf`, path: `/tmp/file-${index}.pdf`, status: "done" }
}

test("T57: Insight create failure restores the original text, rich doc, attachments and references", async () => {
  const key = "octo:insight:prompt:draft:t57"
  const sent = snapshot(key, "t57", "@skill-a read @file-a", {
    editVersion: 3,
    attachments: [attachment()],
    content: {
      text: "@skill-a read @file-a",
      files: [],
      doc: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "mention", attrs: { type: "skill", name: "skill-a", label: "Skill A" } },
              { type: "text", text: " read " },
              { type: "mention", attrs: { type: "file", filename: "file-a.pdf", path: "/tmp/file-a.pdf" } },
            ],
          },
        ],
      },
    },
  })

  for (const mode of ["throw", "undefined"] as const) {
    const composer = {
      text: "",
      doc: undefined as unknown,
      attachments: [] as unknown[],
      mentions: [] as unknown[],
    }
    const createAndNavigate = async (): Promise<string | undefined> => {
      try {
        if (mode === "throw") throw new Error("session.create failed")
        return undefined
      } catch {
        return undefined
      }
    }
    const sid = await createAndNavigate()
    expect(sid).toBeUndefined()

    const result = restoreFailedSend({
      key,
      sentSnapshot: sent,
      sameDraft: true,
      cleared: true,
      userTypedSinceSubmit: false,
      composerText: "",
      composerAttachmentCount: 0,
      restoreComposer: () => {
        composer.text = (sent.content as { text: string }).text
        composer.doc = (sent.content as { doc?: unknown }).doc
        composer.attachments = [...sent.attachments]
        composer.mentions = [
          { type: "skill", name: "skill-a" },
          { type: "file", filename: "file-a.pdf", path: "/tmp/file-a.pdf" },
        ]
      },
      recover: () => {
        throw new Error("must not create a recovery draft when the composer is empty")
      },
      enqueueOriginal: () => {
        throw new Error("must not enqueue into the original draft when the composer is empty")
      },
      createRecoveryDraftId: () => "recovery",
      recoveryKey: (id) => `octo:insight:prompt:draft:${id}`,
    })

    expect(result).toBe("restored-composer")
    expect(composer.text).toBe("@skill-a read @file-a")
    expect(composer.doc).toEqual((sent.content as { doc: unknown }).doc)
    expect(composer.attachments).toHaveLength(1)
    expect(composer.mentions).toHaveLength(2)
  }
})

test("T58: newer A2 and draft B survive while failed A1 is recovered separately", async () => {
  const keyA = "octo:make:prompt:draft:A"
  const keyB = "octo:make:prompt:draft:B"
  const recoveryKey = "octo:make:prompt:draft:recovered-A1"
  const saved: Array<{ draftId: string; text: string }> = []
  const saver: DraftSaver = {
    save: async (input) => {
      saved.push({ draftId: input.draftId, text: (input.content as { text: string }).text })
      return { id: input.draftId, revision: saved.length }
    },
  }
  const sentA1 = snapshot(keyA, "A", "A1", { editVersion: 1, attachments: [attachment()] })
  const a2 = snapshot(keyA, "A", "A2", { editVersion: 2, attachments: [attachment(2)] })
  enqueueDraftSave(a2, saver, 0)
  await flushDraft(keyA)

  const b = snapshot(keyB, "B", "B content", { editVersion: 1 })
  enqueueDraftSave(b, saver, 0)
  await flushDraft(keyB)

  let recoverySnapshot: DraftSnapshot | undefined
  const result = restoreFailedSend({
    key: keyA,
    sentSnapshot: sentA1,
    sameDraft: false,
    cleared: true,
    userTypedSinceSubmit: false,
    composerText: "",
    composerAttachmentCount: 0,
    restoreComposer: () => {
      throw new Error("must not restore into the switched-to composer")
    },
    recover: (snapshot) => {
      recoverySnapshot = snapshot
      enqueueDraftSave(snapshot, saver, 0)
    },
    enqueueOriginal: () => {
      throw new Error("must not overwrite newer A2")
    },
    createRecoveryDraftId: () => "recovered-A1",
    recoveryKey: (id) => `octo:make:prompt:draft:${id}`,
  })

  expect(result).toBe("recovered")
  expect(recoverySnapshot?.key).toBe(recoveryKey)
  expect(recoverySnapshot?.draftId).toBe("recovered-A1")
  expect(recoverySnapshot?.sessionId).toBeUndefined()
  expect((recoverySnapshot?.content as { text: string }).text).toBe("A1")

  await flushDraft(recoveryKey)
  expect((readStoredDraft(keyA)?.content as { text: string }).text).toBe("A2")
  expect((readStoredDraft(keyB)?.content as { text: string }).text).toBe("B content")
  expect((readStoredDraft(recoveryKey)?.content as { text: string }).text).toBe("A1")
  expect(saved).toContainEqual({ draftId: "A", text: "A2" })
  expect(saved).toContainEqual({ draftId: "B", text: "B content" })
  expect(saved).toContainEqual({ draftId: "recovered-A1", text: "A1" })
  expect(saved.some((item) => item.draftId === "A" && item.text === "A1")).toBe(false)
})
