import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { dumpGapAround, resetLoopTraceForTest } from "../../src/util/loop-trace"
import { instrumentGlobalFs, isGloballyInstrumented } from "../../src/util/instrumented-fs-global"

describe("instrumented global fs", () => {
  test("real fs roundtrip passthrough through the wrapper", () => {
    resetLoopTraceForTest()
    instrumentGlobalFs()
    const target = path.join(os.tmpdir(), `octo-fs-global-${Date.now()}.txt`)
    fs.writeFileSync(target, "octo")
    expect(fs.readFileSync(target, "utf-8")).toBe("octo")
    expect(fs.existsSync(target)).toBe(true)
    fs.rmSync(target)
    expect(fs.existsSync(target)).toBe(false)
  })

  test("wrapped sync op enters ring and survives denoise", () => {
    resetLoopTraceForTest()
    // 真实快操作 <10ms 会被环转储去噪(设计如此);注入 30ms 慢实现验证记录链路
    const fsModule = fs as unknown as Record<string, unknown>
    const original = fsModule.readFileSync
    try {
      fsModule.readFileSync = () => {
        const startedAt = Date.now()
        while (Date.now() - startedAt < 30) {}
        return "octo"
      }
      instrumentGlobalFs()
      expect(fs.readFileSync("/fake/path", "utf-8")).toBe("octo")
      expect(dumpGapAround(60_000)).toContain("fs:readFileSync:")
    } finally {
      fsModule.readFileSync = original
    }
  })

  test("instrument twice does not double-wrap", () => {
    const once = fs.readFileSync
    instrumentGlobalFs()
    instrumentGlobalFs()
    expect(once).toBe(fs.readFileSync)
    expect(isGloballyInstrumented(fs.readFileSync)).toBe(true)
  })
})
