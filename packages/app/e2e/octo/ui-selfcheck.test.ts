import { describe, expect, test } from "bun:test"
import { runSelfCheck, samples } from "./ui-selfcheck"

describe("UI 检测器自测（任务书 9.4）", () => {
  test("每条规则都有植入正例和反例", () => {
    const rules = [...new Set(samples.map((sample) => sample.rule))]
    for (const rule of rules) {
      expect(samples.some((sample) => sample.rule === rule && sample.kind === "positive"), `${rule} 缺少正例`).toBe(true)
      expect(samples.some((sample) => sample.rule === rule && sample.kind === "negative"), `${rule} 缺少反例`).toBe(true)
    }
    expect(rules.sort()).toEqual(["S01", "S02", "U01", "U02", "U03", "U04", "U05", "U06", "U07", "U08", "U09", "U10", "U11", "U12", "U13", "U14", "U15", "U16"])
  })

  test("植入样本全部命中对应规则，反例无误报", () => {
    const report = runSelfCheck()
    expect(report.positives.missed).toEqual([])
    expect(report.negatives.falsePositives).toEqual([])
    expect(report.ok).toBe(true)
  })

  test("正例的证据指向植入位置", () => {
    const report = runSelfCheck()
    // Every hit names the rule and carries at least one locator or the planted text.
    for (const row of report.rows.filter((item) => item.kind === "positive")) {
      expect(row.ok, row.id).toBe(true)
      expect(row.findings.some((finding) => finding.startsWith(row.rule + "/fail")), row.id).toBe(true)
    }
  })
})
