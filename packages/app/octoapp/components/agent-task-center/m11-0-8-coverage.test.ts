import { describe, expect, test } from "bun:test"

/**
 * M11-0-8: `/insight` hosts DSH sessions (it mounts SDKProvider + SyncProvider
 * and renders runtime sessions), so it must carry the same long-running-task
 * Dock and submit receipt as `/make`. `/make` must expose the C-1 session
 * information entry the insight header already has.
 */
const make = await Bun.file(new URL("../../pages/make/index.tsx", import.meta.url)).text()
const insight = await Bun.file(new URL("../../pages/insight/index.tsx", import.meta.url)).text()
const insights = await Bun.file(
  new URL("../../pages/insight/components/session-insights.tsx", import.meta.url),
).text()

describe("M11-0-8 双会话面覆盖", () => {
  test("insight 挂载 Task Plan Dock 与提交收据", () => {
    expect(insight).toContain("<SessionTaskPlanDock")
    expect(insight).toContain("<SubmitReceiptStatus")
    expect(insight).toContain('from "@/components/agent-task-center/session-task-plan"')
    expect(insight).toContain('from "@/components/submit-receipt-status"')
  })

  test("make 具备 C-1 会话信息入口（运行时会话）", () => {
    expect(make).toContain("DialogSessionInsights")
    expect(make).toContain("isRuntimeSession(info())")
    expect(make).toContain('language.t("session.insights.entry.title")')
  })

  test("make 已加载但为空 + 有错误的空态由 sessionMessagesLoaded 门控", () => {
    expect(make).toContain("when={sessionMessagesLoaded()}")
    expect(make).toContain("<SessionLoadErrorGate")
  })

  test("C-1 变更空态区分「无法获取」与「无变更」，并说明 DSH 无工具轮次", () => {
    expect(insights).toContain("diffEmptyTextKey(session(), diffs() ?? [])")
    expect(insights).toContain('"session.review.diffUnavailable"')
    expect(insights).toContain('language.t("session.insights.changes.dshHint")')
    // Session.Event.Diff 未接入 C-1（明确记录，不伪造实时刷新）。
    expect(insights).not.toContain("session_diff")
  })
})
