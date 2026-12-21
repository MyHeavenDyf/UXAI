import { describe, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import type { Attachment } from "../components/attachment-bar"
import { applyRecoveryBindingForView, createComposerDraftController, type RecoveryBinding } from "./composer-draft-controller"
import { createPromptDraftStorage } from "./prompt-draft-storage"
import type { RecoverableDraft } from "./draft-recovery"

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
}

const attachment = (id: string, path: string): Attachment => ({
  id,
  filename: `${id}.png`,
  mime: "image/png",
  size: 1,
  status: "done",
  source: "local",
  path,
})

const doc = (tag: string) => ({ type: "doc", tag, content: [{ type: "text", text: tag }] })

describe("createComposerDraftController (SolidJS lifecycle)", () => {
  test("A→B→A 切换先保存旧会话完整附件草稿再加载新会话", () => {
    const storage = memoryStorage()
    const drafts = createPromptDraftStorage(storage)
    const aOld = attachment("a-old", "/tmp/a-old.png")
    const aNew = attachment("a-new", "/tmp/a-new.png")
    const bFile = attachment("b", "/tmp/b.png")
    drafts.save("A", "/dir", doc("A"), [aOld])
    drafts.save("B", "/dir", doc("B"), [bFile])

    createRoot((dispose) => {
      const [promptDoc, setPromptDoc] = createSignal<any>(undefined)
      const [attachments, setAttachments] = createSignal<Attachment[]>([])
      const controller = createComposerDraftController({
        promptDoc,
        setPromptDoc,
        attachments,
        setAttachments,
        storage: drafts,
        readPending: () => null,
        readNewChat: () => null,
        onReplaceDoc: () => {},
      })

      controller.hydrate("A", "/dir")
      expect(attachments().map((a) => a.id)).toEqual(["a-old"])

      // 用户修改 A 附件后立刻切换 B，不能等待防抖，也不能丢失新附件
      setAttachments([aNew])
      controller.hydrate("B", "/dir")
      expect(promptDoc().tag).toBe("B")
      expect(attachments().map((a) => a.id)).toEqual(["b"])

      controller.hydrate("A", "/dir")
      expect(promptDoc().tag).toBe("A")
      expect(attachments().map((a) => a.id)).toEqual(["a-new"])
      expect(drafts.load("A", "/dir")?.attachments.map((item: any) => item.id)).toEqual(["a-new"])
      dispose()
    })
  })

  test("恢复草稿 A→B→A：附件删除不回弹，且事务绑定与正文一起保留", () => {
    const storage = memoryStorage()
    const drafts = createPromptDraftStorage(storage)
    const oldAttachment = attachment("old", "/tmp/old.png")
    const recovery: RecoverableDraft & { transactionId: string } = {
      docJSON: doc("recovered"),
      attachments: [oldAttachment],
      transactionId: "tx-1",
      updatedAt: Date.now() + 1000,
    }
    let recoveryReads = 0
    drafts.save("B", "/dir", doc("B"), [])

    createRoot((dispose) => {
      const [promptDoc, setPromptDoc] = createSignal<any>(undefined)
      const [attachments, setAttachments] = createSignal<Attachment[]>([])
      const controller = createComposerDraftController({
        promptDoc,
        setPromptDoc,
        attachments,
        setAttachments,
        storage: drafts,
        readPending: (id) => {
          if (id !== "A") return null
          recoveryReads++
          return recovery
        },
        readNewChat: () => null,
        onReplaceDoc: () => {},
      })

      controller.hydrate("A", "/dir")
      expect(attachments().map((a) => a.id)).toEqual(["old"])
      expect(controller.binding).toMatchObject({ scope: "session", sessionId: "A", transactionId: "tx-1" })

      // 用户主动删除附件后切换 B，再切回 A：旧附件不得重新出现
      setAttachments([])
      controller.hydrate("B", "/dir")
      controller.hydrate("A", "/dir")
      expect(promptDoc().tag).toBe("recovered")
      expect(attachments()).toEqual([])
      expect(controller.binding).toMatchObject({ sessionId: "A", transactionId: "tx-1" })
      expect(drafts.load("A", "/dir")?.recoveryTransactionId).toBe("tx-1")
      dispose()
    })
    expect(recoveryReads).toBeGreaterThan(0)
  })


  test("切换会话的 flush 不刷新未修改草稿版本，更新的恢复草稿不会被旧普通草稿覆盖", () => {
    const storage = memoryStorage()
    const drafts = createPromptDraftStorage(storage)
    drafts.save("A", "/dir", doc("old"), [])
    let pending: RecoverableDraft | null = null

    createRoot((dispose) => {
      const [promptDoc, setPromptDoc] = createSignal<any>(undefined)
      const [attachments, setAttachments] = createSignal<Attachment[]>([])
      const controller = createComposerDraftController({
        promptDoc,
        setPromptDoc,
        attachments,
        setAttachments,
        storage: drafts,
        readPending: (id) => (id === "A" ? pending : null),
        readNewChat: () => null,
        onReplaceDoc: () => {},
      })

      controller.hydrate("A", "/dir")
      const versionBefore = drafts.load("A", "/dir")?.updatedAt
      expect(versionBefore).toEqual(expect.any(Number))

      // 回退事务在后台写入更新的恢复草稿；此时用户未修改 A，仅切换会话。
      pending = {
        docJSON: doc("recovered"),
        attachments: [],
        transactionId: "tx-recovery",
        updatedAt: Date.now() + 60_000,
      }
      controller.hydrate("B", "/dir")
      expect(drafts.load("A", "/dir")?.updatedAt).toBe(versionBefore)

      controller.hydrate("A", "/dir")
      expect(promptDoc().tag).toBe("recovered")
      expect(controller.binding).toMatchObject({ scope: "session", sessionId: "A", transactionId: "tx-recovery" })
      dispose()
    })
  })

  test("异步删除完成时旧视图回调不会覆盖新会话已绑定的草稿事务", () => {
    const viewA = { sid: "A", directory: "/dir", generation: 1 }
    const viewB = { sid: "B", directory: "/dir", generation: 2 }
    let binding: RecoveryBinding | null = { scope: "session", sessionId: "B", transactionId: "tx-b" }
    const setBinding = (value: RecoveryBinding | null) => { binding = value }

    expect(applyRecoveryBindingForView({ view: viewA, currentView: viewB, binding: null, setBinding })).toBe(false)
    expect(binding).toEqual({ scope: "session", sessionId: "B", transactionId: "tx-b" })

    expect(applyRecoveryBindingForView({
      view: viewA,
      currentView: viewB,
      binding: { scope: "session", sessionId: "A", transactionId: "tx-a" },
      setBinding,
    })).toBe(false)
    expect(binding?.scope === "session" ? binding.sessionId : undefined).toBe("B")

    expect(applyRecoveryBindingForView({ view: viewB, currentView: viewB, binding: null, setBinding })).toBe(true)
    expect(binding).toBeNull()
  })

  test("添加文件至新会话：hydrate 完成正文/附件恢复后才补挂文件", () => {
    const storage = memoryStorage()
    const drafts = createPromptDraftStorage(storage)
    const existing = attachment("draft", "/tmp/draft.png")
    drafts.save(undefined, "/dir", doc("new"), [existing])
    const events: string[][] = []

    createRoot((dispose) => {
      const [promptDoc, setPromptDoc] = createSignal<any>(undefined)
      const [attachments, setAttachments] = createSignal<Attachment[]>([])
      const controller = createComposerDraftController({
        promptDoc,
        setPromptDoc,
        attachments,
        setAttachments,
        storage: drafts,
        readPending: () => null,
        readNewChat: () => null,
        onReplaceDoc: () => {},
        onAfterHydrate: (sessionId) => {
          events.push(attachments().map((a) => a.id))
          if (!sessionId) {
            const added = attachment("file", "/tmp/file.png")
            setAttachments([...attachments(), added])
          }
        },
      })

      controller.hydrate(undefined, "/dir")
      expect(promptDoc().tag).toBe("new")
      expect(events).toEqual([["draft"]])
      expect(attachments().map((a) => a.id)).toEqual(["draft", "file"])
      dispose()
    })
  })
})
