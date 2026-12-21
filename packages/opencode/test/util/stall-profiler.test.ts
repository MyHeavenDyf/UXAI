import { describe, expect, test } from "bun:test"
import { summarizeBoundaryStacks } from "../../src/util/stall-profiler"

// 合成 profile:node1(blockedFn)<-node2(callerFn),node3(idleFn),node4(preFn)
const nodes = [
  { id: 1, callFrame: { functionName: "blockedFn" } },
  { id: 2, callFrame: { functionName: "callerFn" }, children: [1] },
  { id: 3, callFrame: { functionName: "idleFn" } },
  { id: 4, callFrame: { functionName: "preFn" } },
]

const profile = (samples: number[], sampleIntervalMs = 5) => ({
  nodes,
  samples,
  timeDeltas: samples.map(() => sampleIntervalMs * 1000),
})

describe("stall-profiler boundary stacks", () => {
  test("DOMINANT 按频次取窗口内 top 栈,PRE 取窗口前最后采样", () => {
    const origin = 1000
    const stallBegin = 1056
    const now = 1300
    // absMs: 样本 i = 1000 + 5*(i+1);10 个窗口前 idleFn + 1 个 PRE preFn(1055)
    // + 40 个窗口内 blockedFn + 2 个窗口内 idleFn
    const samples = [...Array(10).fill(3), 4, ...Array(40).fill(1), ...Array(2).fill(3)]
    const out = summarizeBoundaryStacks(profile(samples), origin, stallBegin, now)

    expect(out).toContain("PRE preFn")
    expect(out).toContain("DOMINANT 42samples")
    expect(out).toContain("blockedFn <- callerFn ×40")
    expect(out).toContain("idleFn ×2")
  })

  test("窗口内零采样 = 挂起/采样器停摆签名", () => {
    const out = summarizeBoundaryStacks(profile([3, 3, 4]), 1000, 2000, 3000)
    expect(out).toContain("no samples in window")
    expect(out).toContain("PRE preFn")
  })
})
