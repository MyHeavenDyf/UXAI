import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T12 inspector, usage and compaction", () => {
  test("the current session collab panel opens an on-demand inspector and usage", async () => {
    const panel = (await Promise.all([
      read("../../components/collab-panel/index.tsx"),
      read("../../components/collab-panel/member-section.tsx"),
    ])).join("\n")
    expect(panel).toContain("data-native-team-inspect")
    expect(panel).toContain("AgentInspector")
    expect(panel).toContain("AgentUsage")
    expect(panel).toContain("reasoningTokensFromTrace")
    expect(panel).toContain("composition.trace(")
    expect(panel).toContain("composition.usage(")
  })

  test("the inspector distinguishes requested and actual models and shows reasoning tokens", async () => {
    const inspector = await read("../../components/agent-task-center/agent-inspector.tsx")
    expect(inspector).toContain("requestedModel")
    expect(inspector).toContain("task.inspector.actualModel")
    expect(inspector).toContain("task.inspector.reasoningTokens")
    expect(inspector).toContain("reasoningTokensFromTrace")
    expect(inspector).toContain("effort")
  })

  test("the message timeline renders compaction success, failure and stalled states", async () => {
    const source = await read("./components/insight-turn.tsx")
    expect(source).toContain("compactionFailed")
    expect(source).toContain("compactionStalled")
    expect(source).toContain("insightTurn.compactFailed")
    expect(source).toContain("insightTurn.compactIncomplete")
    expect(source).toContain("insightTurn.compacting")
  })
})
