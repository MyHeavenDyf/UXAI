import { describe, expect, test } from "bun:test"
import { parseInsightSlashCommand } from "./slash-command"

describe("insight slash command parser", () => {
  test("parses goal and plan with optional arguments", () => {
    expect(parseInsightSlashCommand("/goal")).toEqual({ name: "goal", args: "" })
    expect(parseInsightSlashCommand("  /goal  ship the migration  ")).toEqual({
      name: "goal",
      args: "ship the migration",
    })
    expect(parseInsightSlashCommand("/goal edit\nnew objective")).toEqual({
      name: "goal",
      args: "edit\nnew objective",
    })
    expect(parseInsightSlashCommand("/goal line\n  indented\n- item")).toEqual({
      name: "goal",
      args: "line\n  indented\n- item",
    })
    expect(parseInsightSlashCommand("/plan")).toEqual({ name: "plan", args: "" })
    expect(parseInsightSlashCommand("/plan off")).toEqual({ name: "plan", args: "off" })
    expect(parseInsightSlashCommand("/plan investigate the cache")).toEqual({
      name: "plan",
      args: "investigate the cache",
    })
  })

  test("does not claim other slash commands or inline text", () => {
    expect(parseInsightSlashCommand("/compact")).toBeUndefined()
    expect(parseInsightSlashCommand("/summarize")).toBeUndefined()
    expect(parseInsightSlashCommand("please /goal later")).toBeUndefined()
    expect(parseInsightSlashCommand("/goals")).toBeUndefined()
    expect(parseInsightSlashCommand("/")).toBeUndefined()
    expect(parseInsightSlashCommand("```\n/goal ship it\n```")).toBeUndefined()
    expect(parseInsightSlashCommand('"/goal ship it"')).toBeUndefined()
    expect(parseInsightSlashCommand("`/plan`")).toBeUndefined()
  })
})
