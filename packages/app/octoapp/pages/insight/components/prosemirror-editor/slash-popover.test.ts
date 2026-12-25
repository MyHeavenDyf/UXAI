import { describe, expect, test } from "bun:test"
import { filterInsightSlashCommands } from "./slash-popover"

const commands = [
  { trigger: "goal", title: "Goal", description: "Set or view the goal for a long-running task" },
  { trigger: "plan", title: "Plan", description: "Enter or leave plan mode" },
  { trigger: "compact", title: "Compact", description: "Compact older conversation history", execute: true },
]

describe("insight slash popover filtering", () => {
  test("keeps the DSH trio in order for an empty query", () => {
    expect(filterInsightSlashCommands(commands, "").map((command) => command.trigger)).toEqual([
      "goal",
      "plan",
      "compact",
    ])
  })

  test("matches trigger, title and description case-insensitively", () => {
    expect(filterInsightSlashCommands(commands, "PL").map((command) => command.trigger)).toEqual(["plan"])
    expect(filterInsightSlashCommands(commands, "compact").map((command) => command.trigger)).toEqual(["compact"])
    expect(filterInsightSlashCommands(commands, "long-running").map((command) => command.trigger)).toEqual(["goal"])
  })

  test("returns no rows for an unknown query", () => {
    expect(filterInsightSlashCommands(commands, "deploy")).toEqual([])
  })
})
