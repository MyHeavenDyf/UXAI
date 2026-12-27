import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T7 historical plan review", () => {
  test("exit_plan_mode is separated from generic tool calls and rendered as read-only history", async () => {
    const source = await read("./components/insight-turn.tsx")
    expect(source).toContain("planReviewCalls")
    expect(source).toContain('c.name === "exit_plan_mode"')
    expect(source).toContain("PlanReviewHistoryCard")
    expect(source).toContain('c.name !== "exit_plan_mode"')
    expect(source).toContain("decision")
    expect(source).toContain("Plan approved")
    expect(source).toContain("dismissed the plan review")
  })

  test("the history card has no approve or reject controls", async () => {
    const source = await read("./components/tool-call-card.tsx")
    const start = source.indexOf("export function PlanReviewHistoryCard")
    const end = source.indexOf("type GroupedToolCalls", start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const body = source.slice(start, end)
    expect(body).toContain("plan.review.readonly")
    expect(body).not.toContain("onApprove")
    expect(body).not.toContain("onReject")
    expect(body).not.toContain("Approve plan")
  })
})
