import { describe, expect, test } from "bun:test"
import { dumpGapAround, recordLoopEnd, recordLoopStart, resetLoopTraceForTest } from "../../src/util/loop-trace"

describe("dumpGapAround", () => {
  test("定位与停顿时长匹配的空隙并输出前后各3条", () => {
    resetLoopTraceForTest()
    const base = Date.now() - 5_000
    // 15 秒空隙:阻塞操作开始于 base+5,结束于 base+15005
    recordLoopStart("fs:writeFileSync:MEMORY.md", base + 5)
    recordLoopEnd("fs:writeFileSync:MEMORY.md", 15000, base + 15005)
    recordLoopStart("db:tx", base + 15006)
    recordLoopEnd("db:tx", 30, base + 15036)

    const gap = dumpGapAround(14000, 60_000)
    expect(gap).toContain("GAP(")
    // 空隙两侧:慢操作的起止标记(快操作对已被去噪)
    expect(gap).toContain(">fs:writeFileSync:MEMORY.md")
    expect(gap).toContain("<fs:writeFileSync:MEMORY.md(15000ms)")
    expect(gap).toContain("db:tx")
  })

  test("无匹配空隙时输出最近条目作为边界证据", () => {
    resetLoopTraceForTest()
    const base = Date.now() - 3_000
    recordLoopStart("db:tx", base)
    recordLoopEnd("db:tx", 20, base + 20)

    const gap = dumpGapAround(12000, 60_000)
    expect(gap).toContain("NO-MATCHING-GAP")
    expect(gap).toContain("db:tx")
  })

  test("快操作对(<10ms)成对去噪,不淹没摘要", () => {
    resetLoopTraceForTest()
    const base = Date.now() - 4_000
    for (let i = 0; i < 20; i++) {
      recordLoopStart("db:use", base + i)
      recordLoopEnd("db:use", 0, base + i)
    }
    recordLoopStart("db:tx", base + 100)
    recordLoopEnd("db:tx", 8000, base + 8100)

    const gap = dumpGapAround(7000, 60_000)
    // 20 个 0ms 的 db:use 对应全部被过滤;摘要只含慢事务与空隙
    expect(gap).not.toContain("<db:use(0ms)")
    expect(gap).toContain("GAP(")
    expect(gap).toContain("db:tx")
  })
})
