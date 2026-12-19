import { describe, expect, test } from "bun:test"
import { PLAN_LIST_MAX, mergePlanList } from "./plan-runtime"
import type { AgentTaskPlan } from "@/context/agent-task"

// 运行方式:
//   cd packages/app && /Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe \
//     test --conditions=browser --preload ./happydom.ts ./octoapp/components/agent-task-center/plan-runtime.m10.test.ts --timeout 300000
//
// M10-D-9：`plans` 只增不减 —— 截断/续页合并必须有上界。

const plan = (index: number): AgentTaskPlan => ({
  planId: `plan_${index}`,
  steps: [],
  milestones: [],
  counts: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
  acceptance: "pending",
})

describe("M10-D-9 plans 合并上界", () => {
  test("新页在前、旧的在前页已出现的不重复", () => {
    const merged = mergePlanList([[plan(3), plan(2)], [plan(2), plan(1)]])
    expect(merged.map((item) => item.planId)).toEqual(["plan_3", "plan_2", "plan_1"])
  })

  test("重复合并同一批不会让列表增长", () => {
    const page = [plan(3), plan(2), plan(1)]
    const once = mergePlanList([page])
    const twice = mergePlanList([page, once])
    expect(twice.map((item) => item.planId)).toEqual(["plan_3", "plan_2", "plan_1"])
  })

  test("D-AT08-1①：续页合并作用于已加载窗口，不再按 1000 截断累计列表", () => {
    let list: AgentTaskPlan[] = []
    // 每次续页 200 条，共 20 页 = 4000 条：旧实现会截到 1000，新口径保留全部已加载窗口。
    for (let page = 0; page < 20; page++) {
      const older = Array.from({ length: 200 }, (_, index) => plan(page * 200 + index))
      list = mergePlanList([list, older])
      expect(new Set(list.map((item) => item.planId)).size).toBe(list.length)
    }
    expect(list).toHaveLength(4000)
    expect(list.length).toBeGreaterThan(PLAN_LIST_MAX)
    expect(list[0]!.planId).toBe("plan_0")
    expect(list[3999]!.planId).toBe("plan_3999")
  })
})
