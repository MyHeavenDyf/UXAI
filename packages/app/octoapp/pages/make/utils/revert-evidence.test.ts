import { describe, expect, test } from "bun:test"
import {
  assertRevertEvidenceComplete,
  captureRevertEvidenceSnapshot,
  collectRevertEvidence,
  isFirstVisibleUserMessage,
  selectAuthoritativeChildSessionIDs,
} from "./revert-evidence"
import type { RevertDraftPart } from "./restore-draft"

const writePart = (path: string, exists?: boolean): RevertDraftPart => ({
  type: "tool",
  tool: "write",
  state: {
    status: "completed",
    input: { filePath: path },
    ...(exists === undefined ? {} : { metadata: { exists } }),
  },
})

const artifactPart = (title: string): RevertDraftPart => ({
  type: "text",
  text: `<artifact type="html" title="${title}"><html><body>${title}</body></html></artifact>`,
})

describe("collectRevertEvidence", () => {
  const opts = {
    sessionID: "main",
    projectDir: "D:/proj",
    kind: "normal" as const,
    childSessionIDs: ["child"],
  }

  test("主会话与子会话的 after 文件统一进入预览与执行清单", () => {
    const messages = {
      main: [{ id: "m1" }, { id: "m2" }, { id: "m3" }],
      child: [{ id: "m0child" }, { id: "m1child" }, { id: "m2child" }],
    }
    const parts = {
      m1: [writePart("D:/proj/before.html", false)],
      m2: [],
      m3: [writePart("D:/proj/after.html", false), writePart("D:/proj/after.css", true)],
      m0child: [writePart("D:/proj/existed.html", false)],
      m1child: [artifactPart("已存在页面")],
      m2child: [writePart("D:/proj/child-after.html", false), artifactPart("已存在页面")],
    }

    const evidence = collectRevertEvidence({
      ...opts,
      messageID: "m2",
      messages,
      parts,
    })

    expect(evidence.targetFound).toBe(true)
    expect(evidence.preview).toEqual([
      { path: "D:/proj/after.html", created: true },
      { path: "D:/proj/child-after.html", created: true },
      { path: "D:/proj/.octo/main/outputs/已存在页面.html", created: false },
    ])
    expect(evidence.involved).toEqual([
      "D:/proj/after.html",
      "D:/proj/after.css",
      "D:/proj/child-after.html",
      "D:/proj/.octo/main/outputs/已存在页面.html",
    ])
    expect(evidence.writeEvidence.get("D:/proj/existed.html")).toEqual({ msgId: "m0child", existed: false })
  })

  test("revertID 之后的记录不参与证据，目标消息缺失时返回空", () => {
    const messages = {
      main: [{ id: "m1" }, { id: "m2" }, { id: "m3" }],
    }
    const parts = {
      m3: [writePart("D:/proj/removed.html", false)],
    }
    const evidence = collectRevertEvidence({
      sessionID: "main",
      messageID: "m2",
      revertID: "m3",
      projectDir: "D:/proj",
      kind: "normal",
      messages,
      parts,
    })
    expect(evidence.preview).toEqual([])
    expect(evidence.involved).toEqual([])

    const missing = collectRevertEvidence({
      sessionID: "main",
      messageID: "missing",
      projectDir: "D:/proj",
      kind: "normal",
      messages,
      parts,
    })
    expect(missing.targetFound).toBe(false)
    expect(missing.preview).toEqual([])
  })


  test("证据版本随删除集合/写入证据变化，预览与执行同源时版本一致", () => {
    const messages = {
      main: [{ id: "m1" }, { id: "m2" }, { id: "m3" }],
      child: [{ id: "c1" }],
    }
    const baseParts = {
      m3: [writePart("D:/proj/after.html", false)],
      c1: [writePart("D:/proj/child.html", false)],
    }
    const input = {
      sessionID: "main",
      messageID: "m2",
      projectDir: "D:/proj",
      kind: "normal" as const,
      childSessionIDs: ["child"],
      messages,
    }
    const preview = collectRevertEvidence({ ...input, parts: baseParts })
    const execute = collectRevertEvidence({ ...input, parts: { ...baseParts } })
    expect(execute.version).toBe(preview.version)

    const changedPath = collectRevertEvidence({
      ...input,
      parts: { ...baseParts, m3: [writePart("D:/proj/changed.html", true)] },
    })
    expect(changedPath.version).not.toBe(preview.version)

    const changedChild = collectRevertEvidence({
      ...input,
      childSessionIDs: ["child", "child-new"],
      parts: { ...baseParts, c1: [writePart("D:/proj/other-child.html", false)] },
    })
    expect(changedChild.version).not.toBe(preview.version)
  })

  test("未传 childSessionIDs 时不扫描子会话", () => {
    const evidence = collectRevertEvidence({
      sessionID: "main",
      messageID: "m1",
      projectDir: "D:/proj",
      kind: "normal",
      messages: {
        main: [{ id: "m1" }, { id: "m2" }],
        child: [{ id: "c1" }],
      },
      parts: {
        m2: [writePart("D:/proj/main-after.html", false)],
        c1: [writePart("D:/proj/child-after.html", false)],
      },
    })
    expect(evidence.involved).toEqual(["D:/proj/main-after.html"])
  })
})

