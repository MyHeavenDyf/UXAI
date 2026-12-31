import { describe, expect, test } from "bun:test"
import { parseJunit, reconcile, selfCheck, type RunInfo } from "./summary"
import { executors, keyOf, rowKeyOf, rows, units } from "./variants"
import { baseline } from "./baseline"
import { catalog } from "./catalog"

const stamp = "2026-01-01T00:00:00.000Z"
const head = "a".repeat(40)

const runInfo = (over: Partial<RunInfo> = {}): RunInfo => ({
  id: "unit",
  branch: "unit",
  head,
  headEnd: head,
  dirty: false,
  dirtyFiles: [],
  formal: true,
  requireClean: true,
  baselineAncestor: true,
  startedAt: stamp,
  endedAt: stamp,
  scope: [executors[0]!.id],
  environment: {},
  runs: [{ executor: executors[0]!.id, command: "", exitCode: 0, startedAt: stamp, endedAt: stamp, reason: null }],
  ...over,
})

const io = {
  junit: () => [{ name: "case", classname: "c", status: "passed" as const, message: null, time: 1 }],
  stat: () => ({ exists: true, size: 10 }),
}

const own = units.filter((unit) => unit.executor === executors[0]!.id)
const passed = own.map((unit) => ({
  ...unit,
  status: "passed" as const,
  reason: null,
  evidence: ["evidence.json"],
  junit: "junit.xml",
  testcase: "case",
  startedAt: stamp,
  endedAt: stamp,
  durationMs: 1,
  exitCode: 0,
  head,
}))

describe("manifest reconciliation", () => {
  test("negative controls: missing, duplicate, undeclared, unexplained, stale and unattributed results", () => {
    const report = selfCheck()
    for (const control of report.controls) expect(control.ok, `${control.name}: ${control.detail}`).toBe(true)
    expect(report.ok).toBe(true)
  })

  test("a complete run has no violations and separates coverage from pass rate", () => {
    const summary = reconcile({ run: runInfo(), results: passed, ...io })
    expect(summary.integrity.violations).toEqual([])
    expect(summary.counts.passed).toBe(own.length)
    expect(summary.metrics.scopedCoverage.ratio).toBe(1)
    expect(summary.metrics.passRate.ratio).toBe(1)
    // Only the executed scope has results; the rest of the manifest stays visible as not run / not applicable.
    expect(summary.metrics.coverage.withResult).toBe(own.length)
    expect(summary.metrics.coverage.applicable).toBe(units.length)
    expect(summary.metrics.manifestCoverage.rows).toBe(rows.length)
    // Rows without an executor stay visible: old manifest rows are not applicable, business rows are not run.
    expect(summary.metrics.orphanRows).toBe(rows.length - new Set(units.map(rowKeyOf)).size)
    expect(summary.counts.not_applicable).toBe(summary.metrics.orphanRows - summary.metrics.orphanBusiness)
    expect(summary.metrics.orphanBusiness).toBeGreaterThan(0)
    expect(summary.rows.filter((row) => row.layer === "BIZ" && row.status === "not_run" && row.units.length === 0).length).toBe(summary.metrics.orphanBusiness)
    // Unique planned items are counted once, and the gate is not passed on a partial scope.
    expect(summary.metrics.items.total).toBe(catalog.length)
    expect(summary.gates.map((item) => item.decision)).toEqual(["incomplete", "incomplete"])
  })

  test("business results carry five dimensions, UI findings, screenshots and the package digest", () => {
    const report = selfCheck()
    const names = report.controls.map((control) => control.name)
    for (const name of ["跨包拼接", "B 冒充 A", "通过但缺五项结果", "待复核被计为通过", "空 UI 结果", "无截图", "丢失重复轮次", "未知执行器不能静默通过", "空范围不能静默通过", "缺执行器的计划项显式列出", "待复核不计通过并阻塞门禁"])
      expect(names, name).toContain(name)
    for (const control of report.controls) expect(control.ok, `${control.name}: ${control.detail}`).toBe(true)
  })

  test("a failed variant is counted as failed and lowers the pass rate without becoming an integrity violation", () => {
    const summary = reconcile({
      run: runInfo({ runs: [{ executor: executors[0]!.id, command: "", exitCode: 1, startedAt: stamp, endedAt: stamp, reason: null }] }),
      results: passed.map((result, index) => (index === 0 ? { ...result, status: "failed", reason: "写入计数为 2" } : result)),
      ...io,
    })
    expect(summary.counts.failed).toBe(1)
    expect(summary.metrics.passRate.ratio).toBe((own.length - 1) / own.length)
    expect(summary.integrity.violations.map((violation) => violation.code)).toEqual([])
  })

  test("a blocked variant needs a reason and is not counted as executed", () => {
    const summary = reconcile({
      run: runInfo(),
      results: passed.map((result, index) =>
        index === 0 ? { ...result, status: "blocked", reason: "缺少安装包", evidence: [], junit: null, testcase: null } : result,
      ),
      ...io,
    })
    expect(summary.counts.blocked).toBe(1)
    expect(summary.metrics.executed).toBe(own.length - 1)
    expect(summary.metrics.blockedRate.ratio).toBeCloseTo(1 / units.length, 3)
    expect(summary.integrity.ok).toBe(true)
  })

  test("executor variants are unique and bound to the frozen manifest", () => {
    const keys = units.map(keyOf)
    expect(new Set(keys).size).toBe(keys.length)
    for (const unit of units) expect(rows.some((row) => rowKeyOf(row) === rowKeyOf(unit))).toBe(true)
    for (const unit of units) expect(unit.platform).toBe(baseline.platform)
    expect(new Set(executors.map((executor) => executor.id)).size).toBe(executors.length)
  })

  test("junit parsing keeps failures, errors and skips apart", () => {
    const cases = parseJunit(
      `<testsuites><testsuite name="s">
        <testcase name="ok" classname="c" time="1.5"/>
        <testcase name="bad" classname="c" time="2"><failure message="boom">stack</failure></testcase>
        <testcase name="err" classname="c" time="3"><error message="crash"/></testcase>
        <testcase name="skip" classname="c" time="0"><skipped/></testcase>
      </testsuite></testsuites>`,
    )
    expect(cases.map((item) => [item.name, item.status])).toEqual([
      ["ok", "passed"],
      ["bad", "failed"],
      ["err", "failed"],
      ["skip", "skipped"],
    ])
    expect(cases[1]!.message).toContain("boom")
    expect(cases[0]!.time).toBe(1.5)
  })
})
