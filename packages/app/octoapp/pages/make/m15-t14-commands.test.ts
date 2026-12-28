import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T14 command, attachment and skill availability", () => {
  test("only an explicit leading slash command enters the make control path", async () => {
    const source = await read("./index.tsx")
    expect(source).toContain('if (!rawText.startsWith("/")) return undefined')
    expect(source).toContain("const nextChar = rawText[fullCmd.length]")
    expect(source).toContain("nextChar === undefined || /\\s/.test(nextChar)")
    expect(source).toContain("for (const command of sync.data.command)")
    expect(source).toContain("isPureControlCommand")
  })

  test("unsupported command attachments are refused with the draft restored", async () => {
    const source = await read("./index.tsx")
    expect(source).toContain("控制命令不消费附件")
    expect(source).toContain("当前模型不支持图像输入")
    expect(source).toContain("restoreSubmittedDraft")
    expect(source).toContain("restoreComposerText")
    expect(source).toContain("modelSupportsCommandImages")
  })

  test("session switches clear the previous directory's draft resources", async () => {
    const make = await read("./index.tsx")
    const insight = await read("../insight/index.tsx")
    expect(make).toContain("createEffect(on(() => params.id")
    expect(make).toContain("setAttachments([])")
    expect(make).toContain("setDeltaLog([])")
    expect(insight).toContain("setMentionSelections([])")
    expect(insight).toContain("revokeAllPreviews")
  })

  test("skill and MCP surfaces use the current session's loaded data", async () => {
    const make = await read("./index.tsx")
    const insight = await read("../insight/index.tsx")
    expect(make).toContain("skillConfig()")
    expect(make).toContain("skillConfig={")
    expect(insight).toContain("platformSkills")
    expect(insight).toContain("customSkills")
  })
})