describe("selectAuthoritativeChildSessionIDs", () => {
  test("只采用服务端清单中的直属子会话并去重排序", () => {
    const children = [
      { id: "b", parentID: "main" },
      { id: "a", parentID: "main" },
      { id: "a", parentID: "main" },
      { id: "other", parentID: "someone-else" },
      { id: "", parentID: "main" },
    ]
    expect(selectAuthoritativeChildSessionIDs("main", children)).toEqual(["a", "b"])
    expect(selectAuthoritativeChildSessionIDs("main", undefined)).toEqual([])
  })
})

describe("assertRevertEvidenceComplete", () => {
  test("任一涉及会话缺失历史即阻塞，不把缺失视为空消息", () => {
    expect(() => assertRevertEvidenceComplete(["main", "child"], (id) => id === "main")).toThrow(
      "回退证据缺失或缓存已失效",
    )
    expect(() => assertRevertEvidenceComplete(["main", "child"], () => true)).not.toThrow()
  })
})

describe("isFirstVisibleUserMessage", () => {
  const textPart = [{ type: "text", text: "hi" }]
  const userMessage = (id: string, created: number) => ({ id, role: "user", time: { created } })

  test("完整历史存在更早用户消息时不是首轮", () => {
    const messages = {
      main: [userMessage("m1", 100), userMessage("m2", 200)],
      child: [userMessage("m0child", 50)],
    }
    const parts = { m1: textPart, m2: textPart, m0child: textPart }
    expect(
      isFirstVisibleUserMessage({
        sessionID: "main",
        messageID: "m2",
        messages,
        parts,
        childSessionIDs: ["child"],
      }),
    ).toBe(false)
  })

  test("分页只加载最近消息时会误判，需先补齐完整历史", () => {
    const complete = { main: [userMessage("m1", 100), userMessage("m2", 200)] }
    const paged = { main: [userMessage("m2", 200)] }
    const parts = { m1: textPart, m2: textPart }
    expect(isFirstVisibleUserMessage({ sessionID: "main", messageID: "m2", messages: paged, parts })).toBe(true)
    expect(isFirstVisibleUserMessage({ sessionID: "main", messageID: "m2", messages: complete, parts })).toBe(false)
  })

  test("revertID 之后的消息不参与且隐藏压缩消息按可见性过滤", () => {
    const messages = {
      main: [userMessage("m0", 50), userMessage("m1", 100), userMessage("m2", 200), userMessage("m3", 300)],
    }
    const parts = {
      m0: [{ type: "compaction" }],
      m1: textPart,
      m2: textPart,
      m3: textPart,
    }
    expect(
      isFirstVisibleUserMessage({
        sessionID: "main",
        messageID: "m1",
        revertID: "m2",
        messages,
        parts,
      }),
    ).toBe(true)
  })
})

describe("captureRevertEvidenceSnapshot", () => {
  test("完整历史校验后复用 store 引用，不深拷贝消息与 Part", () => {
    const messages = { main: [{ id: "m1" }, { id: "m2" }] }
    const partList = [writePart("D:/proj/a.html", false)]
    const parts = { m1: partList }
    const snapshot = captureRevertEvidenceSnapshot({
      sessionIDs: ["main"],
      messages,
      parts,
      isComplete: () => true,
    })
    expect(snapshot.messages.main).toBe(messages.main)
    expect(snapshot.parts.m1).toBe(partList)
    expect(snapshot.parts.m2).toEqual([])
  })

  test("任一涉及会话历史不完整时阻塞快照", () => {
    expect(() =>
      captureRevertEvidenceSnapshot({
        sessionIDs: ["main", "child"],
        messages: {},
        parts: {},
        isComplete: (id) => id === "main",
      }),
    ).toThrow("回退证据缺失或缓存已失效")
  })
})
