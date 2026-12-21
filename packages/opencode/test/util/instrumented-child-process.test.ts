import { describe, expect, test } from "bun:test"
import cp from "node:child_process"
import { dumpGapAround, resetLoopTraceForTest } from "../../src/util/loop-trace"
import { instrumentChildProcess } from "../../src/util/instrumented-child-process"

// 进程创建保持在 200ms 以上,确保起止对存活于环转储的 <10ms 去噪
const SLOW_EXIT = ["-e", "setTimeout(() => {}, 200)"]

describe("instrumented child process", () => {
  test("spawnSync passthrough + ring record", () => {
    resetLoopTraceForTest()
    instrumentChildProcess()
    const result = cp.spawnSync(process.execPath, SLOW_EXIT)
    expect(result.status).toBe(0)
    expect(dumpGapAround(60_000)).toContain("cp:spawnSync:")
  })

  test("async spawn passthrough", async () => {
    instrumentChildProcess()
    const child = cp.spawn(process.execPath, SLOW_EXIT)
    expect(child.pid).toBeGreaterThan(0)
    const code = await new Promise<number | null>((resolve) => child.on("exit", (c) => resolve(c)))
    expect(code).toBe(0)
  })

  test("instrument twice does not double-wrap", () => {
    // 环记录已被前两个用例证明补丁对默认导入生效;这里只验 WeakSet 守卫的幂等性
    const once = cp.spawn
    instrumentChildProcess()
    instrumentChildProcess()
    expect(once).toBe(cp.spawn)
  })
})
