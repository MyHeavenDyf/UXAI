import { describe, expect, test } from "bun:test"
import { collectRevertEvidence } from "./revert-evidence"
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
