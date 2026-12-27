import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T4 continue from here vs file rollback", () => {
  test("continue from here builds a draft and fork boundary without executing a revert", async () => {
    const source = await read("./index.tsx")
    const start = source.indexOf("async function handleContinueFromMessage")
    const end = source.indexOf("async function handleRegenerateMessage", start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const body = source.slice(start, end)
    expect(body).toContain("buildRevertDraft")
    expect(body).toContain("saveForkBoundary")
    expect(body).toContain('navigate("/make"')
    expect(body).toContain("setPendingNewChatAttachments")
    expect(body).not.toContain("executeRevert")
    expect(body).not.toContain("session.delete")
  })

  test("the explicit file rollback keeps its own executeRevert path", async () => {
    const source = await read("./index.tsx")
    const start = source.indexOf("async function handleRevertToMessage")
    const end = source.indexOf("async function handleContinueFromMessage", start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    expect(source.slice(start, end)).toContain("executeRevert")
  })

  test("the message action row exposes continue and rollback as distinct controls", async () => {
    const source = await read("./components/insight-turn.tsx")
    expect(source).toContain("showContinue")
    expect(source).toContain("onContinueFromMessage")
    expect(source).toContain("handleContinueConfirm")
    expect(source).toContain('language.t("insightTurn.continueFromHere")')
    expect(source).toContain('language.t("insightTurn.revertToBeforeTurn")')
    expect(source).toContain("<IconUndo")
    expect(source).toContain('<Icon name="fork"')
  })

  test("the fork send path reuses the receipt result and never treats a rejected send as success", async () => {
    const source = await read("./index.tsx")
    expect(source).toContain("const fork = await forkBeforeMessage(boundary.sessionID, boundary.messageID)")
    expect(source).toContain("if (!ok)")
    expect(source).toContain("saveDocJSONToStorage(fork.id, draftDoc)")
    expect(source).toContain("setPendingSessionAttachments({ sessionID: fork.id, attachments: draftAttachments })")
    expect(source).toContain("SubmitReceipts.start")
    expect(source).toContain("createReceiptReconciler")
    expect(source).toContain("if (currentText.trim().length > 0) return false")
  })
})
